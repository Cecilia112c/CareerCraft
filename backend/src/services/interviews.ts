import { docText, normalizeDoc, hash, ResumeFeedbackSchema } from '../../../agents/contracts/index.js';
import { InterviewInputSchema, diagnose, questions, evaluate, finalReport, dimensions } from '../../../agents/interview_agent/index.js';
import type { Services } from './context.js';
import type { Row } from '../db/store.js';
import type { JobContext } from './tasks.js';
import { loadProfile } from './profile.js';
import { ensureBrief } from './jobs.js';
import { getVersion, latestFeedback } from './resumes.js';
import { ref } from '../workflows/artifacts.js';
import { check } from '../errors.js';

export function interviewView(row: Row, full = true) {
  const { resume_text, gap_report, questions, turns, state, report, ...base } = row;
  return { ...base, answered: turns.length, total: questions.length, ...(full ? { resume_text, gap_report, questions, turns, state, report } : {}) };
}
export function createInterview(s: Services, user: number, body: Row, previous?: Row) {
  const job = s.store.owned('job', body.job_id, user); check(job.detail_level === 'full', '该职位只有摘要，请收藏完整描述', 400);
  const source = body.source; let text = '', label = '', version = source.version ?? null;
  if (source.type === 'document') { const doc = s.store.owned('document', source.id, user); text = doc.text; label = `上传的 PDF：${doc.filename}`; }
  else if (source.type === 'resume') { const resume = s.store.owned('resume', source.id, user), v = getVersion(s, user, resume.id, source.version); text = docText(normalizeDoc(v.data)); version = v.version; label = `简历：${resume.title} v${v.version}`; }
  else { text = docText(loadProfile(s, user)); label = '我的资料'; }
  check(text.trim().length >= 50, '简历内容太少，无法进行面试', 400);
  return s.store.transaction(() => {
    const interview = s.store.insert('interview', { user_id: user, job_id: job.id, title: `${job.title}｜${job.company}`.slice(0, 80), resume_text: text.slice(0, 20000), source_label: label, source_type: source.type, source_id: source.id ?? null, source_version: version, mode: body.mode, round: previous ? previous.round + 1 : 1, previous_interview_id: previous?.id ?? null });
    const run = s.workflows.start(user, 'interview', { interview_id: interview.id, job_id: job.id, question_total: body.total });
    const task = s.tasks.submit(user, 'interview.prepare', { interview_id: interview.id, total: body.total, run_id: run.id }, 'interview:prepare');
    return { interview_id: interview.id, task_id: task.id, round: interview.round };
  });
}
function projection(s: Services, user: number, interview: Row) {
  const job = s.store.owned('job', interview.job_id, user), data = job.data || {}, blind = interview.mode === 'blind';
  const published = { title: job.title, company: job.company, summary: blind ? '' : data.summary || '', requirements: blind ? [] : data.requirements || [], responsibilities: blind ? [] : data.responsibilities || [], keywords: blind ? [] : data.keywords || [] };
  return { job: published, resume_text: interview.resume_text, history: [], claimed_coverage: [] };
}
function input(s: Services, user: number, interview: Row) {
  const brief = s.store.owned('artifact', interview.brief_artifact_id, user); check(brief.kind === 'InterviewBrief', '面试视图类型错误', 409);
  const { mode: _mode, ...body } = brief.body;
  return InterviewInputSchema.parse({ ...body, history: interview.turns.map((t: Row) => ({ qid: t.qid, project: t.project, question: t.question, answer: t.answer, is_follow_up: !!t.is_follow_up })) });
}
export async function prepareInterview(s: Services, payload: Row, ctx: JobContext) {
  const interview = s.store.owned('interview', payload.interview_id, ctx.user), run = s.store.owned('workflowrun', payload.run_id, ctx.user);
  try {
    if (!interview.brief_artifact_id) ctx.commit(() => {
      const body = { ...projection(s, ctx.user, interview), mode: interview.mode };
      const step = s.workflows.step(run, '面试视图已生成', 'code');
      const brief = s.artifacts.save(ctx.user, 'InterviewBrief', { interview_id: interview.id }, body, { agent: 'coordinator', spec_id: 'interview.project', workflow_id: run.id, step_id: step.id });
      s.store.update('interview', interview.id, { brief_artifact_id: brief.id });
      s.store.update('workflowstep', step.id, { status: 'done', output_refs: [ref(brief)], output_summary: `${interview.mode} 模式` });
    });
    const fresh = s.store.owned('interview', interview.id, ctx.user), inp = input(s, ctx.user, fresh);
    const out = await s.workflows.execute(run, '诊断与问题已生成', async step => {
      const context = { user: ctx.user, signal: ctx.signal, session: `interview:${interview.id}`, workflow_step_id: step.id };
      ctx.report(10, '诊断简历与岗位匹配'); const gap = await diagnose(s.runtime, inp, context);
      ctx.report(55, '生成项目深挖问题'); const qs = await questions(s.runtime, inp, gap, payload.total, context);
      return { gap, qs };
    }, ({ gap, qs }) => ctx.commit(() => { s.store.update('interview', interview.id, { gap_report: gap, questions: qs, state: { index: 0, follow_count: 0, current: qs[0] || null, busy: false }, status: qs.length ? 'ongoing' : 'answered_all' }); return { value: { interview_id: interview.id, questions: qs.length } }; }), [ref(s.store.owned('artifact', fresh.brief_artifact_id, ctx.user))], false);
    s.workflows.wait(run, '等待面试回答'); return out.interview_id ? out : { interview_id: interview.id, questions: s.store.get('interview', interview.id)!.questions.length };
  } catch (e) { s.store.update('interview', interview.id, { status: 'failed' }); throw e; }
}
export async function answerInterview(s: Services, payload: Row, ctx: JobContext) {
  const iv = s.store.owned('interview', payload.interview_id, ctx.user), state = iv.state, current = state.current;
  // Replaying after commit must not add a duplicate answer.
  const oldTurn = iv.turns.find((t: Row) => t.task_id === ctx.taskId);
  if (oldTurn) return { evaluation: oldTurn.evaluation, next: state.current };
  try {
    check(current && hash(current) === payload.question_hash, '面试问题已变化', 409);
    ctx.report(20, '评价作答');
    const ev = await evaluate(s.runtime, input(s, ctx.user, iv), current, payload.text, state.follow_count || 0, { user: ctx.user, signal: ctx.signal, session: `interview:${iv.id}` });
    return ctx.commit(() => {
      const fresh = s.store.owned('interview', iv.id, ctx.user); check(hash(fresh.state.current) === payload.question_hash, '问题已更新', 409);
      const nextState = { ...fresh.state, busy: false }, turn = { ...current, question: current.question, answer: payload.text || '（未作答）', evaluation: ev, task_id: ctx.taskId };
      if (ev.next_action === 'follow_up') { nextState.follow_count = (nextState.follow_count || 0) + 1; nextState.current = { ...current, qid: `${current.qid.split('-f')[0]}-f${nextState.follow_count}`, question: ev.follow_up, intent: '追问', anchor: '', is_follow_up: true }; }
      else { nextState.index = (nextState.index || 0) + 1; nextState.follow_count = 0; nextState.current = fresh.questions[nextState.index] || null; }
      s.store.update('interview', iv.id, { turns: [...fresh.turns, turn], state: nextState, status: nextState.current ? 'ongoing' : 'answered_all' });
      return { evaluation: ev, next: nextState.current };
    });
  } catch (e) { const fresh = s.store.get('interview', iv.id); if (fresh) s.store.update('interview', iv.id, { state: { ...fresh.state, busy: false } }); throw e; }
}
const WEAK = 2.5, KEEP_SCORES = 3, KEEP_TEXT = 6, KEEP_ROUNDS = 5, KEEP_RESOLVED = 8;
const dedupe = (xs: string[]) => [...new Set(xs.map(x => x.trim()).filter(Boolean))];
/**
 * 代码投影 + 合并：InterviewReport → 累积的 ResumeFeedback 账本。
 * - 本轮 < 2.5 分的 项目×维度 进入 open，分数序列只保留最近 3 次（看趋势）。
 * - 曾经 open、本轮 ≥ 2.5 的移到 resolved，防止下一版过度修改。
 * - 本轮没问到的 open 项原样保留。
 * - 风险/建议新的在前、去重、各保留 6 条；轮次概览保留最近 5 轮。
 * 面试回答原文从不进入账本。
 */
