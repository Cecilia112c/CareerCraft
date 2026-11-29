import { z } from 'zod';
import { body, numeric, upload, type RouteSetup } from './types.js';
import { loadProfile, saveProfile } from '../services/profile.js';
import { readMaterial, saveFile, deleteFile } from '../services/materials.js';
import { check } from '../errors.js';
export const profileRoutes: RouteSetup = (app, s) => {
  app.get('/api/profile', async req => ({ data: loadProfile(s, req.userId), updated_at: s.store.one('SELECT * FROM profile WHERE user_id=?', req.userId)?.updated_at || null }));
  app.put('/api/profile', async req => saveProfile(s, req.userId, body(req, z.object({ data: z.record(z.unknown()) })).data));
  const view = (r: any) => ({ id: r.id, filename: r.filename, has_text: !!r.text?.trim(), created_at: r.created_at });
  app.get('/api/documents', async req => s.store.list('document', req.userId).map(view));
  app.post('/api/documents', async req => {
    const file = await upload(req, 10 * 1024 * 1024), text = await readMaterial(file.data, '.pdf');
    const doc = s.store.insert('document', { user_id: req.userId, filename: file.filename || 'resume.pdf', text });
    try { const path = await saveFile(req.userId, '', `${doc.id}.pdf`, file.data, s.uploadDir); return view(s.store.update('document', doc.id, { path })); }
    catch (e) { s.store.remove('document', doc.id); throw e; }
  });
  app.delete('/api/documents/:id', async req => { const doc = s.store.owned('document', numeric(req), req.userId); await deleteFile(req.userId, doc.path, s.uploadDir); s.store.remove('document', doc.id); return { ok: true }; });
  app.post('/api/documents/:id/parse', async req => {
    const doc = s.store.owned('document', numeric(req), req.userId), data = body(req, z.object({ mode: z.enum(['rule', 'llm']).default('llm') }));
    return { task_id: s.tasks.submit(req.userId, 'document.parse', { document_id: doc.id, mode: data.mode }, `parse:${data.mode}`).id };
  });
};
