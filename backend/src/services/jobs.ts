import { z } from 'zod';
import { buildBrief, scoreJob, normalizeJob } from '../../../agents/jd_agent/index.js';
import { hash, canonical } from '../../../agents/contracts/index.js';
import { ref } from '../workflows/artifacts.js';
import { check } from '../errors.js';
import { now, today } from '../config.js';
import type { Services } from './context.js';
import type { Row } from '../db/store.js';
import type { JobContext } from './tasks.js';
import { facts, factHash, loadProfile } from './profile.js';
export const jobStatuses = ['saved', 'applied', 'written_test', 'interview', 'hr_interview', 'offer', 'rejected', 'dropped'];
export function pushSetting(s: Services, user: number) { return s.store.one('SELECT * FROM pushsetting WHERE user_id=?', user) || s.store.insert('pushsetting', { user_id: user }); }
export function jobView(row: Row) { return { ...row, detail: row.data, pref_match: row.data?.pref_match ?? true, pref_notes: row.data?.pref_notes || [] }; }
export const cleanUrl = (url: string) => /^https?:\/\//i.test(url) ? url : '';
export function persistJob(s: Services, user: number, posting: Row, raw: string, run?: Row, step?: Row, extra: Row = {}) {
  return s.store.transaction(() => {
    const rawHash = hash(raw.trim());
    const existing = posting.source_url ? s.store.one('SELECT * FROM job WHERE user_id=? AND source_url=?', user, posting.source_url) : s.store.one('SELECT * FROM job WHERE user_id=? AND raw_sha256=?', user, rawHash);
    const data = { ...Object.fromEntries(['title', 'company', 'city', 'salary', 'source_url', 'published_at', 'published_text', 'score'].map(k => [k, posting[k] ?? (k === 'published_at' ? null : k === 'score' ? 0 : '')])), data: posting, raw_sha256: rawHash, updated_at: now(), ...extra };
    const job = existing ? s.store.update('job', existing.id, data) : s.store.insert('job', { ...data, user_id: user });
    let artifact = existing?.raw_sha256 === rawHash && existing?.brief_artifact_id ? s.store.owned('artifact', existing.brief_artifact_id, user) : undefined;
    if (!artifact) {
      artifact = s.artifacts.save(user, 'JobBrief', { job_id: job.id }, buildBrief(posting, raw), { agent: 'jd', spec_id: 'jd.normalize', workflow_id: run?.id, step_id: step?.id }, [], posting.source_url ? [{ kind: 'job_page', url: posting.source_url }] : []);
      s.store.update('job', job.id, { brief_artifact_id: artifact.id });
    }
    return { job, artifact, created: !existing };
  });
}
export async function importJobs(s: Services, payload: Row, ctx: JobContext) {
  if (!payload.run_ids) ctx.commit(() => {
    payload.run_ids = payload.items.map((item: Row) => s.workflows.start(ctx.user, 'job_import', { source_text: item.text, source_url: cleanUrl(item.url || '') }).id);
    s.store.run('UPDATE durable_work SET payload=? WHERE task_id=? AND user_id=?', JSON.stringify(payload), ctx.taskId, ctx.user);
  });
  const ids: number[] = [], failed: string[] = []; let added = 0;
  for (const [n, item] of payload.items.entries()) {
    ctx.report(5 + Math.floor(n / payload.items.length * 85), `解析岗位 ${n + 1}/${payload.items.length}`);
    const runId = payload.run_ids?.[n];
    const run = runId ? s.store.owned('workflowrun', runId, ctx.user) : s.workflows.start(ctx.user, 'job_import', { source_text: item.text, source_url: cleanUrl(item.url || '') });
    try {
      const result = await s.workflows.execute(run, 'JD 已解析', async step => {
        const cached = s.store.one('SELECT * FROM job WHERE user_id=? AND raw_sha256=?', ctx.user, hash(item.text.trim()));
        const parsed = cached?.data || await normalizeJob(s.runtime, item.text, cleanUrl(item.url || ''), { user: ctx.user, signal: ctx.signal, workflow_step_id: step.id });
        return scoreJob({ ...parsed, source_url: cleanUrl(item.url || '') || parsed.source_url || '' }, loadProfile(s, ctx.user), pushSetting(s, ctx.user));
      }, (posting, step) => ctx.commit(() => {
        const out = persistJob(s, ctx.user, posting, item.text, run, step);
        // Keep original source snapshot for deterministic recovery; add the target identifier.
        s.store.update('workflowrun', run.id, { subject: { ...run.subject, job_id: out.job.id } });
        return { value: { job_id: out.job.id, created: out.created }, summary: `JobBrief v${out.artifact.version}`, refs: [ref(out.artifact)] };
      }));
      if (result.job_id) { ids.push(result.job_id); added += Number(result.created); }
      else { const fresh = s.store.get('workflowrun', run.id)!; if (fresh.subject.job_id) ids.push(fresh.subject.job_id); }
    } catch (e) { failed.push(`第 ${n + 1} 条：${e instanceof Error ? e.message : String(e)}`); }
  }
  check(ids.length, `全部解析失败：${failed.join('；')}`, 400); return { job_ids: ids, new: added, failed };
}
export function ensureBrief(s: Services, user: number, jobId: number) {
  const job = s.store.owned('job', jobId, user); check(job.detail_level !== 'summary', '该职位只有摘要，请先收藏完整描述', 400);
  if (job.brief_artifact_id) { const a = s.store.owned('artifact', job.brief_artifact_id, user); if (a.status === 'active') return a; }
  return s.store.transaction(() => { const brief = s.artifacts.save(user, 'JobBrief', { job_id: job.id }, buildBrief(job.data), { agent: 'jd', spec_id: 'jd.brief' }); s.store.update('job', job.id, { brief_artifact_id: brief.id }); return brief; });
}
const MatchSchema = z.object({ matches: z.array(z.object({ req_id: z.string(), coverage: z.enum(['strong', 'partial', 'none']), evidence_ids: z.array(z.string()).default([]), reason: z.string().default('') })) });
export async function matchEvidence(s: Services, user: number, jobId: number, ctx: { signal?: AbortSignal; run?: Row; supplements?: Row[] } = {}) {
  const brief = ensureBrief(s, user, jobId), candidates = facts(s, user), sourceHash = factHash(s, user);
  const latest = s.artifacts.latest(user, 'ResumeEvidence', { job_id: jobId });
  if (latest?.status === 'active' && latest.body?.fact_snapshot_hash === sourceHash && latest.inputs?.some((r: Row) => canonical(r) === canonical(ref(brief)))) return latest;
  const run = ctx.run || s.workflows.start(user, 'evidence_match', { job_id: jobId });
  const stepName = s.store.all("SELECT * FROM workflowstep WHERE run_id=? AND name='依据已匹配' AND status='done'", run.id).length ? `依据已匹配 ${sourceHash.slice(0, 8)}-${brief.version}` : '依据已匹配';
  const result = await s.workflows.execute(run, stepName, step => s.runtime.invoke({ id: 'resume.match', agent: 'resume', prompt: 'agents/resume_agent/prompts/match.md', instruction: '对每条岗位要求匹配给出的已确认依据。返回 matches:[{req_id,coverage:strong|partial|none,evidence_ids,reason}]。证据只能引用给定 ID；缺失项必须标 none。', schema: MatchSchema, materials: ['job_brief', 'confirmed_evidence'], namespaces: ['global', 'resume'], maxTokens: 40000 }, { job_brief: { ...brief.body, job_id: jobId, unconfirmed_supplements: ctx.supplements || [] }, confirmed_evidence: candidates }, { user, signal: ctx.signal, workflow_step_id: step.id }), (out, step) => {
    ctx.signal?.throwIfAborted();
    s.artifacts.validate(user, [ref(brief)]);
    check(factHash(s, user) === sourceHash, '匹配期间资料已变化，请重新匹配', 409);
    const reqs = brief.body.requirements, known = new Set(reqs.map((r: Row) => r.req_id)), byId = new Map(candidates.map(f => [f.id, f]));
    check(new Set(out.matches.map(m => m.req_id)).size === out.matches.length && out.matches.every(m => known.has(m.req_id)), '匹配输出包含未知或重复的要求', 422);
    const matches = reqs.map((req: Row) => {
      const decision = out.matches.find(m => m.req_id === req.req_id);
      for (const eid of decision?.evidence_ids || []) check(byId.has(eid), '模型引用了未确认的依据', 422);
      const evidence = (decision?.evidence_ids || []).map(eid => ({ ...byId.get(eid), shared_terms: [] }));
      return { req_id: req.req_id, requirement: req.text, coverage: evidence.length ? decision?.coverage || 'none' : 'none', evidence, reason: decision?.reason || '没有找到匹配依据' };
    });
    const body = { job_id: jobId, matches, missing_req_ids: matches.filter((m: Row) => m.coverage === 'none').map((m: Row) => m.req_id), fact_snapshot_hash: sourceHash };
    const artifact = s.artifacts.save(user, 'ResumeEvidence', { job_id: jobId }, body, { agent: 'resume', spec_id: 'resume.match', workflow_id: run.id, step_id: step.id }, [ref(brief)]);
    const existing = s.store.list('materialrequest', user);
    const missing = new Set(body.missing_req_ids);
    for (const request of existing.filter(r => r.target?.job_id === jobId && r.gap_type === 'requirement' && r.status === 'open' && !missing.has(r.target.req_id)))
      s.store.update('materialrequest', request.id, { status: 'resolved', resolution: { matched_artifact_id: artifact.id }, updated_at: now() });
    for (const m of matches.filter((m: Row) => m.coverage === 'none')) {
      const target = { job_id: jobId, req_id: m.req_id };
      if (!existing.some(r => canonical(r.target) === canonical(target) && ['open', 'proposed', 'resolved'].includes(r.status))) s.store.insert('materialrequest', { user_id: user, target, gap_type: 'requirement', question: `你是否有与“${m.requirement}”相关的经历？请补充任务、方法和结果。`, origin: { artifact_id: artifact.id }, status: 'open' });
    }
    return { value: artifact, refs: [ref(artifact)], summary: `匹配 ${matches.length} 条要求，缺少 ${body.missing_req_ids.length} 条依据` };
  }, [ref(brief)], !ctx.run);
  if (result.kind === 'ResumeEvidence') return result;
  return s.artifacts.latest(user, 'ResumeEvidence', { job_id: jobId })!;
}
