import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/app.js';
import { fixture, mockProvider } from './mock.js';
import { addVersion } from '../src/services/resumes.js';
import { ref } from '../src/workflows/artifacts.js';
import { saveProfile } from '../src/services/profile.js';

async function setup() {
  const instance = await createApp({ database: ':memory:', memoryDatabase: ':memory:', provider: mockProvider, background: false });
  await instance.app.ready();
  const response = await instance.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'tester', password: 'test1234' } });
  assert.equal(response.statusCode, 200, response.body);
  const auth = response.json(), headers = { authorization: `Bearer ${auth.token}` };
  const api = async (method: any, url: string, payload?: any, expected = 200) => {
    const r = await instance.app.inject({ method, url, payload, headers }); assert.equal(r.statusCode, expected, `${method} ${url}: ${r.body}`); return r.json();
  };
  const wait = async (taskId: string) => {
    for (let n = 0; n < 300; n++) { const task = await api('GET', `/api/tasks/${taskId}`); if (task.status === 'done') return task.result; if (task.status === 'failed') throw new Error(task.error); await new Promise(r => setTimeout(r, 10)); }
    throw new Error('Task wait timeout');
  };
  return { ...instance, auth, headers, api, wait };
}
test('legacy route surface and authentication boundary', async () => {
  const t = await setup();
  try {
    const legacy: any[] = JSON.parse(readFileSync(new URL('./legacy-routes.json', import.meta.url), 'utf8'));
    const shape = (p: string) => p.replace(/\{[^}]+\}|:[^/]+/g, ':id');
    for (const route of legacy) assert(t.routes.some(r => r.method === route.method && shape(r.path) === shape(route.path)), `missing ${route.method} ${route.path}`);
    for (const route of t.routes.filter(r => r.path.startsWith('/api') && !['/api/health', '/api/auth/login', '/api/auth/register'].includes(r.path))) {
      const r = await t.app.inject({ method: route.method as any, url: route.path.replace(/:[^/]+/g, '1') }); assert.equal(r.statusCode, 401, `${route.method} ${route.path}`);
    }
    assert.equal((await t.api('GET', '/api/health')).backend, 'typescript');
    await t.api('POST', '/api/auth/login', { username: 'tester', password: 'wrong123' }, 400);
    await t.api('POST', '/api/auth/register', { username: 'tester', password: 'test1234' }, 400);
    await t.api('POST', '/api/todos', { title: 'bad', kind: 'bad', due_at: 'tomorrow' }, 422);
  } finally { await t.app.close(); }
});
test('profile → JD → evidence → resume → polish → CAS versions → rollback → sync', async () => {
  const t = await setup();
  try {
    const profile = await t.api('PUT', '/api/profile', { data: fixture() }); assert.equal(profile.data.projects[0].id, 'p1');
    const imported = await t.wait((await t.api('POST', '/api/jobs/import', { text: 'TypeScript 工程师。熟悉 TypeScript 和 SQLite，开发用户接口及任务执行系统。' })).task_id);
    const id = imported.job_ids[0], jobs = await t.api('GET', '/api/jobs'); assert.equal(jobs.length, 1);
    const cloud = await t.api('GET', '/api/insights/library'); assert(cloud.terms.some((t: any) => t.term === 'TypeScript'));
    await t.api('PATCH', `/api/jobs/${id}`, { status: 'applied', notes: '已投递' }); await t.api('POST', `/api/jobs/${id}/target`, { value: true });
    const brief = await t.api('GET', `/api/jobs/${id}/brief`); assert.equal(brief.kind, 'JobBrief');
    const evidence = await t.api('POST', `/api/jobs/${id}/evidence`); assert.equal(evidence.body.matches.length, 1);
    const replay = await t.api('POST', `/api/jobs/${id}/evidence`); assert.equal(replay.id, evidence.id);
    const created = await t.api('POST', '/api/resumes', { job_id: id }); const result = await t.wait(created.task_id); assert.equal(result.version, 1);
    const resume = await t.api('GET', `/api/resumes/${created.resume_id}`), doc = resume.current.data; assert.equal(doc.projects[0].responsibilities[0].id, 'b1');
    const polished = await t.wait((await t.api('POST', `/api/resumes/${created.resume_id}/polish`, { version: 1, ids: ['b1'], mode: 'concise' })).task_id); assert.equal(polished.patches[0].id, 'b1');
    const v2 = await t.api('POST', `/api/resumes/${created.resume_id}/apply-patches`, { base_version: 1, patches: [{ id: 'b1', new: polished.patches[0].new }] }); assert.equal(v2.version, 2);
    await t.api('POST', `/api/resumes/${created.resume_id}/versions`, { base_version: 1, data: doc }, 409);
    const diffs = await t.api('GET', `/api/resumes/${created.resume_id}/sync-diff?version=2`); assert(diffs.some((d: any) => d.key === 'b1'));
    const proposal = await t.api('POST', `/api/resumes/${created.resume_id}/sync-proposal?version=2`);
    const synced = await t.api('POST', `/api/resumes/${created.resume_id}/sync`, { version: 2, keys: ['b1'], proposal_id: proposal.id }); assert.equal(synced.applied, 1);
    const rolled = await t.api('POST', `/api/resumes/${created.resume_id}/rollback`, { version: 1 }); assert.equal(rolled.version, 3); assert.equal(rolled.data.projects[0].responsibilities[0].text, doc.projects[0].responsibilities[0].text);
    const html = await t.app.inject({ method: 'POST', url: '/api/render', headers: t.headers, payload: { data: doc, interactive: true } }); assert.equal(html.statusCode, 200); assert(html.body.includes('Career Platform'));
    assert((await t.api('GET', '/api/memory/runs')).some((r: any) => r.spec_id === 'resume.match'));
  } finally { await t.app.close(); }
});
test('knowledge claims, confirmation, requests, interview, next round and todos', async () => {
  const t = await setup();
  try {
    await t.api('PUT', '/api/profile', { data: fixture() });
    const source = await t.api('POST', '/api/knowledge/sources/note', { title: '项目说明', text: '使用 TypeScript 开发用户接口，完成 30 次契约测试。' }); await t.wait(source.task_id);
    const claims = await t.api('GET', '/api/knowledge/claims'); assert.equal(claims.length, 1); assert.equal(claims[0].level, 'L2');
    await t.api('POST', `/api/knowledge/claims/${claims[0].id}/confirm`, { project_id: 'p1' }); assert.equal((await t.api('GET', '/api/knowledge/claims?status=confirmed'))[0].level, 'L1');
    const imported = await t.wait((await t.api('POST', '/api/jobs/import', { text: '招聘 TypeScript 开发工程师，需要熟悉 TypeScript 和 SQLite，设计用户接口。' })).task_id), job = imported.job_ids[0];
    const todo = await t.api('POST', '/api/todos', { title: '笔试', kind: 'written_test', due_at: '2026-12-01T10:00:00+08:00', job_id: job });
    assert.equal((await t.api('PATCH', `/api/todos/${todo.id}?done=true`)).done, true);
    const iv = await t.api('POST', '/api/interviews', { job_id: job, source: { type: 'profile' }, total: 4, mode: 'blind' }); await t.wait(iv.task_id);
    const interview = await t.api('GET', `/api/interviews/${iv.interview_id}`); assert.equal(interview.questions.length, 4); assert.equal(interview.gap_report.issues[0].quote, '');
    const projection = t.services.store.get('artifact', interview.brief_artifact_id)!; assert.deepEqual(projection.body.job.requirements, []); assert(!JSON.stringify(projection.body).includes('claim:'));
    const answer = await t.api('POST', `/api/interviews/${iv.interview_id}/answer`, { text: '使用事务更新版本头，唯一约束防止重复版本写入。' }); await t.wait(answer.task_id);
    const report = await t.wait((await t.api('POST', `/api/interviews/${iv.interview_id}/finish`)).task_id); assert.equal(report.report.overall, 3);
    const requests = await t.api('GET', '/api/material-requests?status=proposed'); assert(requests.length > 0);
    await t.api('POST', `/api/material-requests/${requests[0].id}/confirm`);
    const answered = await t.api('POST', `/api/material-requests/${requests[0].id}/answer`, { text: '已完成 SQLite 并发写入验证。', project_id: 'p1' }); assert.equal(answered.claim.level, 'L1');
    const next = await t.api('POST', `/api/interviews/${iv.interview_id}/next-round`); await t.wait(next.task_id); assert.equal(next.round, 2);
    await t.api('DELETE', `/api/todos/${todo.id}`);
    await t.api('DELETE', `/api/knowledge/sources/${source.source.id}`); assert.equal((await t.api('GET', '/api/knowledge/sources')).length, 0);
  } finally { await t.app.close(); }
});
test('cross-user isolation, invalid citations and account cleanup', async () => {
  const t = await setup();
  try {
    const other = (await t.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'other', password: 'test1234' } })).json();
    const hidden = t.services.store.insert('resume', { user_id: other.user.id, title: 'hidden' });
    await t.api('GET', `/api/resumes/${hidden.id}`, undefined, 404);
    const source = t.services.store.insert('artifact', { id: 'foreign', user_id: other.user.id, kind: 'JobBrief' });
    assert.throws(() => t.services.artifacts.save(t.auth.user.id, 'ResumeEvidence', { job_id: 1 }, {}, {}, [ref(source)]), /不存在/);
    const resume = t.services.store.insert('resume', { user_id: t.auth.user.id }); const doc = fixture(); doc.projects[0].responsibilities[0].evidence_ids = ['claim:9999'];
    assert.throws(() => addVersion(t.services, t.auth.user.id, resume.id, 0, doc, 'invalid'), /引用不存在/); assert.equal(t.services.store.get('resume', resume.id)!.current_version, 0);
    await t.api('POST', '/api/memory', { namespace: 'resume', value: '保持技术名称原文' });
    await t.api('DELETE', '/api/auth/me', { password: 'wrong' }, 400); await t.api('DELETE', '/api/auth/me', { password: 'test1234' });
    assert.equal(t.services.store.get('user', t.auth.user.id), undefined); assert.equal(t.services.memory.list(t.auth.user.id).length, 0); assert(t.services.store.get('resume', hidden.id));
  } finally { await t.app.close(); }
});
