import path from 'node:path';
import { z } from 'zod';
import { createApp } from '../../backend/src/app.js';
import { DocSchema, GapSchema, normalizeDoc, docText, id, hash, canonical } from '../contracts/index.js';
import { openAIProvider, type Provider, type Message } from '../harness/runtime.js';
import { saveProfile, facts, projectId } from '../../backend/src/services/profile.js';
import { persistJob, matchEvidence } from '../../backend/src/services/jobs.js';
import { generate } from '../../backend/src/services/resumes.js';
import { diagnose, InterviewInputSchema } from '../interview_agent/index.js';
import { normalizeJob } from '../jd_agent/index.js';
import { readJson, writeJson, freshDirectory, legacyDigest, validateDataset } from './dataset.js';
import { check, errorText } from '../../backend/src/errors.js';
import type { JobContext } from '../../backend/src/services/tasks.js';

export async function runCase(dataset: string, output: string, caseId: string, arm: string, options: { provider?: Provider; exploratory?: boolean; rounds?: number } = {}) {
  check(['A', 'B', 'C', 'C0'].includes(arm), '实验组只能为 A/B/C/C0');
  const { manifest } = await validateDataset(dataset), entry = manifest.cases.find((c: any) => c.case_id === caseId); check(entry, '案例不存在');
  check(options.exploratory || manifest.formal_experiment_ready === true, '数据集尚未准备好正式实验，开发验证需显式使用 --exploratory');
  const inputs = await readJson(path.join(dataset, 'inputs', `${caseId}.json`)), directory = path.join(output, caseId, arm); await freshDirectory(directory);
  await writeJson(path.join(directory, 'input.json'), inputs);
  const calls: any[] = [], history: Message[] = [];
  const provider: Provider = async (messages, opts) => {
    check(calls.length < 40, '实验模型调用预算耗尽'); const sent = arm === 'B' ? [...messages.filter(m => m.role === 'system'), ...history, ...messages.filter(m => m.role !== 'system')] : messages;
    const call: any = { spec: opts.spec, input_hash: hash(sent), input_context_bytes: Buffer.byteLength(canonical({ messages: sent, tools: opts.tools }), 'utf8'), status: 'running', started_at: new Date().toISOString() }; calls.push(call); const start = Date.now(); await writeJson(path.join(directory, 'calls.json'), calls);
    try { check(call.input_context_bytes <= 65000, '实验连续对话上下文预算超限'); const response = await (options.provider || openAIProvider)(sent, opts); Object.assign(call, { status: 'done', model: response.model, usage: response.usage }); if (arm === 'B') { history.splice(0, history.length, ...sent.filter(m => m.role !== 'system'), { role: 'assistant', content: response.content }); await writeJson(path.join(directory, 'conversation.json'), history); } return response; }
    catch (e) { call.status = 'failed'; call.error = errorText(e); throw e; }
    finally { call.duration_ms = Date.now() - start; await writeJson(path.join(directory, 'calls.json'), calls); }
  };
  const { app, services: s } = await createApp({ database: path.join(directory, 'experiment.db'), memoryDatabase: path.join(directory, 'memory.db'), provider, background: false });
  const started = Date.now(), result: any = { protocol_version: 4, implementation: 'typescript', case_id: caseId, candidate_id: entry.candidate_id, input_hash: entry.input_hash, arm, status: 'running', rounds: [], exploratory: options.exploratory === true, human_confirmation: false };
  try {
    s.store.insert('user', { id: 1, username: 'evaluation', password_hash: 'disabled' }); saveProfile(s, 1, inputs.profile);
    // All arms see the same supplements, explicitly labelled as unconfirmed.
    const materials = { profile: normalizeDoc(inputs.profile), job: inputs.job, pending_claims: inputs.pending_claims || [] };
    const spec = { id: 'evaluation.draft', agent: 'resume', instruction: '结合资料生成适合岗位的完整简历 JSON。可合理归纳增强措辞。pending_claims 尚未确认，只能提出问题，不可冒充已确认事实。保留条目 ID。项目正文为 {id,text,evidence_ids:[]}。', schema: DocSchema, materials: ['profile', 'job', 'pending_claims', 'draft', 'feedback'], maxTokens: 65000 };
    let doc;
    if (['C', 'C0'].includes(arm)) {
      const rawJob = JSON.stringify(inputs.job), normalized = await normalizeJob(s.runtime, rawJob, '', { user: 1 });
      const job = persistJob(s, 1, { ...normalized, score: 0 }, rawJob).job;
      // Supplements are visible to the matcher as uncertainty, never confirmed evidence.
      await writeJson(path.join(directory, 'pending_claims.json'), materials.pending_claims);
      const resume = s.store.insert('resume', { user_id: 1, job_id: job.id }), context: JobContext = { user: 1, taskId: id(), signal: new AbortController().signal, report: () => {}, commit: fn => s.store.transaction(fn) };
      await generate(s, { resume_id: resume.id, skip_gate: true, supplements: inputs.pending_claims || [] }, context);
      doc = normalizeDoc(s.store.one('SELECT * FROM resumeversion WHERE resume_id=? ORDER BY version DESC', resume.id)!.data);
      await writeJson(path.join(directory, 'artifacts.json'), s.store.list('artifact', 1));
    } else doc = await s.runtime.invoke(spec, materials, { user: 1 });
    await writeJson(path.join(directory, 'draft.json'), doc);
    const maxRounds = arm === 'A' ? 0 : options.rounds ?? 2;
    for (let round = 0; round < maxRounds; round++) {
      const job = { title: inputs.job.title || '', company: inputs.job.company || '', summary: inputs.job.summary || '', requirements: inputs.job.requirements || [], responsibilities: inputs.job.responsibilities || [], keywords: inputs.job.keywords || [] };
      const feedback: z.infer<typeof GapSchema> = ['C', 'C0'].includes(arm) ? await diagnose(s.runtime, InterviewInputSchema.parse({ job, resume_text: docText(doc).slice(0, 20000), history: [], claimed_coverage: [] }), { user: 1, session: caseId }) : await s.runtime.invoke({ ...spec, id: 'evaluation.review', schema: GapSchema, instruction: '评审简历，返回 coverage,issues,strengths；结合可见资料指出应改善的问题。' }, { ...materials, draft: doc }, { user: 1 });
      result.rounds.push({ round: round + 1, feedback });
      if (arm === 'C') { result.status = 'waiting_user'; break; }
      if (!feedback.issues.length) break;
      doc = await s.runtime.invoke(spec, { ...materials, draft: doc, feedback }, { user: 1, instruction: '按评审修订简历。' });
      await writeJson(path.join(directory, `revision_${round + 1}.json`), doc);
    }
    if (result.status === 'running') result.status = arm === 'C' ? 'waiting_user' : 'done';
    await writeJson(path.join(directory, result.status === 'done' ? 'final.json' : 'checkpoint.json'), doc);
    if (result.status === 'waiting_user') result.document_hash = legacyDigest(doc);
    result.metrics = { model_calls: calls.length, input_tokens: calls.reduce((n, c) => n + (c.usage?.prompt_tokens || 0), 0), output_tokens: calls.reduce((n, c) => n + (c.usage?.completion_tokens || 0), 0), tool_calls: s.memory.runs(1, 100).flatMap(r => r.tool_calls || []).filter(t => !t.cached).length, context_peak: Math.max(0, ...calls.map(c => c.input_context_bytes || 0)), context_unit: 'utf8_bytes_upper_bound', quality: null, issue_precision: null, issue_recall: null };
  } catch (e) { result.status = 'failed'; result.error = errorText(e); }
  finally { result.duration_ms = Date.now() - started; await writeJson(path.join(directory, 'result.json'), result); await app.close(); }
  return result;
}
export async function reviewDecision(directory: string, decision: any) {
  const result = await readJson(path.join(directory, 'result.json')), doc = await readJson(path.join(directory, 'checkpoint.json'));
  check(result.protocol_version === 4, '旧实验结果为历史记录，请使用新的 TS 实验目录');
  check(result.arm === 'C' && result.status === 'waiting_user', '只有等待审核的 C 组可确认');
  check(['human', 'ai'].includes(decision.reviewer_type) && decision.reviewer, '必须记录真实审核来源');
  check(decision.document_hash === legacyDigest(doc), '确认稿件哈希不一致');
  check(!!decision.final_confirmed !== !!decision.final_rejected, '请选择确认或拒绝');
  check(!(decision.confirmed_facts || []).length && !(decision.accepted_issue_indexes || []).length, '终稿确认必须单独进行；如需修改，请先另行修订再审核');
  await writeJson(path.join(directory, `decision-${Date.now()}.json`), decision);
  result.status = decision.final_confirmed ? 'done' : 'rejected'; result.human_confirmation = !!decision.final_confirmed && decision.reviewer_type === 'human'; result.ai_confirmation = !!decision.final_confirmed && decision.reviewer_type === 'ai';
  await writeJson(path.join(directory, decision.final_confirmed ? 'final.json' : 'rejected.json'), doc); await writeJson(path.join(directory, 'result.json'), result); return result;
}
export async function continueReview(directory: string, decision: any, provider: Provider = openAIProvider) {
  const result = await readJson(path.join(directory, 'result.json')), input = await readJson(path.join(directory, 'input.json')), doc = normalizeDoc(await readJson(path.join(directory, 'checkpoint.json')));
  check(result.protocol_version === 4 && result.arm === 'C' && result.status === 'waiting_user', '只能继续 TS 协议中等待审核的 C 组');
  check(['human', 'ai'].includes(decision.reviewer_type) && decision.reviewer, '必须记录实际审核来源');
  check(decision.round === result.rounds.length && decision.document_hash === legacyDigest(doc), '审核轮次或稿件哈希不一致');
  const issues = result.rounds.at(-1)?.feedback?.issues || [], accepted = decision.accepted_issue_indexes || [], additions = decision.confirmed_facts || [];
  check(accepted.every((n: any) => Number.isInteger(n) && n >= 0 && n < issues.length), '采纳问题序号无效'); check(result.rounds.length < 2, '已达到两轮修订上限，请审阅并单独确认或拒绝终稿');
  check(!decision.final_confirmed && !decision.final_rejected, '修订与终稿确认应分开提交');
  const calls = await readJson(path.join(directory, 'calls.json'));
  const recorder: Provider = async (messages, opts) => {
    check(calls.length < 40, '实验模型调用预算耗尽');
    const row: any = { spec: opts.spec, input_hash: hash(messages), status: 'running', started_at: new Date().toISOString() }; calls.push(row); const start = Date.now();
    try { const response = await provider(messages, opts); Object.assign(row, { status: 'done', usage: response.usage, model: response.model }); return response; }
    catch (e) { row.status = 'failed'; row.error = errorText(e); throw e; }
    finally { row.duration_ms = Date.now() - start; await writeJson(path.join(directory, 'calls.json'), calls); }
  };
  const { app, services: s } = await createApp({ database: path.join(directory, 'experiment.db'), memoryDatabase: path.join(directory, 'memory.db'), provider: recorder, background: false });
  try {
    for (const fact of additions) { check(typeof fact.statement === 'string' && fact.statement.trim().length && fact.statement.length <= 2000, '补充事实无效'); projectId(s, 1, fact.project_id || ''); s.store.insert('evidenceclaim', { user_id: 1, statement: fact.statement.trim(), project_id: fact.project_id || '', status: 'confirmed', level: 'L1', origin: `${decision.reviewer_type}_review`, confidence: 1 }); }
    const revised = accepted.length || additions.length ? await s.runtime.invoke({ id: 'evaluation.draft', agent: 'resume', instruction: '仅采纳审核者接受的意见，结合提供的确认资料修订完整简历 JSON。保留条目 ID。pending_claims 仍为未经确认的补充材料，不可直接当成事实。', schema: DocSchema, materials: ['profile', 'job', 'pending_claims', 'draft', 'feedback', 'confirmed_evidence'], maxTokens: 65000 }, { profile: input.profile, job: input.job, pending_claims: input.pending_claims || [], draft: doc, feedback: { issues: accepted.map((n: number) => issues[n]) }, confirmed_evidence: facts(s, 1) }, { user: 1, session: result.case_id }) : doc;
    const job = { title: input.job.title || '', company: input.job.company || '', summary: input.job.summary || '', requirements: input.job.requirements || [], responsibilities: input.job.responsibilities || [], keywords: input.job.keywords || [] };
    const feedback = await diagnose(s.runtime, InterviewInputSchema.parse({ job, resume_text: docText(revised).slice(0, 20000), history: [], claimed_coverage: [] }), { user: 1, session: result.case_id });
    await writeJson(path.join(directory, `decision-${Date.now()}.json`), decision); await writeJson(path.join(directory, `revision_${result.rounds.length}.json`), revised); await writeJson(path.join(directory, 'checkpoint.json'), revised);
    result.rounds.push({ round: result.rounds.length + 1, feedback }); result.document_hash = legacyDigest(revised); result.metrics.model_calls = calls.length; result.metrics.input_tokens = calls.reduce((n: number, c: any) => n + (c.usage?.prompt_tokens || 0), 0); result.metrics.output_tokens = calls.reduce((n: number, c: any) => n + (c.usage?.completion_tokens || 0), 0);
    await writeJson(path.join(directory, 'result.json'), result); return result;
  } finally { await app.close(); }
}
