import { z } from 'zod';
import { body, numeric, params, query, type RouteSetup } from './types.js';
import { check } from '../errors.js';
import { now } from '../config.js';
import { insight } from '../../../agents/jd_agent/index.js';
import { loadProfile } from '../services/profile.js';
import { pushSetting, jobStatuses } from '../services/jobs.js';
const labels: Record<string, string> = { global: '通用', resume: '简历写作', jd: '求职', interview: '面试', parser: '简历解析' };
const memoryView = (row: any) => ({ ...row, namespace_label: labels[row.namespace] || row.namespace });
export const systemRoutes: RouteSetup = (app, s) => {
  app.get('/api/health', async () => ({ ok: true, backend: 'typescript', version: '2.0.0' }));
  app.get('/api/tasks/:id', async req => s.store.owned('task', params(req).id, req.userId));
  app.get('/api/today', async req => {
    const jobs = s.store.list('job', req.userId), funnel: Record<string, number> = Object.fromEntries(jobStatuses.map(status => [status, 0])), reminders: any[] = [];
    for (const job of jobs) {
      funnel[job.status] = (funnel[job.status] || 0) + 1;
      const age = Date.now() - new Date(job.updated_at || job.created_at).valueOf();
      if (job.status === 'saved' && age > 3 * 86400000) reminders.push({ job_id: job.id, title: job.title, reason: '收藏超过 3 天，尚未投递' });
      if (job.status === 'applied' && age > 14 * 86400000) reminders.push({ job_id: job.id, title: job.title, reason: '投递超过 14 天，尚无进展' });
    }
    return { reminders, funnel, insight: insight(jobs, loadProfile(s, req.userId)) };
  });
  app.get('/api/todos', async req => s.store.list('todo', req.userId).sort((a, b) => Number(a.done) - Number(b.done) || a.due_at.localeCompare(b.due_at)));
  app.post('/api/todos', async req => {
    const data = body(req, z.object({ title: z.string().trim().min(1).max(120), kind: z.enum(['interview', 'written_test', 'other']), due_at: z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?$/).transform(v => /Z$|[+-]\d\d:\d\d$/.test(v) ? v : `${v}+08:00`).pipe(z.string().datetime({ offset: true })).transform(v => new Date(v).toISOString()), job_id: z.number().int().positive().nullable().optional() }));
    if (data.job_id) s.store.owned('job', data.job_id, req.userId); return s.store.insert('todo', { ...data, user_id: req.userId });
  });
  app.patch('/api/todos/:id', async req => { const row = s.store.owned('todo', numeric(req), req.userId), done = z.enum(['true', 'false']).parse(query(req).done); return s.store.update('todo', row.id, { done: done === 'true' }); });
  app.delete('/api/todos/:id', async req => { const row = s.store.owned('todo', numeric(req), req.userId); s.store.remove('todo', row.id); return { ok: true }; });
  app.get('/api/insights/library', async req => { const status = query(req).status || ''; if (status) check(jobStatuses.includes(status), '无效的投递状态', 400); return insight(s.store.list('job', req.userId).filter(j => !status || j.status === status), loadProfile(s, req.userId)); });
  app.get('/api/insights/market', async req => { const row = s.store.list('insightsnapshot', req.userId).find(r => r.kind === 'market'); return row ? { ...row.data, created_at: row.created_at, query: row.query } : null; });
  app.post('/api/insights/market', async req => { const data = body(req, z.object({ titles: z.array(z.string().max(100)).max(3).default([]), cities: z.array(z.string().max(40)).max(5).default([]) })); check(data.titles.length || pushSetting(s, req.userId).titles.length, '请先填写目标职位', 400); return { task_id: s.tasks.submit(req.userId, 'insights.market', data, 'insights:market').id }; });
  app.get('/api/memory', async req => ({ items: s.memory.list(req.userId).map(memoryView), namespaces: ['global', 'resume', 'jd'].map(value => ({ value, label: labels[value] })) }));
  app.post('/api/memory', async req => { const data = body(req, z.object({ namespace: z.enum(['global', 'resume', 'jd']).default('resume'), value: z.string().trim().min(2).max(200) })); return memoryView(s.memory.add(req.userId, data.namespace, data.value)); });
  app.post('/api/memory/:id/confirm', async req => memoryView(s.memory.edit(req.userId, numeric(req), { status: 'active' })));
  app.patch('/api/memory/:id', async req => memoryView(s.memory.edit(req.userId, numeric(req), body(req, z.object({ value: z.string().trim().min(2).max(200) })))));
  app.delete('/api/memory/:id', async req => { s.memory.edit(req.userId, numeric(req), { status: 'forgotten' }); return { ok: true }; });
  app.get('/api/memory/working', async req => { const q = z.object({ agent: z.string().min(1), session: z.string().min(1) }).parse(query(req)); return s.memory.working(req.userId, q.agent, q.session); });
  app.delete('/api/memory/working', async req => { const q = z.object({ agent: z.string().min(1), session: z.string().min(1) }).parse(query(req)); s.memory.clear(req.userId, q.agent, q.session); return { ok: true }; });
  app.get('/api/memory/runs', async req => {
    const workflows = s.store.list('workflowrun', req.userId), steps = workflows.flatMap(w => s.store.all('SELECT * FROM workflowstep WHERE run_id=?', w.id).map(step => ({ ...step, workflow_id: w.id, workflow_kind: w.kind })));
    return s.memory.runs(req.userId, Number(query(req).limit || 30)).map(run => { const step = steps.find((step: any) => step.id === run.workflow_step_id); return { ...run, status: run.status === 'done' ? 'ok' : run.status, workflow_id: step?.workflow_id || '', workflow_kind: step?.workflow_kind || '', context_tokens: run.context_tokens ?? run.manifest?.total_tokens }; });
  });
  app.get('/api/jobs/:id/brief', async req => { const job = s.store.owned('job', numeric(req), req.userId); check(job.brief_artifact_id, '岗位交接产物不存在', 404); return s.store.owned('artifact', job.brief_artifact_id, req.userId); });
  app.get('/api/artifacts/:id', async req => { const row = s.store.owned('artifact', params(req).id, req.userId); return { artifact: row, downstream: s.store.list('artifact', req.userId).filter(a => a.inputs.some((input: any) => input.id === row.id)).map(a => ({ id: a.id, kind: a.kind, version: a.version, status: a.status })) }; });
  app.get('/api/workflows', async req => { const subject = query(req).subject || ''; return s.store.list('workflowrun', req.userId).filter(r => !subject || Object.entries(r.subject).some(([k, v]) => `${k}:${v}` === subject)).slice(0, 100); });
  app.get('/api/workflows/:id', async req => { const run = s.store.owned('workflowrun', params(req).id, req.userId); return { run, steps: s.store.all('SELECT * FROM workflowstep WHERE run_id=? ORDER BY ordinal', run.id) }; });
  app.get('/api/workflows/:id/steps/:step', async req => {
    const run = s.store.owned('workflowrun', params(req).id, req.userId), step = s.store.get('workflowstep', params(req).step); check(step && step.run_id === run.id, '工作流步骤不存在', 404);
    return { step, agent_runs: s.memory.runs(req.userId, 100).filter(r => r.workflow_step_id === step.id) };
  });
  app.post('/api/workflows/:id/resume', async req => {
    const run = s.store.owned('workflowrun', params(req).id, req.userId); check(run.kind === 'resume_generate' && run.status === 'waiting_user', '此工作流无法从等待节点继续', 409);
    s.store.owned('resume', run.subject.resume_id, req.userId);
    return s.store.transaction(() => { s.workflows.resume(req.userId, run.id); return { resume_id: run.subject.resume_id, task_id: s.tasks.submit(req.userId, 'resume.generate', { resume_id: run.subject.resume_id, run_id: run.id, skip_gate: true }, 'resume:generate').id }; });
  });
  app.post('/api/workflows/:id/steps/:step/retry', async req => {
    const run = s.store.owned('workflowrun', params(req).id, req.userId), step = s.store.get('workflowstep', params(req).step); check(step && step.run_id === run.id, '工作流步骤不存在', 404);
    const steps = s.store.all('SELECT * FROM workflowstep WHERE run_id=? ORDER BY ordinal', run.id), first = steps.find(r => !['done', 'skipped'].includes(r.status));
    check(run.status === 'failed' && first?.id === step.id && ['failed', 'pending'].includes(step.status), '请从首个失败的步骤重试', 409);
    const subject = run.subject; let operation = '', payload: any = { run_id: run.id };
    if (run.kind === 'resume_generate') { operation = 'resume.generate'; payload = { ...payload, resume_id: subject.resume_id, skip_gate: step.name === '定向简历已生成' }; s.store.owned('resume', subject.resume_id, req.userId); }
    else if (run.kind === 'job_import') { check(subject.source_text, '旧工作流没有保留原文，请重新导入该职位', 409); operation = 'jobs.import'; payload = { items: [{ text: subject.source_text, url: subject.source_url || '' }], run_ids: [run.id] }; }
    else if (run.kind === 'knowledge_ingest') { operation = 'knowledge.extract'; payload.source_id = subject.source_id; s.store.owned('knowledgesource', subject.source_id, req.userId); }
    else if (run.kind === 'interview') { operation = step.name === '面试报告已生成' ? 'interview.finish' : 'interview.prepare'; payload = { ...payload, interview_id: subject.interview_id, total: subject.question_total || 10 }; s.store.owned('interview', subject.interview_id, req.userId); }
    else check(false, '此工作流暂不支持重试', 409);
    return s.store.transaction(() => { s.workflows.resume(req.userId, run.id); s.store.update('workflowstep', step.id, { status: 'pending', error: '' }); return { task_id: s.tasks.submit(req.userId, operation, payload).id }; });
  });
};

