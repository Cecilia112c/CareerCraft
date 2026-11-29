import { z } from 'zod';
import { body, numeric, query, type RouteSetup } from './types.js';
import { normalizeDoc, docText, setText, textRefs, canonical } from '../../../agents/contracts/index.js';
import { loadProfile, saveProfile, facts } from '../services/profile.js';
import { addVersion, getVersion, resumeView, syncDiff, applySync, render, exportPdf, latestFeedback } from '../services/resumes.js';
import { ensureBrief } from '../services/jobs.js';
import { check } from '../errors.js';
import { ref } from '../workflows/artifacts.js';
const integer = z.number().int().nonnegative();
const versionParam = (req: any) => numeric(req, 'version');
export const resumeRoutes: RouteSetup = (app, s) => {
  app.post('/api/resumes', async req => {
    const data = body(req, z.object({ job_id: z.number().int().positive().nullable().default(null), title: z.string().max(80).default('') }));
    check(docText(loadProfile(s, req.userId)).length >= 30, '个人资料内容太少，请先完善“我的资料”', 400);
    const job = data.job_id ? s.store.owned('job', data.job_id, req.userId) : undefined;
    if (job) ensureBrief(s, req.userId, job.id);
    return s.store.transaction(() => {
      const resume = s.store.insert('resume', { user_id: req.userId, job_id: data.job_id, title: data.title || (job ? `${job.title}｜${job.company}` : '通用简历') });
      const run = s.workflows.start(req.userId, 'resume_generate', { resume_id: resume.id, job_id: resume.job_id });
      return { resume_id: resume.id, task_id: s.tasks.submit(req.userId, 'resume.generate', { resume_id: resume.id, run_id: run.id }, 'resume:generate').id };
    });
  });
  // 面试 → 简历反馈：前端在简历工坊展示“下一版将参考第 N 轮面试反馈”。
  app.get('/api/jobs/:id/resume-feedback', async req => { const row = latestFeedback(s, req.userId, s.store.owned('job', numeric(req), req.userId).id); return row ? { artifact_id: row.id, version: row.version, ...row.body } : null; });
  app.get('/api/resumes', async req => s.store.list('resume', req.userId).map(r => resumeView(s, r)));
  app.get('/api/resumes/:id', async req => {
    const r = s.store.owned('resume', numeric(req), req.userId), versions = s.store.all('SELECT * FROM resumeversion WHERE resume_id=? ORDER BY version DESC', r.id), current = versions.find(v => v.version === r.current_version);
    return { ...resumeView(s, r), versions: versions.map(v => ({ version: v.version, note: v.note, created_at: v.created_at })), current: current ? { version: current.version, data: current.data } : null };
  });
  app.delete('/api/resumes/:id', async req => { const r = s.store.owned('resume', numeric(req), req.userId); s.store.transaction(() => { s.store.run('DELETE FROM resumeversion WHERE resume_id=?', r.id); s.store.run('DELETE FROM resumepatchfeedback WHERE resume_id=? AND user_id=?', r.id, req.userId); s.store.remove('resume', r.id); }); return { ok: true }; });
  app.get('/api/resumes/:id/versions/:version', async req => { const v = getVersion(s, req.userId, numeric(req), versionParam(req)); return { version: v.version, note: v.note, data: v.data }; });
  app.get('/api/resumes/:id/versions/:version/citations', async req => {
    const doc = normalizeDoc(getVersion(s, req.userId, numeric(req), versionParam(req)).data), known = new Map(facts(s, req.userId).map(f => [f.id, f.statement]));
    return textRefs(doc).filter(t => t.evidence_ids.length).map(t => ({ sentence_id: t.id, text: t.text, citations: t.evidence_ids.map(id => ({ id, statement: known.get(id) ?? null, valid: known.has(id) })) }));
  });
  app.post('/api/resumes/:id/versions', async req => { const data = body(req, z.object({ base_version: integer, data: z.record(z.unknown()), note: z.string().max(100).default('手动编辑') })); const v = addVersion(s, req.userId, numeric(req), data.base_version, data.data, data.note); return { version: v.version, data: v.data }; });
  app.post('/api/resumes/:id/polish', async req => {
    const r = s.store.owned('resume', numeric(req), req.userId), data = body(req, z.object({ version: integer, ids: z.array(z.string()).min(1).max(40), instruction: z.string().max(800).default(''), mode: z.enum(['polish', 'star', 'concise', 'align_jd', 'quantify', 'custom']).default('custom'), scope_label: z.string().max(80).default(''), data: z.record(z.unknown()).optional() }));
    check(data.mode !== 'custom' || data.instruction.trim(), '请输入修改指令', 400); getVersion(s, req.userId, r.id, data.version);
    return { task_id: s.tasks.submit(req.userId, 'resume.polish', { ...data, resume_id: r.id }, 'resume:polish').id };
  });
  app.post('/api/resumes/:id/refresh', async req => {
    const r = s.store.owned('resume', numeric(req), req.userId); check(r.artifact_id && s.store.owned('artifact', r.artifact_id, req.userId).status === 'stale', '当前简历没有过期依据', 409);
    const doc = normalizeDoc(getVersion(s, req.userId, r.id).data), ids = textRefs(doc).filter(r => r.text).map(r => r.id).slice(0, 30); check(ids.length, '没有可检查正文', 400);
    return { task_id: s.tasks.submit(req.userId, 'resume.polish', { resume_id: r.id, version: r.current_version, ids, mode: 'custom', instruction: '依据已经更新，请仅用当前资料及已确认事实检查正文，返回可更新的修改。需要补充的内容写入 needs_confirmation。', refresh: true }, 'resume:refresh').id };
  });
  app.post('/api/resumes/:id/apply-patches', async req => {
    const data = body(req, z.object({ base_version: integer, patches: z.array(z.object({ id: z.string(), new: z.string().min(1) })).min(1).max(100) })), resumeId = numeric(req), doc = normalizeDoc(getVersion(s, req.userId, resumeId, data.base_version).data);
    check(new Set(data.patches.map(p => p.id)).size === data.patches.length, '存在重复修改');
    for (const p of data.patches) check(setText(doc, p.id, p.new), '修改目标不存在', 422);
    const v = addVersion(s, req.userId, resumeId, data.base_version, doc, `AI 润色（${data.patches.length} 处）`); return { version: v.version, data: v.data };
  });
  app.post('/api/resumes/:id/rollback', async req => {
    const data = body(req, z.object({ version: integer })), r = s.store.owned('resume', numeric(req), req.userId), old = getVersion(s, req.userId, r.id, data.version);
    const v = addVersion(s, req.userId, r.id, r.current_version, old.data, `回滚到 v${data.version}`); return { version: v.version, data: v.data };
  });
  app.post('/api/resumes/:id/patch-feedback', async req => {
    const r = s.store.owned('resume', numeric(req), req.userId), data = body(req, z.object({ patch_id: z.string().min(1).max(80), reason: z.enum(['verbose', 'tone', 'unfaithful', 'other']) }));
    s.store.insert('resumepatchfeedback', { user_id: req.userId, resume_id: r.id, ...data });
    const count = s.store.one('SELECT count(*) AS n FROM resumepatchfeedback WHERE user_id=? AND reason=?', req.userId, data.reason)!.n;
    const values: Record<string, string> = { verbose: '简历润色优先简洁表达，避免冗长句子。', tone: '简历润色保持自然语气。', unfaithful: '简历润色保留原有职责边界。' };
    return { count, preference_proposal: count >= 3 && values[data.reason] ? s.memory.add(req.userId, 'resume', values[data.reason], false) : null };
  });
  app.post('/api/render', async (req, reply) => { const data = body(req, z.object({ data: z.record(z.unknown()), interactive: z.boolean().default(true) })); return reply.type('text/html; charset=utf-8').send(await render(data.data, data.interactive)); });
  app.get('/api/resumes/:id/versions/:version/export', async (req, reply) => {
    const format = z.enum(['html', 'pdf']).parse(query(req).format || 'html'), r = s.store.owned('resume', numeric(req), req.userId), v = getVersion(s, req.userId, r.id, versionParam(req)), doc = normalizeDoc(v.data);
    const name = `${doc.basic.name || '简历'}_${r.title}_v${v.version}`.replace(/[\/\\\r\n]/g, '-').slice(0, 80);
    reply.header('Content-Disposition', `attachment; filename="resume-v${v.version}.${format}"; filename*=UTF-8''${encodeURIComponent(name)}.${format}`);
    return reply.type(format === 'pdf' ? 'application/pdf' : 'text/html; charset=utf-8').send(format === 'pdf' ? await exportPdf(doc) : await render(doc));
  });
  app.get('/api/resumes/:id/sync-diff', async req => syncDiff(normalizeDoc(getVersion(s, req.userId, numeric(req), Number(query(req).version)).data), loadProfile(s, req.userId)));
  app.post('/api/resumes/:id/sync-proposal', async req => {
    const r = s.store.owned('resume', numeric(req), req.userId), version = z.coerce.number().int().positive().parse(query(req).version), doc = normalizeDoc(getVersion(s, req.userId, r.id, version).data), diffs = syncDiff(doc, loadProfile(s, req.userId));
    const draft = s.store.list('artifact', req.userId).find(a => a.kind === 'ResumeDraft' && a.subject.resume_id === r.id && a.body.resume_version === version);
    return s.artifacts.save(req.userId, 'ProfileUpdateProposal', { resume_id: r.id, version }, { resume_id: r.id, version, diffs, status: 'proposed' }, { code: 'resume.sync_diff' }, draft ? [ref(draft)] : [], [], true);
  });
  app.post('/api/resumes/:id/sync', async req => {
    const data = body(req, z.object({ version: integer, keys: z.array(z.string()).min(1), proposal_id: z.string().default('') })), r = s.store.owned('resume', numeric(req), req.userId);
    return s.store.transaction(() => {
      const doc = normalizeDoc(getVersion(s, req.userId, r.id, data.version).data), profile = loadProfile(s, req.userId), current = syncDiff(doc, profile);
      const proposal = data.proposal_id ? s.store.owned('artifact', data.proposal_id, req.userId) : undefined;
      if (proposal) {
        check(proposal.kind === 'ProfileUpdateProposal' && proposal.status === 'active' && proposal.subject.resume_id === r.id && proposal.subject.version === data.version, '资料更新提议已失效', 409);
        for (const key of data.keys) check(canonical(current.find(d => d.key === key)) === canonical(proposal.body.diffs.find((d: any) => d.key === key)) && current.some(d => d.key === key), '资料已经变化，请重新查看差异', 409);
      }
      const n = applySync(doc, profile, data.keys); saveProfile(s, req.userId, profile); if (proposal) s.store.update('artifact', proposal.id, { status: 'superseded' }); return { applied: n };
    });
  });
};
