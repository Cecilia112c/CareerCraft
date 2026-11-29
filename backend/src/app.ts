import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import staticFiles from '@fastify/static';
import { existsSync, mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { ROOT, DATA_DIR, UPLOAD_DIR } from './config.js';
import { Store } from './db/store.js';
import { Memory } from '../../agents/harness/memory.js';
import { Runtime, type Provider } from '../../agents/harness/runtime.js';
import { Workflows } from './workflows/engine.js';
import { Artifacts } from './workflows/artifacts.js';
import { Tasks } from './services/tasks.js';
import type { Services } from './services/context.js';
import { importJobs } from './services/jobs.js';
import { generate, polish } from './services/resumes.js';
import { prepareInterview, answerInterview, finishInterview } from './services/interviews.js';
import { extractKnowledge } from './services/knowledge.js';
import { marketInsight, startScheduler } from './services/insights.js';
import { parseRules, parseWithModel } from '../../agents/parser_agent/index.js';
import { authRoutes } from './routes/auth.js';
import { profileRoutes } from './routes/profile.js';
import { jobRoutes } from './routes/jobs.js';
import { knowledgeRoutes } from './routes/knowledge.js';
import { resumeRoutes } from './routes/resumes.js';
import { interviewRoutes } from './routes/interviews.js';
import { systemRoutes } from './routes/system.js';
import { check, errorText } from './errors.js';

export type AppOptions = { database?: string; memoryDatabase?: string; uploadDirectory?: string; provider?: Provider; background?: boolean; logger?: boolean };
export async function createApp(options: AppOptions = {}) {
  const temporaryUploads = options.database === ':memory:' && !options.uploadDirectory ? mkdtempSync(path.join(tmpdir(), 'cc-isolated-uploads-')) : undefined;
  const uploadDir = path.resolve(options.uploadDirectory || temporaryUploads || (options.database ? `${options.database}.uploads` : UPLOAD_DIR));
  if (options.database) check(uploadDir !== path.resolve(UPLOAD_DIR), '独立数据库禁止复用生产上传目录', 500);
  const memoryPath = options.memoryDatabase || (options.database === ':memory:' ? ':memory:' : options.database ? `${options.database}.memory.db` : path.join(DATA_DIR, 'agent_memory.db'));
  const store = new Store(options.database), memory = new Memory(memoryPath);
  const s: Services = { store, memory, runtime: new Runtime(store, memory, options.provider), artifacts: new Artifacts(store), workflows: new Workflows(store), tasks: new Tasks(store), uploadDir };
  s.tasks.register('jobs.import', (p, ctx) => importJobs(s, p, ctx));
  s.tasks.register('resume.generate', (p, ctx) => generate(s, p, ctx));
  s.tasks.register('resume.polish', async (p, ctx) => {
    const result = await polish(s, p, ctx);
    if (p.refresh) ctx.commit(() => {
      for (const question of result.needs_confirmation.slice(0, 10)) {
        if (!store.list('materialrequest', ctx.user).some(r => r.target.resume_id === p.resume_id && r.question === question && r.status === 'open')) store.insert('materialrequest', { user_id: ctx.user, target: { resume_id: p.resume_id }, gap_type: 'resume_refresh', question, status: 'open' });
      }
    }); return result;
  });
  s.tasks.register('interview.prepare', (p, ctx) => prepareInterview(s, p, ctx));
  s.tasks.register('interview.answer', (p, ctx) => answerInterview(s, p, ctx));
  s.tasks.register('interview.finish', async (p, ctx) => {
    try { return await finishInterview(s, p, ctx); }
    catch (e) { const iv = store.get('interview', p.interview_id); if (iv) store.update('interview', iv.id, { state: { ...iv.state, busy: false } }); throw e; }
  });
  s.tasks.register('knowledge.extract', (p, ctx) => extractKnowledge(s, p, ctx));
  s.tasks.register('insights.market', (p, ctx) => marketInsight(s, p, ctx));
  s.tasks.register('document.parse', async (p, ctx) => {
    const doc = store.owned('document', p.document_id, ctx.user); ctx.report(15, '解析简历分区');
    const warnings: string[] = []; let profile = parseRules(doc.text);
    if (p.mode === 'llm') try { profile = await parseWithModel(s.runtime, doc.text, { user: ctx.user, signal: ctx.signal }); }
    catch (e) { if (ctx.signal.aborted) throw e; warnings.push(`AI 抽取失败，已使用规则结果：${errorText(e)}`); }
    return { mode: p.mode, sections: [{ type: 'all', title: '全文', text: doc.text }], profile, unparsed: [], warnings, degraded: warnings.length > 0 };
  });
  const app = Fastify({ logger: options.logger ?? false, bodyLimit: 2 * 1024 * 1024, requestTimeout: 120000 });
  const routes: { method: string; path: string }[] = [];
  app.addHook('onRoute', route => { for (const method of Array.isArray(route.method) ? route.method : [route.method]) if (method !== 'HEAD') routes.push({ method, path: route.url }); });
  await app.register(cors, { origin: ['http://localhost:5173', 'http://127.0.0.1:5173'], credentials: true });
  await app.register(multipart, { limits: { fileSize: 20 * 1024 * 1024, files: 1, parts: 9 } });
  app.setErrorHandler((error, _req, reply) => {
    const e = error as Error & { statusCode?: number; code?: string };
    const status = e instanceof z.ZodError ? 422 : e.statusCode || (e.code === 'SQLITE_BUSY' ? 409 : 500);
    if (status >= 500) app.log.error(error);
    const detail = e instanceof z.ZodError ? e.issues.map(i => `${i.path.join('.')}: ${i.message}`).slice(0, 5).join('；') : status >= 500 && !e.statusCode ? '服务处理失败，请查看后端运行日志' : e.message;
    reply.code(status).send({ detail });
  });
  for (const setup of [authRoutes, profileRoutes, jobRoutes, knowledgeRoutes, resumeRoutes, interviewRoutes, systemRoutes]) setup(app, s);
  const frontend = path.join(ROOT, 'frontend/dist');
  if (existsSync(path.join(frontend, 'index.html'))) await app.register(staticFiles, { root: frontend, prefix: '/' });
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api') || !existsSync(path.join(frontend, 'index.html')) || req.method !== 'GET') return reply.code(404).send({ detail: '接口不存在' });
    return reply.sendFile('index.html');
  });
  let stopScheduler: (() => void) | undefined;
  app.addHook('onReady', async () => { if (options.background !== false) { s.tasks.start(); stopScheduler = startScheduler(s); } });
  app.addHook('onClose', async () => { stopScheduler?.(); await s.tasks.close(); memory.close(); store.close(); if (temporaryUploads) await rm(temporaryUploads, { recursive: true, force: true }); });
  return { app, services: s, routes };
}
