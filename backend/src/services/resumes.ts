import { z } from 'zod';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { normalizeDoc, ProjectSchema, textRefs, iterProjects, docText, setText, hash, canonical, type ResumeDoc, type ArtifactRef } from '../../../agents/contracts/index.js';
import type { Tool } from '../../../agents/harness/tools.js';
import type { Services } from './context.js';
import type { JobContext } from './tasks.js';
import type { Row } from '../db/store.js';
import { loadProfile, facts, factHash, validateCitations } from './profile.js';
import { ensureBrief, matchEvidence } from './jobs.js';
import { searchKnowledge } from './knowledge.js';
import { terms } from '../../../agents/jd_agent/index.js';
import { check } from '../errors.js';
import { ROOT, now } from '../config.js';
import { ref } from '../workflows/artifacts.js';

export function getVersion(s: Services, user: number, resumeId: number, version?: number) {
  const resume = s.store.owned('resume', resumeId, user);
  const row = s.store.one('SELECT * FROM resumeversion WHERE resume_id=? AND version=?', resume.id, version ?? resume.current_version);
  check(row, '该版本不存在（简历可能仍在生成中）', 404); return row;
}
export function resumeView(s: Services, row: Row) {
  const job = row.job_id ? s.store.get('job', row.job_id) : undefined;
  const artifact = row.artifact_id ? s.store.get('artifact', row.artifact_id) : undefined;
  return { ...row, job_title: job ? `${job.title}｜${job.company}` : '', artifact_status: artifact?.status || 'unknown' };
}
export function addVersion(s: Services, user: number, resumeId: number, base: number, data: unknown, note: string, inputs: ArtifactRef[] = [], evidenceId = '', historical = false) {
  const doc = normalizeDoc(data); validateCitations(s, user, doc);
  return s.store.transaction(() => {
    s.store.owned('resume', resumeId, user);
    s.artifacts.validate(user, inputs, historical);
    const changed = s.store.run('UPDATE resume SET current_version=current_version+1,updated_at=? WHERE id=? AND user_id=? AND current_version=?', now(), resumeId, user, base);
    check(changed.changes === 1, '简历已被其他请求更新，请刷新后再操作', 409);
    const version = s.store.insert('resumeversion', { resume_id: resumeId, version: base + 1, data: doc, note: note.slice(0, 100), evidence_artifact_id: evidenceId });
    const artifact = s.artifacts.save(user, 'ResumeDraft', { resume_id: resumeId }, { resume_version: version.version, job_id: doc.target_job_id }, { agent: 'resume', spec_id: 'resume.version' }, inputs, [], historical);
    s.store.update('resume', resumeId, { artifact_id: artifact.id }); return version;
  });
}
export function generationHandoff(s: Services, user: number, jobId: number, matchedId?: string) {
  const brief = ensureBrief(s, user, jobId), matched = matchedId ? s.store.owned('artifact', matchedId, user) : s.artifacts.latest(user, 'ResumeEvidence', { job_id: jobId });
  check(matched?.kind === 'ResumeEvidence' && matched.subject.job_id === jobId, '岗位匹配交接不存在', 409);
  s.artifacts.validate(user, [ref(brief), ref(matched)]);
  check(matched.inputs.some((r: Row) => canonical(r) === canonical(ref(brief))), '岗位要求已经变化，请重新匹配', 409);
  const reqs = brief.body.requirements, reqIds = reqs.map((r: Row) => r.req_id).sort();
  check(canonical(reqIds) === canonical(matched.body.matches.map((m: Row) => m.req_id).sort()), '交接要求覆盖不完整', 409);
  const known = new Map(facts(s, user).map(f => [f.id, f]));
  for (const match of matched.body.matches) {
    check(reqs.some((r: Row) => r.req_id === match.req_id && r.text === match.requirement), '交接要求内容不一致', 409);
    for (const evidence of match.evidence || []) {
      const actual = known.get(evidence.id || evidence.evidence_id);
      check(actual && actual.statement === evidence.statement && actual.project_id === (evidence.project_id || ''), '交接引用的资料已变化', 409);
    }
  }
  if (matched.body.fact_snapshot_hash) check(matched.body.fact_snapshot_hash === factHash(s, user), '依据快照已过期', 409);
  return { brief, matched };
}
/** 读取该岗位最新且有效的面试反馈（Interview Agent → Resume Agent 交接）。 */
export function latestFeedback(s: Services, user: number, jobId?: number | null) {
  if (!jobId) return undefined;
  const row = s.artifacts.latest(user, 'ResumeFeedback', { job_id: jobId });
  return row?.status === 'active' ? row : undefined;
}
const trend = (xs: number[]) => xs.length < 2 ? 'new' : xs.at(-1)! > xs[0] ? 'improving' : xs.at(-1)! < xs[0] ? 'worse' : 'flat';
const sameProject = (a: string, b: string) => !!a && !!b && (a.includes(b) || b.includes(a));
/**
 * 把账本压缩成单个项目的上下文：只给本项目 open 项（含分数趋势）和已解决维度，
 * 风险只取提到本项目的，建议取最新 3 条；轮次只给总分轨迹。
 */
