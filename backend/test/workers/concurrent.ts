import { createApp } from '../../src/app.js';
import { addVersion } from '../../src/services/resumes.js';
import { fixture, mockProvider } from '../mock.js';
const [file, mode] = process.argv.slice(2);
const { app, services: s } = await createApp({ database: file, memoryDatabase: ':memory:', provider: mockProvider, background: false });
try {
  if (mode === 'artifact') { const a = s.artifacts.save(1, 'JobBrief', { job_id: 1 }, { nonce: process.pid }, { agent: 'jd' }); process.stdout.write(JSON.stringify({ version: a.version, id: a.id })); }
  else { try { const v = addVersion(s, 1, 1, 0, fixture(), 'race'); process.stdout.write(JSON.stringify({ version: v.version })); } catch (e: any) { process.stdout.write(JSON.stringify({ status: e.statusCode, error: e.message })); } }
} finally { await app.close(); }
