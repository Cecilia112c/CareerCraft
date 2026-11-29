import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { JWT_SECRET, UPLOAD_DIR } from '../config.js';
import { check } from '../errors.js';
import { body, type RouteSetup } from './types.js';
const Credentials = z.object({ username: z.string().min(3).max(32).regex(/^[A-Za-z0-9_\-.@\u4e00-\u9fff]+$/), password: z.string().min(6).max(64) });
export const authRoutes: RouteSetup = (app, s) => {
  app.decorateRequest('userId', 0);
  app.addHook('onRequest', async req => {
    const pathname = req.url.split('?')[0];
    if (!pathname.startsWith('/api/') || ['/api/auth/register', '/api/auth/login', '/api/health'].includes(pathname) || req.method === 'OPTIONS') return;
    try {
      const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1]; check(token, '请先登录', 401);
      const payload = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
      check(typeof payload !== 'string' && /^\d+$/.test(payload.sub || ''), '登录已失效', 401);
      const user = Number(payload.sub); check(s.store.get('user', user), '登录已失效', 401); req.userId = user;
    } catch { check(false, '登录已失效，请重新登录', 401); }
  });
  const response = (user: any) => ({ token: jwt.sign({}, JWT_SECRET, { algorithm: 'HS256', subject: String(user.id), expiresIn: '7d' }), user: { id: user.id, username: user.username } });
  app.post('/api/auth/register', async req => {
    const data = body(req, Credentials); check(!s.store.one('SELECT id FROM user WHERE username=?', data.username), '用户名已被注册', 400);
    const password_hash = await bcrypt.hash(data.password, 12);
    return s.store.transaction(() => {
      check(!s.store.one('SELECT id FROM user WHERE username=?', data.username), '用户名已被注册', 400);
      const user = s.store.insert('user', { username: data.username, password_hash }); s.store.insert('profile', { user_id: user.id }); return response(user);
    });
  });
  app.post('/api/auth/login', async req => {
    const data = body(req, Credentials), user = s.store.one('SELECT * FROM user WHERE username=?', data.username);
    check(user && await bcrypt.compare(data.password, user.password_hash), '用户名或密码错误', 400); return response(user);
  });
  app.get('/api/auth/me', async req => { const user = s.store.get('user', req.userId)!; return { id: user.id, username: user.username }; });
  app.delete('/api/auth/me', async req => {
    const data = body(req, z.object({ password: z.string() })), user = s.store.get('user', req.userId)!;
    check(await bcrypt.compare(data.password, user.password_hash), '密码不正确', 400);
    await s.tasks.cancelUser(user.id);
    s.store.transaction(() => {
      s.store.run('DELETE FROM workflowstep WHERE run_id IN (SELECT id FROM workflowrun WHERE user_id=?)', user.id);
      s.store.run('DELETE FROM resumeversion WHERE resume_id IN (SELECT id FROM resume WHERE user_id=?)', user.id);
      for (const table of ['durable_work', 'artifact_revision', 'artifact_head', 'tool_receipt', 'agent_trace', 'agent_session', 'artifact', 'evidenceclaim', 'materialrequest', 'resumepatchfeedback', 'knowledgechunk', 'knowledgesource', 'task', 'interview', 'todo', 'insightsnapshot', 'pushsetting', 'document', 'resume', 'job', 'profile', 'workflowrun', 'lead']) {
        if (s.store.table(table).has('user_id')) s.store.run(`DELETE FROM "${table}" WHERE user_id=?`, user.id);
      }
      s.store.remove('user', user.id);
    });
    s.memory.forgetUser(user.id);
    const folder = path.resolve(s.uploadDir, String(user.id)); check(path.dirname(folder) === path.resolve(s.uploadDir), '账号文件目录无效', 500);
    await rm(folder, { recursive: true, force: true }); return { ok: true };
  });
};
