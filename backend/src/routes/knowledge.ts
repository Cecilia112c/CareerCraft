import { z } from 'zod';
import path from 'node:path';
import { hash, canonical } from '../../../agents/contracts/index.js';
import { body, numeric, params, query, upload, type RouteSetup } from './types.js';
import { sourceView, queueExtract, changeClaim, searchKnowledge } from '../services/knowledge.js';
import { saveFile, deleteFile, chunks, redact, githubParts } from '../services/materials.js';
import { projectId } from '../services/profile.js';
import { check } from '../errors.js';
import { now } from '../config.js';
export const knowledgeRoutes: RouteSetup = (app, s) => {
  const quota = (user: number, bytes: number) => check(s.store.list('knowledgesource', user).reduce((n, r) => n + r.size, 0) + bytes <= 500 * 1024 * 1024, '资料库空间不足', 400);
  app.get('/api/knowledge/sources', async req => s.store.list('knowledgesource', req.userId).map(source => { const detail = sourceView(s, req.userId, source); return { ...source, chunk_count: detail.chunks.length, claim_count: detail.claims.length }; }));
  app.get('/api/knowledge/sources/:id', async req => sourceView(s, req.userId, s.store.owned('knowledgesource', numeric(req), req.userId)));
  app.post('/api/knowledge/sources/note', async req => {
    const data = body(req, z.object({ title: z.string().min(1).max(120), text: z.string().min(1).max(100000) })); quota(req.userId, Buffer.byteLength(data.text));
    return s.store.transaction(() => {
      const source = s.store.insert('knowledgesource', { user_id: req.userId, kind: 'note', title: data.title, size: Buffer.byteLength(data.text), sha256: hash(data.text) });
      for (const [ord, text] of chunks(redact(data.text)).entries()) s.store.insert('knowledgechunk', { source_id: source.id, user_id: req.userId, ord, text });
      return { source, task_id: queueExtract(s, req.userId, source.id) };
    });
  });
  app.post('/api/knowledge/sources/github', async req => {
    const data = body(req, z.object({ url: z.string().url() })), [owner, repo] = githubParts(data.url);
    const source = s.store.insert('knowledgesource', { user_id: req.userId, kind: 'github', title: `${owner}/${repo}`, status: 'pending', meta: { url: `https://github.com/${owner}/${repo}` } });
    return { source, task_id: queueExtract(s, req.userId, source.id) };
  });
  app.post('/api/knowledge/sources', async req => {
    const file = await upload(req), ext = path.extname(file.filename).toLowerCase(); check(['.pdf', '.docx', '.md', '.txt', '.zip'].includes(ext), '不支持的文件类型', 400); quota(req.userId, file.data.length);
    const source = s.store.insert('knowledgesource', { user_id: req.userId, kind: ext === '.zip' ? 'repo_zip' : 'document', title: file.filename, filename: file.filename, size: file.data.length, sha256: hash(file.data), status: 'pending' });
    try { const path = await saveFile(req.userId, 'knowledge', `${source.id}${ext}`, file.data, s.uploadDir); return { source: s.store.update('knowledgesource', source.id, { path }), task_id: queueExtract(s, req.userId, source.id) }; }
    catch (e) { s.store.remove('knowledgesource', source.id); throw e; }
  });
  app.post('/api/knowledge/sources/certificate', async req => {
    const file = await upload(req), ext = path.extname(file.filename).toLowerCase(); check(['.pdf', '.png', '.jpg', '.jpeg'].includes(ext), '证书仅支持 PDF、PNG、JPG', 400); quota(req.userId, file.data.length);
    const fields = z.object({ name: z.string().min(1).max(120), issuer: z.string().min(1).max(120), issued_at: z.string().max(40).default('') }).parse(file.fields);
    check(ext === '.pdf' ? file.data.subarray(0, 4).toString() === '%PDF' : ext === '.png' ? file.data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) : file.data[0] === 255 && file.data[1] === 216, '证书文件内容无效', 400);
    const source = s.store.insert('knowledgesource', { user_id: req.userId, kind: 'certificate', title: fields.name, filename: file.filename, size: file.data.length, sha256: hash(file.data), meta: { issuer: fields.issuer, issued_at: fields.issued_at } });
    try {
      const path = await saveFile(req.userId, 'knowledge', `${source.id}${ext}`, file.data, s.uploadDir);
      return s.store.transaction(() => {
        const statement = `${fields.name}｜颁发机构：${fields.issuer}${fields.issued_at ? `｜日期：${fields.issued_at}` : ''}`;
        const chunk = s.store.insert('knowledgechunk', { user_id: req.userId, source_id: source.id, text: statement });
        s.store.insert('evidenceclaim', { user_id: req.userId, statement, claim_type: 'certificate', source_chunk_ids: [chunk.id], source_quote: statement, origin: 'certificate', confidence: 1 });
        return s.store.update('knowledgesource', source.id, { path });
      });
    } catch (e) { s.store.remove('knowledgesource', source.id); throw e; }
  });
  app.patch('/api/knowledge/sources/:id', async req => {
    const source = s.store.owned('knowledgesource', numeric(req), req.userId), data = body(req, z.object({ title: z.string().trim().min(1).max(120).optional(), linked_project_ids: z.array(z.string()).max(30).optional() }));
    for (const id of data.linked_project_ids || []) projectId(s, req.userId, id);
    return s.store.transaction(() => {
      if (data.linked_project_ids?.length === 1) for (const claim of sourceView(s, req.userId, source).claims.filter(c => c.status === 'proposed')) s.store.update('evidenceclaim', claim.id, { project_id: data.linked_project_ids[0] });
      return s.store.update('knowledgesource', source.id, data);
    });
  });
  app.post('/api/knowledge/sources/:id/extract', async req => ({ task_id: queueExtract(s, req.userId, numeric(req)) }));
  app.delete('/api/knowledge/sources/:id', async req => {
    const source = s.store.owned('knowledgesource', numeric(req), req.userId), detail = sourceView(s, req.userId, source), removed = new Set(detail.chunks.map(c => c.id));
    await deleteFile(req.userId, source.path, s.uploadDir);
    s.store.transaction(() => {
      for (const c of detail.claims) {
        const remaining = c.source_chunk_ids.filter((cid: number) => !removed.has(cid));
        if (remaining.length) s.store.update('evidenceclaim', c.id, { source_chunk_ids: remaining }); else s.store.remove('evidenceclaim', c.id);
      }
      s.store.run('DELETE FROM knowledgechunk WHERE source_id=? AND user_id=?', source.id, req.userId); s.store.remove('knowledgesource', source.id); s.artifacts.invalidateEvidence(req.userId);
    }); return { ok: true };
  });
  app.get('/api/knowledge/search', async req => searchKnowledge(s, req.userId, z.string().min(1).max(200).parse(query(req).q || query(req).query)));
  app.get('/api/knowledge/claims', async req => { const status = query(req).status || 'proposed'; check(['proposed', 'confirmed', 'rejected', 'all'].includes(status), '事实状态无效'); return s.store.list('evidenceclaim', req.userId).filter(c => status === 'all' || c.status === status); });
  app.post('/api/knowledge/claims/batch', async req => { const data = body(req, z.object({ ids: z.array(z.number().int().positive()).min(1).max(100), action: z.enum(['confirm', 'reject']) })); return s.store.transaction(() => ({ updated: data.ids.map(id => changeClaim(s, req.userId, id, data.action)).length })); });
  app.post('/api/knowledge/claims/:id/confirm', async req => changeClaim(s, req.userId, numeric(req), 'confirm', body(req, z.object({ statement: z.string().max(2000).optional(), project_id: z.string().optional() }))));
  app.post('/api/knowledge/claims/:id/reject', async req => changeClaim(s, req.userId, numeric(req), 'reject'));
  app.get('/api/material-requests', async req => s.store.list('materialrequest', req.userId).filter(r => r.status === (query(req).status || 'open')));
  app.post('/api/material-requests/:id/confirm', async req => { const row = s.store.owned('materialrequest', numeric(req), req.userId); check(row.status === 'proposed', '只有待确认建议可以确认', 409); return s.store.update('materialrequest', row.id, { status: 'open', updated_at: now() }); });
  app.post('/api/material-requests/:id/answer', async req => {
    const row = s.store.owned('materialrequest', numeric(req), req.userId); check(['open', 'resolved'].includes(row.status), '补充请求不可回答', 409);
    const data = body(req, z.object({ text: z.string().trim().min(1).max(2000), project_id: z.string().default('') })); projectId(s, req.userId, data.project_id || row.target.project_id || '');
    return s.store.transaction(() => {
      const claim = s.store.insert('evidenceclaim', { user_id: req.userId, statement: data.text, project_id: data.project_id || row.target.project_id || '', status: 'confirmed', level: 'L1', origin: 'user_answer', confidence: 1, confirmed_at: now() });
      const request = s.store.update('materialrequest', row.id, { status: 'resolved', resolution: { ...row.resolution, claim_id: claim.id }, updated_at: now() }); s.artifacts.invalidateEvidence(req.userId); return { request, claim };
    });
  });
  app.post('/api/material-requests/:id/attach', async req => {
    const row = s.store.owned('materialrequest', numeric(req), req.userId); check(['open', 'resolved'].includes(row.status), '补充请求不可关联材料', 409);
    const data = body(req, z.object({ source_id: z.number().int().positive() }));
    const source = s.store.owned('knowledgesource', data.source_id, req.userId);
    check(source.status === 'ready', '附件尚未解析完成', 409);
    const claims = sourceView(s, req.userId, source).claims.filter(claim => claim.status === 'proposed');
    check(claims.length, '附件中没有可用的经历摘录，请补充文字', 422);
    return s.store.transaction(() => {
      for (const claim of claims) s.store.update('evidenceclaim', claim.id, { status: 'confirmed', level: 'L1', origin: 'user_upload_auto', confirmed_at: now() });
      const request = s.store.update('materialrequest', row.id, { status: 'resolved', resolution: { ...row.resolution, source_id: source.id, claim_ids: claims.map(claim => claim.id) }, updated_at: now() });
      s.artifacts.invalidateEvidence(req.userId);
      return { request, claim_ids: claims.map(claim => claim.id) };
    });
  });
  app.post('/api/material-requests/:id/dismiss', async req => { const row = s.store.owned('materialrequest', numeric(req), req.userId); return s.store.update('materialrequest', row.id, { status: 'dismissed', updated_at: now() }); });
};
