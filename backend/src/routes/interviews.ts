import { z } from 'zod';
import { body, numeric, type RouteSetup } from './types.js';
import { hash } from '../../../agents/contracts/index.js';
import { createInterview, interviewView } from '../services/interviews.js';
import { check } from '../errors.js';
const Create = z.object({ job_id: z.number().int().positive(), source: z.object({ type: z.enum(['document', 'resume', 'profile']), id: z.number().int().positive().optional(), version: z.number().int().positive().optional() }), total: z.number().int().min(4).max(20).default(10), mode: z.enum(['blind', 'contrast']).default('blind') });
export const interviewRoutes: RouteSetup = (app, s) => {
  app.post('/api/interviews', async req => createInterview(s, req.userId, body(req, Create)));
  app.get('/api/interviews', async req => s.store.list('interview', req.userId).map(row => interviewView(row, false)));
  app.get('/api/interviews/:id', async req => interviewView(s.store.owned('interview', numeric(req), req.userId)));
  app.delete('/api/interviews/:id', async req => { const row = s.store.owned('interview', numeric(req), req.userId); check(!row.state.busy, '面试任务正在执行', 409); s.store.remove('interview', row.id); return { ok: true }; });
  app.post('/api/interviews/:id/next-round', async req => { const row = s.store.owned('interview', numeric(req), req.userId); check(row.status === 'finished', '请先完成本轮面试', 409); return createInterview(s, req.userId, { job_id: row.job_id, source: { type: row.source_type, id: row.source_id ?? undefined, version: row.source_version ?? undefined }, total: row.questions.length || 10, mode: row.mode }, row); });
  app.post('/api/interviews/:id/answer', async req => {
    const data = body(req, z.object({ text: z.string().max(4000).default('') }));
    return s.store.transaction(() => {
      const row = s.store.owned('interview', numeric(req), req.userId); check(row.status === 'ongoing' && row.state.current, '当前没有待回答的问题', 400); check(!row.state.busy, '上一条回答正在评价中', 409);
      s.store.update('interview', row.id, { state: { ...row.state, busy: true } });
      return { task_id: s.tasks.submit(req.userId, 'interview.answer', { interview_id: row.id, text: data.text.trim(), question_hash: hash(row.state.current) }, 'interview:answer').id };
    });
  });
  app.post('/api/interviews/:id/finish', async req => {
    return s.store.transaction(() => {
      const row = s.store.owned('interview', numeric(req), req.userId); check(row.status !== 'finished', '本轮报告已生成', 409); check(row.turns.length, '至少回答一道题后再生成报告', 400); check(!row.state.busy, '面试任务正在执行', 409);
      s.store.update('interview', row.id, { state: { ...row.state, busy: true } }); return { task_id: s.tasks.submit(req.userId, 'interview.finish', { interview_id: row.id }, 'interview:report').id };
    });
  });
  app.post('/api/interviews/:id/findings/:finding/request', async req => {
    const row = s.store.owned('interview', numeric(req), req.userId), index = Number((req.params as any).finding); check(Number.isInteger(index) && index >= 0 && row.report.findings?.[index], '该问题不存在', 404);
    const target = { interview_id: row.id, finding_id: index, job_id: row.job_id }, existing = s.store.list('materialrequest', req.userId).find(r => r.target.interview_id === row.id && r.target.finding_id === index && r.status !== 'dismissed');
    return existing || s.store.insert('materialrequest', { user_id: req.userId, target, gap_type: 'interview_feedback', question: row.report.findings[index].detail, origin: { interview_id: row.id }, status: 'open' });
  });
};
