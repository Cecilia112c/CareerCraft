import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitContext } from '../../agents/harness/context.js';

test('context fitting drops optional retrieval and old turns before the current request', () => {
  const request = 'Keep every word of this current user request';
  const materials = { selected: [{ text: 'current resume sentence' }], retrieved_knowledge: Array.from({ length: 8 }, (_, i) => ({ id: i, text: 'old retrieved material '.repeat(30) })) };
  const working = { summary: 'Earlier preference', turns: Array.from({ length: 8 }, (_, i) => ({ id: i, content: 'older context '.repeat(20) })) };
  const result = fitContext(materials, ['concise'], working, request, 'Fixed system prompt', [], 1100);
  assert(result.bytes <= 1100);
  assert(result.dropped.retrieval > 0);
  assert.equal(JSON.parse(result.content).instruction, request);
  assert(result.content.endsWith(`"instruction":${JSON.stringify(request)}}`));
  assert.equal(materials.retrieved_knowledge.length, 8);
  assert.equal(working.turns.length, 8);
});

test('oversized current request is never silently truncated', () => {
  const request = 'X'.repeat(3000);
  const result = fitContext({ selected: [] }, [], { summary: '', turns: [] }, request, 'Fixed', [], 1000);
  assert(result.bytes > 1000);
  assert.equal(JSON.parse(result.content).instruction, request);
});

test('optional profile and recent memory yield to the complete current request', () => {
  const request = 'Please preserve this correction exactly.';
  const result = fitContext({ selected: ['current sentence'], profile: 'p'.repeat(2000) }, [],
    { summary: 's'.repeat(1200), turns: [{ content: 't'.repeat(1200) }] }, request, 'Fixed', [], 500);
  assert(result.bytes <= 500);
  const data = JSON.parse(result.content);
  assert.equal(data.instruction, request);
  assert.deepEqual(data.materials.selected, ['current sentence']);
});

test('materials are compressed and dropped before working-memory turns are touched', () => {
  const request = 'X';
  const materials = { retrieved_materials: Array.from({ length: 4 }, () => ({ source_id: 1, title: '', chunk_id: 1, excerpt: 'e'.repeat(900) })) };
  const turns = Array.from({ length: 2 }, () => ({ content: 't'.repeat(2000) }));
  const result = fitContext(materials, [], { summary: '', turns }, request, 'S', [], 4400);
  assert(result.bytes <= 4400);
  const data = JSON.parse(result.content);
  assert.equal(data.instruction, request);
  // 摘录先被就地压缩、再整体丢弃，而工作记忆两条轮次原样保留。
  assert(result.dropped.compressed > 0);
  assert.equal(result.dropped.materials, 4);
  assert.equal(result.dropped.working_turns, 0);
  assert.equal(data.materials.retrieved_materials.length, 0);
  assert.deepEqual(data.working.turns, turns);
});

test('interview history yields before working memory, newest answers last', () => {
  const request = 'Y';
  const answers = Array.from({ length: 3 }, () => ({ answer: 'a'.repeat(500) }));
  const turns = Array.from({ length: 2 }, () => ({ content: 't'.repeat(1500) }));
  const result = fitContext({ history: answers }, [], { summary: '', turns }, request, 'S', [], 3500);
  assert(result.bytes <= 3500);
  const data = JSON.parse(result.content);
  assert.equal(data.instruction, request);
  // 面试历史先被压缩再全部让位，工作记忆轮次保持完整。
  assert(result.dropped.compressed > 0);
  assert(result.dropped.history > 0);
  assert.equal(result.dropped.working_turns, 0);
  assert.equal(data.materials.history.length, 0);
  assert.deepEqual(data.working.turns, turns);
});
