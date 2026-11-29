import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { fixture, mockProvider } from './mock.js';
import { saveProfile, loadProfile } from '../src/services/profile.js';
import { persistJob, matchEvidence } from '../src/services/jobs.js';
import { generate, generationHandoff } from '../src/services/resumes.js';
import type { JobContext } from '../src/services/tasks.js';
const seed = (s: any) => { s.store.insert('user', { id: 1, username: 'handoff', password_hash: 'disabled' }); saveProfile(s, 1, fixture()); return persistJob(s, 1, { title: 'Engineer', requirements: ['TypeScript'], keywords: ['TypeScript'], responsibilities: [], source_url: 'https://example.com/job' }, '岗位要求 TypeScript').job; };
test('handoff rejects changed facts, changed JobBrief and cross-project evidence', async () => {
  const { app, services: s } = await createApp({ database: ':memory:', provider: mockProvider, background: false });
  try {
    const job = seed(s), matched = await matchEvidence(s, 1, job.id); assert.equal(generationHandoff(s, 1, job.id).matched.id, matched.id);
    const doc = loadProfile(s, 1); doc.projects[0].responsibilities[0].text += ' 用户修正。'; saveProfile(s, 1, doc);
    assert.throws(() => generationHandoff(s, 1, job.id, matched.id), /过期|变化/);
    const renewed = await matchEvidence(s, 1, job.id); assert.notEqual(renewed.id, matched.id);
    const corrupt = structuredClone(renewed.body); corrupt.matches[0].evidence[0].project_id = 'other-project'; s.store.update('artifact', renewed.id, { body: corrupt });
    assert.throws(() => generationHandoff(s, 1, job.id, renewed.id), /引用的资料已变化|摘要校验失败/);
    s.store.update('artifact', renewed.id, { body: renewed.body });
    persistJob(s, 1, { title: 'Engineer', requirements: ['TypeScript', 'SQLite'], keywords: ['TypeScript'], responsibilities: [], source_url: 'https://example.com/job' }, '更新后的岗位要求');
    assert.throws(() => generationHandoff(s, 1, job.id, renewed.id), /过期|变化|不一致/);
  } finally { await app.close(); }
});
test('profile edits while generation is in flight prevent stale version commits', async () => {
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>(r => { entered = r; }), blocked = new Promise<void>(r => { release = r; });
  const { app, services: s } = await createApp({ database: ':memory:', background: false, provider: async (messages, opts) => { if (opts.spec === 'resume.rewrite_project') { entered(); await blocked; } return mockProvider(messages, opts); } });
  try {
    const job = seed(s), resume = s.store.insert('resume', { user_id: 1, job_id: job.id });
    const ctx: JobContext = { user: 1, taskId: 'test', signal: new AbortController().signal, report: () => {}, commit: fn => s.store.transaction(fn) };
    const work = generate(s, { resume_id: resume.id, skip_gate: true }, ctx); void work.catch(() => {}); await started;
    const profile = loadProfile(s, 1); profile.basic.summary = '最新资料已修正。'; saveProfile(s, 1, profile); release();
    await assert.rejects(work, /变化|过期/); assert.equal(s.store.get('resume', resume.id)!.current_version, 0); assert.equal(s.store.one('SELECT count(*) AS n FROM resumeversion')!.n, 0);
  } finally { release(); await app.close(); }
});
test('missing-evidence gate can be explicitly resumed and creates one version', async () => {
  const { app, services: s } = await createApp({ database: ':memory:', background: false, provider: async (messages, opts) => { if (opts.spec === 'resume.match') { const material = JSON.parse(messages.find(m => m.role === 'user')!.content!).materials; return { content: JSON.stringify({ matches: material.job_brief.requirements.map((r: any) => ({ req_id: r.req_id, coverage: 'none', evidence_ids: [], reason: '需要补充' })) }) }; } return mockProvider(messages, opts); } });
  try {
    const job = seed(s), resume = s.store.insert('resume', { user_id: 1, job_id: job.id }), ctx: JobContext = { user: 1, taskId: 'test', signal: new AbortController().signal, report: () => {}, commit: fn => s.store.transaction(fn) };
    const first = await generate(s, { resume_id: resume.id }, ctx); assert(first.waiting_user); assert.equal(s.store.get('resume', resume.id)!.current_version, 0);
    assert.equal(first.missing_requirements.length, 1);
    const request = s.store.list('materialrequest', 1).find((r: any) => r.target.job_id === job.id)!;
    s.store.update('materialrequest', request.id, { status: 'resolved', resolution: { claim_id: 123 } });
    s.store.insert('evidenceclaim', { user_id: 1, statement: 'TypeScript project experience', status: 'confirmed', level: 'L1', origin: 'user_answer', confidence: 1 });
    s.artifacts.invalidateEvidence(1);
    s.workflows.resume(1, first.workflow_id);
    const second = await generate(s, { resume_id: resume.id, run_id: first.workflow_id, skip_gate: true }, ctx); assert.equal(second.version, 1);
    assert.equal(s.store.list('materialrequest', 1).filter((r: any) => r.status === 'open').length, 0);
    const replay = await generate(s, { resume_id: resume.id, run_id: first.workflow_id, skip_gate: true }, ctx); assert.equal(replay.version, 1); assert.equal(s.store.one('SELECT count(*) AS n FROM resumeversion')!.n, 1);
  } finally { await app.close(); }
});
