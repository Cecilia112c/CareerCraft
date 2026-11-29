import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { Store } from '../src/db/store.js';
import { Memory } from '../../agents/harness/memory.js';
import { ToolExecutor, type Tool } from '../../agents/harness/tools.js';
import { Runtime } from '../../agents/harness/runtime.js';
import { InterviewInputSchema } from '../../agents/interview_agent/index.js';
import { zipText, redact } from '../src/services/materials.js';
import { zipSync, strToU8 } from 'fflate';
import { fixture } from './mock.js';
import { parseRules } from '../../agents/parser_agent/index.js';

test('tool permissions, concurrent dedup, material-snapshot isolation and failed-read retry', async () => {
  const store = new Store(':memory:');
  try {
    let calls = 0;
    const tool: Tool = { name: 'read', description: '', schema: z.object({ a: z.number() }), parameters: {}, effect: 'read', execute: async args => { calls++; await new Promise(r => setTimeout(r, 5)); return { a: args.a }; } };
    const executor = new ToolExecutor(store, [tool], 1, ['read'], 'snapshot1', new AbortController().signal);
    assert.deepEqual(await Promise.all([executor.invoke('read', { a: 1 }), executor.invoke('read', { a: 1 })]), [{ a: 1 }, { a: 1 }]); assert.equal(calls, 1);
    await assert.rejects(new ToolExecutor(store, [tool], 1, [], 'snapshot1', new AbortController().signal).invoke('read', { a: 1 }), /未授权/);
    await new ToolExecutor(store, [tool], 1, ['read'], 'snapshot2', new AbortController().signal).invoke('read', { a: 1 }); assert.equal(calls, 2);
    let failure = true;
    const flaky = { ...tool, execute: () => { if (failure) { failure = false; throw new Error('transient read failure'); } return 42; } };
    const retry = new ToolExecutor(store, [flaky], 1, ['read'], 'snapshot1', new AbortController().signal);
    await assert.rejects(retry.invoke('read', { a: 1 }), /transient/); assert.equal(await retry.invoke('read', { a: 1 }), 42);
  } finally { store.close(); }
});
test('timed-out write cannot commit later, and uncertain writes are not blindly replayed', async () => {
  const store = new Store(':memory:'); let writes = 0, attempts = 0;
  try {
    const tool: Tool = { name: 'write', description: '', schema: z.object({}), parameters: {}, effect: 'write', execute: async (_args, ctx) => { attempts++; await new Promise(r => setTimeout(r, 25)); ctx.commit(() => { writes++; }); return {}; } };
    const executor = new ToolExecutor(store, [tool], 1, ['write'], 's1', new AbortController().signal);
    await assert.rejects(executor.invoke('write', {}, 5), /超时/); await new Promise(r => setTimeout(r, 35)); assert.equal(writes, 0);
    await assert.rejects(new ToolExecutor(store, [tool], 1, ['write'], 's1', new AbortController().signal).invoke('write', {}), /不确定/); assert.equal(attempts, 1);
  } finally { store.close(); }
});
test('working memory has no 7–12 turn gap, compaction preserves later turns and rejects stale summaries', () => {
  const m = new Memory(':memory:');
  try {
    for (let n = 0; n < 12; n++) m.record(1, 'resume', 'a', 'user', `turn${n}`);
    const view = m.working(1, 'resume', 'a'); assert.equal(view.turns.length, 12);
    m.record(1, 'resume', 'a', 'user', 'arrived during summary');
    m.compact(1, 'resume', 'a', Number(view.turns[7].id), '', 'v1 summary');
    assert.equal(m.working(1, 'resume', 'a').turns.length, 5);
    assert.throws(() => m.compact(1, 'resume', 'a', Number(view.turns[11].id), '', 'stale'), /版本冲突/);
    assert.equal(m.working(2, 'resume', 'a').turns.length, 0); assert.equal(m.working(1, 'interview', 'a').turns.length, 0);
  } finally { m.close(); }
});
test('JD contract rejects profile leakage; interview input rejects knowledge and scores', async () => {
  const store = new Store(':memory:'), memory = new Memory(':memory:'); let called = false;
  try {
    const runtime = new Runtime(store, memory, async () => { called = true; return { content: '{}' }; });
    await assert.rejects(runtime.invoke({ id: 'jd', agent: 'jd', instruction: '', schema: z.object({}), materials: ['job_page'] }, { profile: fixture() }, { user: 1 }), /禁止读取/); assert(!called);
    assert.throws(() => InterviewInputSchema.parse({ job: { title: '', company: '', summary: '', requirements: [], responsibilities: [], keywords: [] }, resume_text: 'x'.repeat(30), history: [], claimed_coverage: [], knowledge: 'hidden' }));
  } finally { memory.close(); store.close(); }
});
test('runtime validates model output, accounts repair tokens and rechecks context after tool results', async () => {
  const store = new Store(':memory:'), memory = new Memory(':memory:');
  try {
    let calls = 0;
    const rt = new Runtime(store, memory, async () => ({ content: ++calls === 1 ? 'not json' : '{"value":42}', model: 'mock', usage: { prompt_tokens: 5, completion_tokens: 3 } }));
    assert.deepEqual(await rt.invoke({ id: 'repair', agent: 'resume', instruction: '', schema: z.object({ value: z.number() }), materials: [] }, {}, { user: 1 }), { value: 42 });
    const run = memory.runs(1)[0]; assert.equal(run.iterations, 2); assert.equal(run.repairs, 1); assert.equal(run.usage.prompt_tokens, 10);
    let providerCalls = 0;
    const tools: Tool[] = [{ name: 'large', description: '', schema: z.object({}), parameters: {}, effect: 'read', execute: () => 'x'.repeat(4000) }];
    const rt2 = new Runtime(store, memory, async () => { providerCalls++; return { content: '', calls: [{ id: 'c1', type: 'function', function: { name: 'large', arguments: '{}' } }] }; });
    await assert.rejects(rt2.invoke({ id: 'budget', agent: 'resume', instruction: '', schema: z.object({}), materials: [], tools: ['large'], maxTokens: 1800 }, {}, { user: 1, tools }), /上下文预算超限/); assert.equal(providerCalls, 1);
    const [a, b] = await Promise.all([rt.skills(), rt.skills()]); assert.equal(a.size, 3); assert.equal(a, b);
  } finally { memory.close(); store.close(); }
});
test('ZIP safety limits and secret redaction', () => {
  const archive = zipSync({ 'README.md': strToU8('Public overview'), '.env': strToU8('SECRET_KEY=secretsecret') });
  assert.equal(zipText(archive).includes('SECRET_KEY'), false);
  assert.throws(() => zipText(zipSync({ '../outside.ts': strToU8('bad') })), /非法路径/);
  assert(redact('API_KEY=secretsecret').includes('[REDACTED]'));
});
test('rule parser retains identity, education, projects and quantitative facts', () => {
  const doc = parseRules('张三\nmail@example.com 13812345678\n教育背景\n香港大学 | 硕士 | 计算机 2025.09-2026.08\n项目经历\n项目：任务系统 2026.01-2026.06\n- 使用 TypeScript 开发用户接口\n- 完成 30 次契约测试\n专业技能\nTypeScript SQLite');
  assert.equal(doc.basic.name, '张三'); assert.equal(doc.basic.email, 'mail@example.com'); assert.equal(doc.education.length, 1); assert.equal(doc.projects.length, 1); assert(doc.projects[0].impact.some(b => b.text.includes('30'))); assert(doc.skills.includes('TypeScript'));
});
