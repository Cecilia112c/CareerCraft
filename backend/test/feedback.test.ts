import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { fixture, mockProvider } from './mock.js';
import { saveProfile } from '../src/services/profile.js';
import { persistJob } from '../src/services/jobs.js';
import { generate, latestFeedback, feedbackFor } from '../src/services/resumes.js';
import { projectFeedback } from '../src/services/interviews.js';
import { ref } from '../src/workflows/artifacts.js';
import type { JobContext } from '../src/services/tasks.js';

const seed = (s: any) => { s.store.insert('user', { id: 1, username: 'fb', password_hash: 'disabled' }); saveProfile(s, 1, fixture()); return persistJob(s, 1, { title: 'Engineer', requirements: ['TypeScript'], keywords: ['TypeScript'], responsibilities: [], source_url: 'https://example.com/job' }, '岗位要求 TypeScript').job; };
const r1 = { risks: ['Demo 个人贡献边界不清'], suggestions: ['写清本人负责的模块'], overall: 2.1, project_scores: { Demo: { correctness: 3, depth: 2, ownership: 1, evidence: 1.5, consistency: 3 } } };
const r2 = { risks: ['Demo 缺少缓存设计细节'], suggestions: ['补充技术取舍'], overall: 2.8, project_scores: { Demo: { correctness: 3, depth: 1.5, ownership: 3, evidence: 2, consistency: 3 } } };

test('ledger merges rounds: improved items resolve, open items keep score trend, answers never enter', () => {
  const a = projectFeedback({ id: 1, job_id: 3, round: 1, turns: [{ answer: '我一个人完成了全部工作' }] }, r1);
  assert.deepEqual(a.open.map(i => i.dimension), ['ownership', 'evidence', 'depth']);
  const b = projectFeedback({ id: 2, job_id: 3, round: 2 }, r2, a);
  assert.deepEqual(b.resolved.map(i => i.dimension), ['ownership']);
  assert.deepEqual(b.open.find(i => i.dimension === 'depth')!.scores, [2, 1.5]);
  assert.deepEqual(b.rounds.map(r => r.overall), [2.1, 2.8]);
  assert.equal(b.risks[0], 'Demo 缺少缓存设计细节');
  assert(!JSON.stringify(b).includes('全部工作'));
});

test('ledger stays bounded after many rounds', () => {
  let fb: any = null;
  for (let n = 1; n <= 12; n++) fb = projectFeedback({ id: n, job_id: 3, round: n }, { ...r1, risks: [`风险${n}`], suggestions: [`建议${n}`] }, fb);
  assert(fb.rounds.length <= 5 && fb.risks.length <= 6 && fb.open.every((i: any) => i.scores.length <= 3));
});

test('feedbackFor compresses to the project with trend and keep list', () => {
  const b = projectFeedback({ id: 2, job_id: 3, round: 2 }, r2, projectFeedback({ id: 1, job_id: 3, round: 1 }, r1));
  const view = feedbackFor({ body: b }, 'Demo')!;
  assert.equal(view.focus[0].dimension, 'depth'); assert.equal(view.focus[0].trend, 'worse');
  assert.deepEqual(view.keep, ['ownership']);
});

test('generation consumes ledger, retrieval and records lineage; new round makes old draft stale', async () => {
  const seen: any[] = [];
  const { app, services: s } = await createApp({ database: ':memory:', background: false, provider: async (messages, opts) => {
    if (opts.spec === 'resume.rewrite_project') seen.push(JSON.parse(messages.find(m => m.role === 'user')!.content!).materials);
    return mockProvider(messages, opts);
  } });
  try {
    const job = seed(s), ctx: JobContext = { user: 1, taskId: 't', signal: new AbortController().signal, report: () => {}, commit: fn => s.store.transaction(fn) };
    const rep = s.artifacts.save(1, 'InterviewReport', { interview_id: 1 }, r1, { agent: 'interview' });
    const fb = s.artifacts.save(1, 'ResumeFeedback', { job_id: job.id }, projectFeedback({ id: 1, job_id: job.id, round: 1 }, r1), { agent: 'coordinator' }, [ref(rep)]);
    const resume = s.store.insert('resume', { user_id: 1, job_id: job.id });
    await generate(s, { resume_id: resume.id, skip_gate: true }, ctx);
    assert(seen.length && seen.every(m => m.interview_feedback && 'retrieved_knowledge' in m));
    const draft = s.store.get('artifact', s.store.get('resume', resume.id)!.artifact_id)!;
    assert(draft.inputs.some((r: any) => r.id === fb.id));
    s.artifacts.save(1, 'ResumeFeedback', { job_id: job.id }, projectFeedback({ id: 2, job_id: job.id, round: 2 }, r2, fb.body), { agent: 'coordinator' }, [ref(rep)]);
    assert.equal(s.store.get('artifact', draft.id)!.status, 'stale');
    assert.equal(latestFeedback(s, 1, job.id + 999), undefined);
  } finally { await app.close(); }
});