export function feedbackFor(feedback: Row | undefined, projectName: string) {
  if (!feedback) return null;
  const b = feedback.body, mine = (xs: Row[]) => xs.filter(i => !projectName || sameProject(i.project, projectName));
  return {
    rounds: b.rounds.map((r: Row) => r.overall),
    focus: mine(b.open).slice(0, 4).map((i: Row) => ({ dimension: i.dimension, scores: i.scores, trend: trend(i.scores) })),
    keep: [...new Set(mine(b.resolved).map((i: Row) => i.dimension))],
    risks: b.risks.filter((r: string) => !projectName || r.includes(projectName)).slice(0, 3),
    suggestions: b.suggestions.slice(0, 3),
  };
}
const ProjectRewrite =ProjectSchema.pick({ background: true, responsibilities: true, impact: true, keywords: true });
export async function generate(s: Services, payload: Row, ctx: JobContext) {
  const resume = s.store.owned('resume', payload.resume_id, ctx.user);
  const run = payload.run_id ? s.store.owned('workflowrun', payload.run_id, ctx.user) : s.workflows.start(ctx.user, 'resume_generate', { resume_id: resume.id, job_id: resume.job_id });
  const completed = s.store.one("SELECT * FROM workflowstep WHERE run_id=? AND name='定向简历已生成' AND status='done'", run.id);
  if (completed?.output_value) return completed.output_value;
  let handoff: ReturnType<typeof generationHandoff> | undefined;
  if (resume.job_id) {
    ctx.report(5, '匹配岗位要求与已确认依据');
    const matched = await matchEvidence(s, ctx.user, resume.job_id, { signal: ctx.signal, run, supplements: payload.supplements });
    if (matched.body.missing_req_ids?.length && !payload.skip_gate) {
      s.workflows.wait(run, '等待补充资料', [ref(matched)]);
      return { resume_id: resume.id, workflow_id: run.id, waiting_user: true, missing_req_ids: matched.body.missing_req_ids,
        missing_requirements: matched.body.matches.filter((m: Row) => m.coverage === 'none').map((m: Row) => ({ req_id: m.req_id, requirement: m.requirement, reason: m.reason })) };
    }
    handoff = generationHandoff(s, ctx.user, resume.job_id, matched.id);
  }
  const feedback = latestFeedback(s, ctx.user, resume.job_id);
  const refs = [...(handoff ? [ref(handoff.brief), ref(handoff.matched)] : []), ...(feedback ? [ref(feedback)] : [])], originalFacts = factHash(s, ctx.user), profile = loadProfile(s, ctx.user), sourceHash = hash(profile), base = resume.current_version;
  return s.workflows.execute(run, '定向简历已生成', async step => {
    const doc = normalizeDoc(profile), allFacts = facts(s, ctx.user), projects = iterProjects(doc);
    for (const [n, project] of projects.entries()) {
      ctx.report(15 + Math.round(n / Math.max(projects.length, 1) * 65), `优化项目 ${n + 1}/${projects.length}`);
      const projectFacts = allFacts.filter(f => f.project_id === project.id), matches = handoff?.matched.body.matches.map((m: Row) => ({ ...m, evidence: m.evidence.filter((f: Row) => f.project_id === project.id) })).filter((m: Row) => m.evidence.length) || [];
      const result = await s.runtime.invoke({ id: 'resume.rewrite_project', agent: 'resume', prompt: 'agents/resume_agent/prompts/generate_item.md', instruction: '根据项目材料和关联的确认事实进行 STAR 改写。保留原有条目 ID；引用证据写入 evidence_ids。', schema: ProjectRewrite, materials: ['project', 'confirmed_evidence', 'matched_evidence', 'job', 'pending_claims', 'interview_feedback', 'retrieved_knowledge'], namespaces: ['global', 'resume'], skills: ['star-writing'], tools: ['search_knowledge'], maxIterations: 4, maxTools: 2, maxTokens: 32000 }, { project, pending_claims: payload.supplements || [], confirmed_evidence: projectFacts, matched_evidence: matches, job: handoff?.brief.body || null, interview_feedback: feedbackFor(feedback, project.name), retrieved_knowledge: retrievedKnowledge(s, ctx.user, `${project.name} ${project.keywords.join(' ')} ${handoff?.brief.body.requirements?.map((r: Row) => r.text).join(' ') || ''}`).filter(f => !f.project_id || f.project_id === project.id) }, { user: ctx.user, session: `resume:${resume.id}`, signal: ctx.signal, workflow_step_id: step.id, tools: generationTools(s, ctx.user, project.id), snapshot: hash({ project: project.id, facts: originalFacts }) });
      // Validate project citation ownership before it can become a persisted resume.
      const permitted = new Set([...projectFacts.map(f => f.id), ...allFacts.filter(f => !f.project_id).map(f => f.id)]);
      for (const item of [...result.background, ...result.responsibilities, ...result.impact]) for (const citation of item.evidence_ids) check(permitted.has(citation), '项目改写引用了其他项目的依据', 422);
      Object.assign(project, result);
    }
    ctx.report(85, '生成求职方向和个人简介');
    const headline = await s.runtime.invoke({ id: 'resume.headline', agent: 'resume', prompt: 'agents/resume_agent/prompts/headline.md', instruction: '撰写 headline 与 summary，只使用提供的事实，突出目标岗位匹配能力。', schema: z.object({ headline: z.string(), summary: z.string() }), materials: ['profile_brief', 'matched_evidence', 'job', 'pending_claims'], namespaces: ['global', 'resume'], maxTokens: 40000 }, { profile_brief: doc, pending_claims: payload.supplements || [], matched_evidence: handoff?.matched.body || null, job: handoff?.brief.body || null }, { user: ctx.user, signal: ctx.signal, workflow_step_id: step.id });
    Object.assign(doc.basic, headline); doc.target_job_id = resume.job_id;
    return doc;
  }, (doc) => ctx.commit(() => {
    check(hash(loadProfile(s, ctx.user)) === sourceHash && factHash(s, ctx.user) === originalFacts, '生成期间资料已变化，请重新生成', 409);
    if (handoff) generationHandoff(s, ctx.user, resume.job_id, handoff.matched.id);
    if (feedback) s.artifacts.validate(ctx.user, [ref(feedback)]);
    const version = addVersion(s, ctx.user, resume.id, base, doc, feedback ? `AI 生成（参考 ${feedback.body.rounds.length} 轮面试反馈）` : 'AI 生成（STAR 润色）', refs, handoff?.matched.id);
    const draft = s.store.get('artifact', s.store.get('resume', resume.id)!.artifact_id)!;
    return { value: { resume_id: resume.id, version: version.version, warnings: [], workflow_id: run.id }, refs: [ref(draft)], summary: `ResumeDraft v${version.version}` };
  }), handoff ? [ref(handoff.matched)] : []);
}
const PolishSchema = z.object({ patches: z.array(z.object({ id: z.string(), new_text: z.string(), reason: z.string().default(''), evidence_ids: z.array(z.string()).default([]) })), needs_confirmation: z.array(z.string()).default([]) });
function relatedChunks(s: Services, user: number, query: string) {
  const keywords = [...terms(query)].slice(0, 8);
  const words = [...query.matchAll(/[A-Za-z][A-Za-z0-9+#.-]{2,}|[\u4e00-\u9fff]{3,12}/g)].map(m => m[0]).slice(0, 8);
  const tokens = [...new Set([...keywords, ...words])];
  return tokens.length ? searchKnowledge(s, user, tokens.join(' ')) : [];
}
export function retrievedKnowledge(s: Services, user: number, query: string) {
  const chunks = relatedChunks(s, user, query);
  const rank = new Map(chunks.map((chunk: Row, index: number) => [chunk.id, index]));
  return s.store.list('evidenceclaim', user)
    .filter(claim => claim.status === 'confirmed' && claim.level === 'L1' && claim.source_chunk_ids?.some((id: number) => rank.has(id)))
    .sort((a, b) => Math.min(...a.source_chunk_ids.filter((id: number) => rank.has(id)).map((id: number) => rank.get(id)!)) - Math.min(...b.source_chunk_ids.filter((id: number) => rank.has(id)).map((id: number) => rank.get(id)!)))
    .slice(0, 8).map(claim => ({ id: `claim:${claim.id}`, statement: claim.statement, project_id: claim.project_id }));
}
export function retrievedMaterials(s: Services, user: number, query: string) {
  return relatedChunks(s, user, query).flatMap((chunk: Row) => {
    const source = s.store.get('knowledgesource', chunk.source_id);
    return source?.user_id === user && ['document', 'note'].includes(source.kind)
      ? [{ source_id: source.id, title: source.title, chunk_id: chunk.id, excerpt: chunk.text.slice(0, 800) }] : [];
  }).slice(0, 6);
}
export function polishTools(s: Services, user: number, job: Row | undefined): Tool[] {
  return [
    { name: 'get_material', description: '读取按需岗位材料', schema: z.object({ name: z.string() }), parameters: { type: 'object', properties: { name: { type: 'string', enum: ['job_detail'] } }, required: ['name'] }, effect: 'read', execute: args => { check(args.name === 'job_detail', '材料未授权', 403); return job?.data || {}; } },
    { name: 'remember_preference', description: '提出待用户确认的写作偏好', schema: z.object({ value: z.string().min(2).max(200) }), parameters: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] }, effect: 'write', execute: (args, ctx) => ctx.commit(() => s.memory.add(user, 'resume', args.value, false)) },
    { name: 'search_knowledge', description: '检索当前用户资料库中的可引用事实和 PDF、Word 等附件摘录', schema: z.object({ query: z.string().max(200) }), parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }, effect: 'read', execute: args => ({ evidence: retrievedKnowledge(s, user, args.query), excerpts: retrievedMaterials(s, user, args.query) }) },
  ];
}
/** 生成阶段的轻量 RAG 工具：只返回当前项目或通用的 L1 事实，以及附件原文片段。 */
export function generationTools(s: Services, user: number, projectId: string): Tool[] {
  return [{ name: 'search_knowledge', description: '按关键词检索资料库：返回本项目可引用的已确认事实和附件原文片段', schema: z.object({ query: z.string().max(200) }), parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }, effect: 'read',
    execute: args => ({ evidence: retrievedKnowledge(s, user, args.query).filter(f => !f.project_id || f.project_id === projectId), excerpts: retrievedMaterials(s, user, args.query) }) }];
}
export async function polish(s: Services, payload: Row, ctx: JobContext) {
  const resume = s.store.owned('resume', payload.resume_id, ctx.user), doc = normalizeDoc(payload.data ?? getVersion(s, ctx.user, resume.id, payload.version).data);
  const all = textRefs(doc), selected = all.filter(r => payload.ids.some((key: string) => r.id === key || r.project_id === key || key === 'basic' && r.id.startsWith('basic.') || doc.experience.some(e => e.id === key && e.projects.some(p => p.id === r.project_id)) || doc.education.some(e => e.id === key && e.bullets.some(b => b.id === r.id))));
  check(selected.length, '所选范围内没有可修改正文', 400);
  const job = resume.job_id ? s.store.owned('job', resume.job_id, ctx.user) : undefined;
  const job_brief = job ? { title: job.title, company: job.company, requirements: job.data?.requirements || [], keywords: job.data?.keywords || [] } : null;
  const query = `${payload.instruction || ''} ${job?.title || ''} ${job_brief?.keywords.join(' ') || ''} ${job_brief?.requirements.join(' ') || ''} ${selected.map(item => item.text).join(' ')}`;
  const retrieved_knowledge = retrievedKnowledge(s, ctx.user, query);
  const retrieved_materials = retrievedMaterials(s, ctx.user, query);
  const fb = latestFeedback(s, ctx.user, resume.job_id), projectNames = [...new Set(selected.map(r => r.context.split('｜')[0]))];
  const interview_feedback = fb ? projectNames.map(n => feedbackFor(fb, n)).find(f => f && (f.focus.length || f.risks.length)) || feedbackFor(fb, '') : null;
  ctx.report(10, '按指令润色选中内容');
  const result = await s.runtime.invoke({ id: 'resume.polish', agent: 'resume', prompt: 'agents/resume_agent/prompts/polish.md', instruction: '只修改 selected 中的 ID，返回 patches:[{id,new_text,reason,evidence_ids}] 和 needs_confirmation。已预取相关资料和写作偏好，通常无需再调用读取工具。', schema: PolishSchema, materials: ['selected', 'profile', 'job_brief', 'confirmed_evidence', 'retrieved_knowledge', 'retrieved_materials', 'interview_feedback'], namespaces: ['global', 'resume'], skills: ['resume-polish', 'star-writing'], working: true, tools: ['get_material', 'remember_preference', 'search_knowledge'], maxIterations: 5, maxTools: 3, maxTokens: 45000 }, { selected, profile: loadProfile(s, ctx.user), job_brief, confirmed_evidence: facts(s, ctx.user), retrieved_knowledge, retrieved_materials, interview_feedback }, { user: ctx.user, session: `resume:${resume.id}`, signal: ctx.signal, instruction: payload.instruction || payload.mode, snapshot: hash({ data: doc, facts: factHash(s, ctx.user), job: job?.raw_sha256 }), tools: polishTools(s, ctx.user, job), variables: { mode: payload.mode, scope_label: payload.scope_label || '', job_keywords: job_brief?.keywords.join('、') || '' } });
  const known = new Set(facts(s, ctx.user).map(f => f.id));
  for (const patch of result.patches) { check(selected.some(r => r.id === patch.id), '润色输出越过选择范围', 422); check(patch.evidence_ids.every(eid => known.has(eid)), '润色引用无效依据', 422); }
  return { patches: result.patches.map(p => ({ ...p, old: selected.find(r => r.id === p.id)!.text, new: p.new_text })), needs_confirmation: result.needs_confirmation, base_version: payload.version };
}
export function syncDiff(doc: ResumeDoc, profile: ResumeDoc) {
  const existing = textRefs(profile), byId = new Map(textRefs(doc).map(r => [r.id, r]));
  const diffs = existing.flatMap(r => { const next = byId.get(r.id); return next?.text && next.text.trim() !== r.text.trim() ? [{ key: r.id, kind: 'replace', context: r.context, old: r.text, new: next.text }] : []; });
  const ids = new Set(existing.map(r => r.id));
  for (const p of iterProjects(doc)) {
    const old = iterProjects(profile).find(q => q.id === p.id); if (!old) continue;
    for (const field of ['background', 'responsibilities', 'impact'] as const) for (const item of p[field]) if (!ids.has(item.id) && item.text) diffs.push({ key: `add:${p.id}:${field}:${item.id}`, kind: 'add', context: `${p.name}｜${field}`, old: '', new: item.text });
    if (p.keywords.length && canonical(p.keywords) !== canonical(old.keywords)) diffs.push({ key: `${p.id}.keywords`, kind: 'replace', context: `${p.name}｜技术关键词`, old: old.keywords.join(' / '), new: p.keywords.join(' / ') });
  }
  return diffs;
}
export function applySync(doc: ResumeDoc, profile: ResumeDoc, keys: string[]) {
  let count = 0;
  for (const diff of syncDiff(doc, profile).filter(d => keys.includes(d.key))) {
    if (diff.kind === 'add') {
      // UUIDs do not contain colons, legacy entity IDs are also colon-free.
      const [, projectId, field, itemId] = diff.key.split(':'); const project = iterProjects(profile).find(p => p.id === projectId);
      if (project && ['background', 'responsibilities', 'impact'].includes(field)) { (project as any)[field].push({ id: itemId, text: diff.new, evidence_ids: [] }); count++; }
    } else if (setText(profile, diff.key, diff.new)) count++;
  }
  return count;
}
export async function render(data: unknown, interactive = false) {
  const doc = normalizeDoc(data), template = await readFile(path.join(ROOT, 'agents/resume_agent/template/resume_template.html'), 'utf8');
  return template.replace('__INTERACTIVE__', String(interactive)).replace('__RESUME_JSON__', JSON.stringify(doc).replaceAll('<', '\\u003c'));
}
export async function exportPdf(data: unknown) {
  const html = await render(data, false);
  const channel = process.env.PLAYWRIGHT_CHANNEL || (!existsSync(chromium.executablePath()) && process.platform === 'win32' ? 'msedge' : undefined);
  const browser = await chromium.launch({ headless: true, ...(channel ? { channel } : {}) });
  try {
    const context = await browser.newContext({ offline: true });
    await context.route('**/*', route => route.abort());
    const page = await context.newPage(); await page.setContent(html, { waitUntil: 'load', timeout: 20000 });
    await page.evaluate(() => document.fonts.ready);
    return await page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true });
  } finally { await browser.close(); }
}
