import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { mockProvider } from './mock.js';

test('bookmarklet detail save returns job IDs synchronously', async () => {
  const { app } = await createApp({ database: ':memory:', provider: mockProvider, background: false });
  try {
    await app.ready();
    const registration = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'clip-user', password: 'test1234' } });
    assert.equal(registration.statusCode, 200, registration.body);
    const headers = { authorization: `Bearer ${registration.json().token}` };
    const payload = { detail: { title: 'Agent Developer Intern', company: 'Example', area: 'Shenzhen', salary: '500/day', url: 'https://www.zhipin.com/job_detail/example.html', skills: ['Python'], description: 'Build and test agent workflows with Python and evaluate tool calls for real business tasks.', requirements: ['Python'] }, cards: [] };
    const response = await app.inject({ method: 'POST', url: '/api/clip/save', headers, payload });
    assert.equal(response.statusCode, 200, response.body);
    const saved = response.json();
    assert.equal(saved.job_ids.length, 1);
    assert.equal(typeof saved.job_ids[0], 'number');
    assert.equal(saved.task_id, undefined);
  } finally { await app.close(); }
});
