import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT } from '../src/config.js';
import { validateDataset } from '../../agents/evaluation/dataset.js';
import { scoreLabels, pairedInterval } from '../../agents/evaluation/metrics.js';
import { runCase, reviewDecision } from '../../agents/evaluation/runner.js';
import { mockProvider } from './mock.js';
test('public dataset input hashes and author split remain compatible', async () => {
  const { report } = await validateDataset(path.join(ROOT, 'agents/evaluation/data_public_v3'));
  assert.equal(report.cases, 20); assert.equal(report.candidates, 10); assert(report.input_hashes_verified);
});
test('review metrics preserve missing-label nulls and candidate-cluster pairing', () => {
  assert.equal(scoreLabels({}).quality_mean, null); assert.equal(scoreLabels({}).issue_f1, null);
  const scored = scoreLabels({ claims: [{ support: 'supported' }, { support: 'unsupported' }], quality: { relevance: 4, projects: 3, evidence: 2, structure: 3 }, issue_matches: [{ label: 'TP' }, { label: 'FP' }, { label: 'FN' }] }); assert.equal(scored.quality_mean, 3); assert.equal(scored.issue_f1, 0.5);
  const rows = ['a', 'b'].flatMap(candidate_id => ['A', 'C'].map(arm => ({ candidate_id, case_id: candidate_id, arm, score: arm === 'A' ? 2 : 3 })));
  assert.deepEqual(pairedInterval(rows, 'C', 'A', 'score').ci95, [1, 1]); assert.throws(() => pairedInterval([...rows, rows[0]], 'C', 'A', 'score'), /一条记录/);
});
test('A/B/C/C0 TypeScript evaluation adapters retain independent state and explicit review provenance', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'cc-ts-evaluation-')), dataset = path.join(ROOT, 'agents/evaluation/data_public_v3');
  try {
    for (const arm of ['A', 'B', 'C', 'C0']) {
      const out = await runCase(dataset, directory, 'public_01', arm, { provider: mockProvider, exploratory: true, rounds: 1 }); assert.equal(out.status, arm === 'C' ? 'waiting_user' : 'done', out.error);
      if (arm === 'C') {
        const decided = await reviewDecision(path.join(directory, 'public_01', arm), { reviewer: 'test proxy', reviewer_type: 'ai', document_hash: out.document_hash, final_confirmed: true }); assert.equal(decided.human_confirmation, false); assert.equal(decided.ai_confirmation, true);
      }
    }
    await assert.rejects(runCase(dataset, directory, 'public_01', 'A', { provider: mockProvider, exploratory: true }), /禁止覆盖/);
    await assert.rejects(runCase(dataset, directory, 'public_02', 'A', { provider: mockProvider }), /尚未准备好/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
