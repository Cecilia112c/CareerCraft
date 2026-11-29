import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { ROOT, UPLOAD_DIR } from '../src/config.js';
test('isolated databases cannot reuse the production file directory', async () => {
  await assert.rejects(createApp({ database: ':memory:', uploadDirectory: UPLOAD_DIR }), /禁止复用生产上传目录/);
  const a = await createApp({ database: ':memory:', background: false }), b = await createApp({ database: ':memory:', background: false });
  try { assert.notEqual(a.services.uploadDir, b.services.uploadDir); assert.notEqual(a.services.uploadDir, UPLOAD_DIR); }
  finally { await a.app.close(); await b.app.close(); }
});
test('deleting an account affects only its own app file directory', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'cc-ts-storage-')), otherRoot = path.join(directory, 'other'), isolatedRoot = path.join(directory, 'isolated');
  await mkdir(path.join(otherRoot, '1'), { recursive: true }); await writeFile(path.join(otherRoot, '1', 'original.pdf'), 'preserve');
  const { app, services: s } = await createApp({ database: ':memory:', uploadDirectory: isolatedRoot, background: false });
  try {
    const auth = (await app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'clean', password: 'clean1234' } })).json();
    await mkdir(path.join(s.uploadDir, '1'), { recursive: true }); await writeFile(path.join(s.uploadDir, '1', 'test.pdf'), 'isolated');
    const result = await app.inject({ method: 'DELETE', url: '/api/auth/me', headers: { authorization: `Bearer ${auth.token}` }, payload: { password: 'clean1234' } }); assert.equal(result.statusCode, 200, result.body);
    assert.equal(await readFile(path.join(otherRoot, '1', 'original.pdf'), 'utf8'), 'preserve');
  } finally { await app.close(); await rm(directory, { recursive: true, force: true }); }
});
