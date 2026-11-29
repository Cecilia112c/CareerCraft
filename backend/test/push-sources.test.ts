import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { mockProvider } from './mock.js';

test('job preferences accept every source shown by the frontend, including nowcoder', async () => {
  const { app } = await createApp({ database: ':memory:', provider: mockProvider, background: false });
  try {
    await app.ready();
    const registered = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'source-user', password: 'test1234' } });
    const headers = { authorization: `Bearer ${registered.json().token}` };
    const sources = ['boss', 'tencent', 'bytedance', 'alibaba', 'huawei', 'nowcoder', 'shixiseng'];
    const saved = await app.inject({ method: 'PUT', url: '/api/push-setting', headers, payload: { titles: ['Agent developer'], cities: ['Shenzhen'], sources } });
    assert.equal(saved.statusCode, 200, saved.body);
    assert.deepEqual(saved.json().sources, sources);
  } finally { await app.close(); }
});
