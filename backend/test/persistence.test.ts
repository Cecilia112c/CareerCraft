import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { ROOT } from '../src/config.js';
import { Store } from '../src/db/store.js';
import { createApp } from '../src/app.js';
import { fixture, mockProvider } from './mock.js';
import { saveProfile } from '../src/services/profile.js';
import { addVersion } from '../src/services/resumes.js';
import { hash } from '../../agents/contracts/index.js';

const delay = (ms: number) => new Promise(r => setTimeout(r, ms));
test('legacy interrupted workflows become explicitly retryable and user gates remain waiting', async () => {
  const { app, services: s } = await createApp({ database: ':memory:', background: false });
  try {
    s.store.insert('user', { username: 'legacy-recovery', password_hash: 'unused' });
    s.store.insert('task', { id: 'legacy-task', user_id: 1, kind: 'jobs:import', status: 'running' });
    const run = s.workflows.start(1, 'job_import', { source_text: '原始职位文本' }), step = s.workflows.step(run, 'JD 已解析'); s.store.update('workflowstep', step.id, { status: 'running' });
    const gate = s.workflows.start(1, 'resume_generate', { resume_id: 1 }); s.workflows.wait(gate, '等待补充资料');
    s.tasks.start();
    assert.equal(s.store.get('task', 'legacy-task')!.status, 'failed'); assert.equal(s.store.get('workflowrun', run.id)!.status, 'failed'); assert.equal(s.store.get('workflowstep', step.id)!.status, 'failed'); assert.equal(s.store.get('workflowrun', gate.id)!.status, 'waiting_user');
  } finally { await app.close(); }
});
async function condition(check: () => boolean, ms = 10000) { const start = Date.now(); while (!check()) { if (Date.now() - start > ms) throw new Error('Condition timeout'); await delay(20); } }
function worker(script: string, args: string[]) {
  const process = spawn(globalThis.process.execPath, ['--import', 'tsx', path.join(ROOT, 'backend/test/workers', script), ...args], { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', error = ''; process.stdout.on('data', d => { out += d; }); process.stderr.on('data', d => { error += d; });
  const done = new Promise<string>((resolve, reject) => { process.once('error', reject); process.once('exit', code => code === 0 ? resolve(out) : reject(new Error(`Worker exit ${code}: ${error}`))); });
  // Killing a recovery worker is intentional, so consume its rejection too.
  void done.catch(() => {});
  return { process, done, output: () => out, errors: () => error };
}
test('two processes allocate unique artifact revisions and a single active head', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cc-ts-race-')), file = path.join(dir, 'db.sqlite'), store = new Store(file);
  store.insert('user', { username: 'race', password_hash: 'unused' }); store.close();
  try {
    const workers = [worker('concurrent.ts', [file, 'artifact']), worker('concurrent.ts', [file, 'artifact'])];
    const rows = await Promise.all(workers.map(async w => JSON.parse(await w.done))); assert.deepEqual(rows.map(r => r.version).sort(), [1, 2]);
    const db = new Store(file); try { assert.equal(db.one("SELECT count(*) AS n FROM artifact WHERE status='active'")!.n, 1); const head = db.one('SELECT * FROM artifact_head')!; assert.equal(head.version, 2); assert.equal(db.get('artifact', head.current_id)!.version, 2); } finally { db.close(); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('two processes using the same resume base cannot both commit', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cc-ts-cas-')), file = path.join(dir, 'db.sqlite'), instance = await createApp({ database: file, memoryDatabase: ':memory:', background: false });
  instance.services.store.insert('user', { username: 'race', password_hash: 'unused' }); saveProfile(instance.services, 1, fixture()); instance.services.store.insert('resume', { user_id: 1 }); await instance.app.close();
  try {
    const results = await Promise.all([worker('concurrent.ts', [file, 'version']).done, worker('concurrent.ts', [file, 'version']).done]); const rows = results.map(r => JSON.parse(r));
    assert.equal(rows.filter(r => r.version === 1).length, 1); assert.equal(rows.filter(r => r.status === 409).length, 1);
    const db = new Store(file); try { assert.equal(db.one('SELECT count(*) AS n FROM resumeversion')!.n, 1); } finally { db.close(); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('artifact failure rolls back the version and current pointer together', async () => {
  const { app, services: s } = await createApp({ database: ':memory:', memoryDatabase: ':memory:', background: false });
  try {
    s.store.insert('user', { username: 'rollback', password_hash: 'unused' }); saveProfile(s, 1, fixture()); const resume = s.store.insert('resume', { user_id: 1 });
    const original = s.artifacts.save; s.artifacts.save = () => { throw new Error('artifact disk failure'); };
    assert.throws(() => addVersion(s, 1, resume.id, 0, fixture(), 'failed'), /disk failure/); s.artifacts.save = original;
    assert.equal(s.store.get('resume', resume.id)!.current_version, 0); assert.equal(s.store.one('SELECT count(*) AS n FROM resumeversion')!.n, 0);
  } finally { await app.close(); }
});
test('killed task process resumes from its durable snapshot after lease expiration', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cc-ts-recover-')), file = path.join(dir, 'db.sqlite');
  const init = await createApp({ database: file, memoryDatabase: ':memory:', background: false, provider: mockProvider });
  init.services.store.insert('user', { username: 'recover', password_hash: 'unused' }); saveProfile(init.services, 1, fixture());
  // Insert the durable queue before starting either worker.
  init.services.store.insert('task', { id: 'recover-task', user_id: 1, kind: 'jobs:import' });
  init.services.store.run('INSERT INTO durable_work(task_id,user_id,operation,payload) VALUES(?,?,?,?)', 'recover-task', 1, 'jobs.import', JSON.stringify({ items: [{ text: '招聘 TypeScript 工程师，要求掌握 SQLite 和用户接口开发。', url: '' }] })); await init.app.close();
  let running: ReturnType<typeof worker> | undefined;
  const monitor = new Store(file);
  try {
    running = worker('recovery.ts', [file, 'slow']); await condition(() => running!.output().includes('READY'));
    await condition(() => !!monitor.one("SELECT id FROM workflowstep WHERE status='running'"));
    running.process.kill(); await new Promise(r => running!.process.once('close', r));
    monitor.run('UPDATE durable_work SET lease_until=0');
    running = worker('recovery.ts', [file, 'fast']); await condition(() => running!.output().includes('READY'));
    await condition(() => monitor.get('task', 'recover-task')!.status === 'done');
    assert.equal(monitor.one('SELECT count(*) AS n FROM job')!.n, 1); assert.equal(monitor.one('SELECT count(*) AS n FROM artifact')!.n, 1);
    const workflows = monitor.all('SELECT * FROM workflowrun'); assert(workflows.every(r => !!r.subject.source_text));
  } finally { if (running && running.process.exitCode === null) { running.process.kill(); await new Promise(r => running!.process.once('close', r)); } monitor.close(); await rm(dir, { recursive: true, force: true }); }
});
test('legacy business database copy preserves rows and legacy bcrypt hashes during migration', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cc-ts-legacy-')), file = path.join(dir, 'legacy.sqlite'), source = new Database(path.join(ROOT, 'backend/data/careercraft.db'), { readonly: true });
  let migrated: Store | undefined;
  try {
    const tables = ['user', 'profile', 'job', 'resume', 'resumeversion', 'artifact'];
    const before = Object.fromEntries(tables.map(t => [t, source.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all()])); await source.backup(file); source.close();
    migrated = new Store(file);
    for (const table of tables) assert.equal(hash(migrated.db.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all()), hash(before[table]), table);
    assert(migrated.one("SELECT name FROM sqlite_master WHERE name='artifact_head'"));
  } finally { migrated?.close(); if (source.open) source.close(); await rm(dir, { recursive: true, force: true }); }
});