export function projectFeedback(iv: Row, report: Row, previous?: Row | null) {
  const prev = previous ? ResumeFeedbackSchema.parse(previous) : null, round = iv.round || 1;
  const key = (p: string, d: string) => `${p}\u0000${d}`;
  const openPrev = new Map((prev?.open || []).map(i => [key(i.project, i.dimension), i]));
  const open: any[] = [], resolved: any[] = [...(prev?.resolved || [])], seen = new Set<string>();
  for (const [project, scores] of Object.entries(report.project_scores || {}) as [string, any][]) for (const dimension of dimensions) {
    const s = scores[dimension]; if (typeof s !== 'number') continue;
    const k = key(project, dimension), before = openPrev.get(k); seen.add(k);
    const item = { project, dimension, scores: [...(before?.scores || []), s].slice(-KEEP_SCORES), first_round: before?.first_round ?? round };
    if (s < WEAK) open.push(item); else if (before) resolved.unshift(item);
  }
  for (const [k, item] of openPrev) if (!seen.has(k)) open.push(item);
  open.sort((a, b) => a.scores.at(-1) - b.scores.at(-1));
  return ResumeFeedbackSchema.parse({
    job_id: iv.job_id, interview_id: iv.id, round, overall: report.overall || 0,
    rounds: [...(prev?.rounds || []), { round, overall: report.overall || 0 }].slice(-KEEP_ROUNDS),
    open, resolved: resolved.slice(0, KEEP_RESOLVED),
    risks: dedupe([...(report.risks || []), ...(prev?.risks || [])]).slice(0, KEEP_TEXT),
    suggestions: dedupe([...(report.suggestions || []), ...(prev?.suggestions || [])]).slice(0, KEEP_TEXT),
  });
}
export async function finishInterview(s: Services, payload: Row, ctx: JobContext) {
  const iv = s.store.owned('interview', payload.interview_id, ctx.user);
  if (iv.status === 'finished') return { report: iv.report };
  const run = s.store.list('workflowrun', ctx.user).find(r => r.kind === 'interview' && r.subject.interview_id === iv.id) || s.workflows.start(ctx.user, 'interview', { interview_id: iv.id });
  if (run.status === 'waiting_user') s.workflows.resume(ctx.user, run.id);
  ctx.report(20, '汇总面试表现');
  return s.workflows.execute(run, '面试报告已生成', step => finalReport(s.runtime, input(s, ctx.user, iv), iv.turns, { user: ctx.user, signal: ctx.signal, session: `interview:${iv.id}`, workflow_step_id: step.id }), (report, step) => ctx.commit(() => {
    const brief = s.store.owned('artifact', iv.brief_artifact_id, ctx.user), artifact = s.artifacts.save(ctx.user, 'InterviewReport', { interview_id: iv.id }, report, { agent: 'interview', spec_id: 'interview.report', workflow_id: run.id, step_id: step.id }, [ref(brief)]);
    // Interview → Resume 交接：按岗位作用域保存，下一次该岗位的简历生成/润色会消费它。
    const previousFeedback = latestFeedback(s, ctx.user, iv.job_id);
    s.artifacts.save(ctx.user, 'ResumeFeedback', { job_id: iv.job_id }, projectFeedback(iv, report, previousFeedback?.body),{ agent: 'coordinator', spec_id: 'interview.feedback_projection', workflow_id: run.id, step_id: step.id }, [ref(artifact)]);
    s.store.update('interview', iv.id, { report, status: 'finished', state: { ...iv.state, busy: false } });
    for (const [index, finding] of report.findings.entries()) s.store.insert('materialrequest', { user_id: ctx.user, target: { interview_id: iv.id, finding_id: index, job_id: iv.job_id }, gap_type: 'interview_feedback', question: finding.detail, origin: { interview_id: iv.id }, status: 'proposed' });
    return { value: { report }, summary: `InterviewReport v${artifact.version}`, refs: [ref(artifact)] };
  }), [ref(s.store.owned('artifact', iv.brief_artifact_id, ctx.user))]);
}
