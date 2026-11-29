import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { createApp } from '../backend/src/app.js';
import { fixture, mockProvider } from '../backend/test/mock.js';
import { ROOT } from '../backend/src/config.js';
import { check } from '../backend/src/errors.js';
import { saveProfile } from '../backend/src/services/profile.js';
import { addVersion } from '../backend/src/services/resumes.js';
import { persistJob } from '../backend/src/services/jobs.js';

const directory = await mkdtemp(path.join(tmpdir(), 'cc-ts-browser-'));
const { app, services: s } = await createApp({ database: path.join(directory, 'app.db'), memoryDatabase: ':memory:', provider: mockProvider, background: false });
let browser;
const errors: string[] = [];
try {
  const auth = (await app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'browser', password: 'browser123' } })).json();
  saveProfile(s, auth.user.id, fixture());
  persistJob(s, auth.user.id, { title: 'TypeScript Engineer', company: 'Example Inc', requirements: ['TypeScript'], keywords: ['TypeScript'], responsibilities: ['开发用户接口'], summary: '开发任务系统', source_url: '' }, 'TypeScript Engineer');
  const resume = s.store.insert('resume', { user_id: auth.user.id, title: '浏览器验证简历' }); addVersion(s, auth.user.id, resume.id, 0, fixture(), 'fixture');
  await app.listen({ host: '127.0.0.1', port: 0 }); const base = app.listeningOrigin;
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('pageerror', e => errors.push(e.message));
  page.on('response', response => { if (response.url().includes('/api/') && response.status() >= 400) errors.push(`${response.status()} ${new URL(response.url()).pathname}`); });
  await page.goto(`${base}/login`); await page.getByPlaceholder('3~32 位字母、数字或中文').fill('browser'); await page.getByPlaceholder('至少 6 位').fill('browser123'); await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.waitForURL(`${base}/`); await page.getByRole('heading', { name: '让每一份简历，都对准目标职位' }).waitFor();
  const target = path.join(ROOT, 'backend/data/ts-verification'); await mkdir(target, { recursive: true }); await page.screenshot({ path: path.join(target, 'dashboard.png'), fullPage: true });
  for (const route of ['/profile', '/jobs', '/knowledge', '/resumes', `/resumes/${resume.id}`, '/interviews', '/memory']) { await page.goto(base + route); await page.waitForLoadState('networkidle'); check(!page.url().includes('/login'), `未能访问 ${route}`); }
  check(!errors.length, errors.join('\n'));
  const report = { status: 'passed', runtime: 'typescript', browser: 'Microsoft Edge headless', login: true, routes: 8, page_errors: errors, synthetic_data_only: true };
  await writeFile(path.join(target, 'browser-report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report));
} finally { await browser?.close(); await app.close(); await rm(directory, { recursive: true, force: true }); }
