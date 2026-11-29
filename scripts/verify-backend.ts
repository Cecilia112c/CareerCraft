import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createApp } from '../backend/src/app.js';
import { fixture, mockProvider } from '../backend/test/mock.js';
import { exportPdf } from '../backend/src/services/resumes.js';
import { pdfText } from '../backend/src/services/materials.js';
import { ROOT } from '../backend/src/config.js';
import { check } from '../backend/src/errors.js';

const live = process.argv.includes('--live'), dir = await mkdtemp(path.join(tmpdir(), 'cc-ts-verify-'));
const { app, services: s } = await createApp({ database: path.join(dir, 'app.db'), memoryDatabase: path.join(dir, 'memory.db'), provider: live ? undefined : mockProvider, background: false, logger: false });
const report: any = { runtime: 'typescript', mode: live ? 'real_model_smoke' : 'mock_model_pdf_smoke', started_at: new Date().toISOString(), checks: [] };
try {
  const login = (await app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'verify', password: 'verify123' } })).json();
  const headers = { authorization: `Bearer ${login.token}` };
  const api = async (method: any, url: string, payload?: any) => { const r = await app.inject({ method, url, payload, headers }); check(r.statusCode === 200, `${method} ${url}: ${r.body}`); return r.json(); };
  const wait = async (taskId: string) => {
    for (let n = 0; n < 1200; n++) { const task = await api('GET', `/api/tasks/${taskId}`); if (task.status === 'done') return task.result; check(task.status !== 'failed', task.error || '任务失败'); await new Promise(r => setTimeout(r, 200)); }
    throw new Error('Task deadline exceeded');
  };
  await api('PUT', '/api/profile', { data: fixture() });
  const imported = await wait((await api('POST', '/api/jobs/import', { text: '职位名称：TypeScript 开发工程师\n公司：Example Inc\n地点：深圳\n职责：使用 TypeScript 与 SQLite 开发用户接口和任务执行流程。\n要求：熟悉 TypeScript，能够说明事务处理与契约测试。' })).task_id);
  report.checks.push('JD import');
  const jobId = imported.job_ids[0];
  const created = await api('POST', '/api/resumes', { job_id: jobId }); let generated = await wait(created.task_id);
  if (generated.waiting_user) generated = await wait((await api('POST', `/api/workflows/${generated.workflow_id}/resume`)).task_id);
  check(generated.version === 1, '生成版本不正确'); report.checks.push('evidence handoff and resume generation');
  const v = await api('GET', `/api/resumes/${created.resume_id}/versions/1`), pdf = await exportPdf(v.data), extracted = await pdfText(pdf);
  check(pdf.subarray(0, 4).toString() === '%PDF' && extracted.includes('TypeScript'), 'PDF 内容未通过检查'); report.checks.push('PDF export and text extraction');
  const boundary = 'cc-verify-boundary', upload = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="resume.pdf"\r\nContent-Type: application/pdf\r\n\r\n`), pdf, Buffer.from(`\r\n--${boundary}--\r\n`)]);
  const uploaded = await app.inject({ method: 'POST', url: '/api/documents', headers: { ...headers, 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: upload }); check(uploaded.statusCode === 200, uploaded.body);
  const parsed = await wait((await api('POST', `/api/documents/${uploaded.json().id}/parse`, { mode: 'rule' })).task_id); check(parsed.profile, 'PDF 规则解析失败'); report.checks.push('PDF upload and parser');
  const iv = await api('POST', '/api/interviews', { job_id: jobId, source: { type: 'resume', id: created.resume_id, version: 1 }, total: 4, mode: 'contrast' }); await wait(iv.task_id); report.checks.push('interview diagnosis and question planning');
  const answer = await api('POST', `/api/interviews/${iv.interview_id}/answer`, { text: '通过 SQLite 事务和当前版本号条件更新实现乐观并发控制，同一基础版本的第二次写入返回冲突，契约测试验证此行为。' }); await wait(answer.task_id);
  await wait((await api('POST', `/api/interviews/${iv.interview_id}/finish`)).task_id); report.checks.push('answer evaluation and interview report');
  report.runs = s.memory.runs(login.user.id, 100).map(({ spec_id, model, status, usage, duration_ms, context_tokens }) => ({ spec_id, model, status, usage, duration_ms, context_tokens }));
  report.status = 'passed';
  const target = path.join(ROOT, 'backend/data/ts-verification'); await mkdir(target, { recursive: true }); await writeFile(path.join(target, `${live ? 'live' : 'mock'}-resume.pdf`), pdf); await writeFile(path.join(target, `${live ? 'live' : 'mock'}-report.json`), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} catch (e) { report.status = 'failed'; report.error = e instanceof Error ? e.message : String(e); console.error(JSON.stringify(report)); process.exitCode = 1; }
finally { await app.close(); await rm(dir, { recursive: true, force: true }); }
