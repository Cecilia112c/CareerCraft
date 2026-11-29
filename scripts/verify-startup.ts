import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { ROOT } from '../backend/src/config.js';
import { check } from '../backend/src/errors.js';
const directory = await mkdtemp(path.join(tmpdir(), 'cc-ts-startup-'));
const child = spawn(process.execPath, [path.join(ROOT, 'backend/dist/backend/src/server.js')], { cwd: ROOT, windowsHide: true, env: { ...process.env, CAREERCRAFT_DATA_DIR: directory, HOST: '127.0.0.1', PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
let output = '', stderr = ''; child.stdout.on('data', d => { output += d; }); child.stderr.on('data', d => { stderr += d; });
const closed = new Promise(resolve => child.once('close', resolve));
try {
  let address = '';
  for (let n = 0; n < 200; n++) { address = output.match(/Server listening at (http:\/\/127\.0\.0\.1:\d+)/)?.[1] || ''; if (address) break; check(child.exitCode === null, stderr || output); await new Promise(r => setTimeout(r, 50)); }
  check(address, `服务未启动：${stderr}`);
  const health = await (await fetch(`${address}/api/health`)).json(); check((health as any).backend === 'typescript', '实际服务不是 TS 后端');
  const response = await fetch(`${address}/api/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'startup', password: 'startup123' }) }); check(response.status === 200, '实际 HTTP 注册失败');
  check((await fetch(address)).status === 200, '生产入口未托管前端');
  const target = path.join(ROOT, 'backend/data/ts-verification'); await mkdir(target, { recursive: true });
  const report = { status: 'passed', compiled_javascript: true, real_http: true, health, register: true, static_frontend: true, isolated_storage: true };
  await writeFile(path.join(target, 'startup-report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report));
} finally { child.kill(); await closed; await rm(directory, { recursive: true, force: true }); }
