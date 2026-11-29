import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { retrievedKnowledge, retrievedMaterials, polishTools } from '../src/services/resumes.js';
import { mockProvider } from './mock.js';

test('polish prefetch retrieves only confirmed claims from uploaded chunks', async () => {
  const { app, services: s } = await createApp({ database: ':memory:', provider: mockProvider, background: false });
  try {
    s.store.insert('user', { id: 1, username: 'retrieval', password_hash: 'disabled' });
    const source = s.store.insert('knowledgesource', { user_id: 1, kind: 'note', title: 'Project notes' });
    const chunk = s.store.insert('knowledgechunk', { user_id: 1, source_id: source.id, ord: 0, text: 'TypeScript service reduced latency by 30 percent' });
    const confirmed = s.store.insert('evidenceclaim', { user_id: 1, statement: 'Reduced TypeScript service latency by 30 percent', source_chunk_ids: [chunk.id], status: 'confirmed', level: 'L1' });
    s.store.insert('evidenceclaim', { user_id: 1, statement: 'Unverified TypeScript claim', source_chunk_ids: [chunk.id], status: 'proposed', level: 'L1' });
    assert.deepEqual(retrievedKnowledge(s, 1, 'Improve TypeScript project wording').map(row => row.id), [`claim:${confirmed.id}`]);
    assert.equal(retrievedMaterials(s, 1, 'TypeScript').length, 1);
    assert.match(retrievedMaterials(s, 1, 'TypeScript')[0].excerpt, /latency/);
    assert(!polishTools(s, 1, undefined).some(tool => tool.name === 'recall_preferences'));
  } finally { await app.close(); }
});

test('supplement attachment becomes usable without per-claim confirmation', async () => {
  const { app, services: s } = await createApp({ database: ':memory:', provider: mockProvider, background: false });
  try {
    await app.ready();
    const registration = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'attach-user', password: 'test1234' } });
    const { token, user } = registration.json();
    const headers = { authorization: `Bearer ${token}` };
    const source = s.store.insert('knowledgesource', { user_id: user.id, kind: 'note', title: 'Project notes', status: 'ready' });
    const chunk = s.store.insert('knowledgechunk', { user_id: user.id, source_id: source.id, text: 'Built a TypeScript service' });
    const claim = s.store.insert('evidenceclaim', { user_id: user.id, statement: 'Built a TypeScript service', source_chunk_ids: [chunk.id], status: 'proposed' });
    const request = s.store.insert('materialrequest', { user_id: user.id, target: { job_id: 1, req_id: 'req-1' }, status: 'open' });
    const response = await app.inject({ method: 'POST', url: `/api/material-requests/${request.id}/attach`, headers, payload: { source_id: source.id } });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(s.store.get('evidenceclaim', claim.id)?.status, 'confirmed');
    assert.equal(s.store.get('evidenceclaim', claim.id)?.origin, 'user_upload_auto');
    assert.equal(s.store.get('materialrequest', request.id)?.status, 'resolved');
  } finally { await app.close(); }
});
