import path from 'node:path';
import { spawn } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { ROOT } from '../../backend/src/config.js';
import { validateDataset, readJson, writeJson, freshDirectory } from './dataset.js';
import { runCase, reviewDecision, continueReview } from './runner.js';
import { scoreLabels, pairedInterval } from './metrics.js';
import { check } from '../../backend/src/errors.js';
const args = process.argv.slice(2), command = args.shift() || 'validate';
const option = (key: string, fallback = '') => { const n = args.indexOf(`--${key}`); return n < 0 ? fallback : args[n + 1]; };
const dataset = path.resolve(ROOT, option('dataset', 'agents/evaluation/data_public_v3'));
const output = path.resolve(ROOT, option('output', `agents/evaluation/typescript_${Date.now()}`));
try {
  if (command === 'validate') console.log(JSON.stringify((await validateDataset(dataset)).report, null, 2));
  else if (command === 'score') console.log(JSON.stringify(scoreLabels(await readJson(path.resolve(option('labels')))), null, 2));
  else if (command === 'compare') { const rows = await readJson(path.resolve(option('rows'))); console.log(JSON.stringify(pairedInterval(rows, option('treatment', 'C'), option('baseline', 'A'), option('metric', 'quality_mean')), null, 2)); }
  else if (command === 'review') { const decision = await readJson(path.resolve(option('decision'))); console.log(JSON.stringify(await (decision.final_confirmed || decision.final_rejected ? reviewDecision : continueReview)(path.resolve(option('run')), decision), null, 2)); }
  else if (command === 'system') {
    await freshDirectory(output); const start = Date.now();
    const testFiles = (await readdir(path.join(ROOT, 'backend/test'))).filter(name => name.endsWith('.test.ts')).map(name => path.join(ROOT, 'backend/test', name));
    const child = spawn(process.execPath, ['--import', 'tsx', '--test', '--test-reporter=tap', ...testFiles], { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); let stdout = '', stderr = '';
    child.stdout.on('data', data => { stdout += data; process.stdout.write(data); }); child.stderr.on('data', data => { stderr += data; process.stderr.write(data); });
    const exit = await new Promise<number | null>((resolve, reject) => { child.on('error', reject); child.on('exit', resolve); });
    const result = { protocol_version: 4, implementation: 'typescript', type: 'deterministic_system_regression', real_model: false, exit_code: exit, tests: Number(stdout.match(/^# tests (\d+)/m)?.[1] || 0), passed: Number(stdout.match(/^# pass (\d+)/m)?.[1] || 0), failed: Number(stdout.match(/^# fail (\d+)/m)?.[1] || 0), duration_ms: Date.now() - start, status: exit === 0 ? 'passed' : 'failed' };
    await writeJson(path.join(output, 'result.json'), result); const { writeFile } = await import('node:fs/promises'); await writeFile(path.join(output, 'raw.tap'), stdout + stderr); console.log(JSON.stringify(result)); if (exit) process.exitCode = 1;
  } else if (command === 'run' || command === 'smoke') {
    const { manifest } = await validateDataset(dataset), split = option('split', 'dev'), cases = manifest.cases.filter((c: any) => c.split === split && (!option('case') || c.case_id === option('case'))), arms = option('arms', 'A,B,C,C0').split(',');
    check(cases.length, '没有匹配的案例');
    await freshDirectory(output);
    const provider = command === 'smoke' ? (await import('../../backend/test/mock.js')).mockProvider : undefined;
    await writeJson(path.join(output, 'configuration.json'), { protocol_version: 4, runtime: 'typescript', dataset, split, arms, real_model: !provider, exploratory: args.includes('--exploratory') || command === 'smoke', created_at: new Date().toISOString(), test_suites_are_not_formal_experiments: true });
    const results = [];
    for (const item of command === 'smoke' ? cases.slice(0, 1) : cases) for (const arm of arms) { const result = await runCase(dataset, output, item.case_id, arm, { provider, exploratory: args.includes('--exploratory') || command === 'smoke', rounds: Number(option('rounds', '2')) }); results.push(result); console.log(`${item.case_id}/${arm}: ${result.status}`); }
    await writeJson(path.join(output, 'results.json'), results); if (results.some(r => r.status === 'failed')) process.exitCode = 1;
  } else if (command === 'report') {
    const rows: any[] = [];
    for (const c of await readdir(output, { withFileTypes: true })) if (c.isDirectory()) for (const arm of await readdir(path.join(output, c.name), { withFileTypes: true })) if (arm.isDirectory()) { try { rows.push(await readJson(path.join(output, c.name, arm.name, 'result.json'))); } catch { /* non-run directories */ } }
    const report = { runs: rows.length, states: Object.fromEntries(['done', 'failed', 'waiting_user', 'rejected'].map(status => [status, rows.filter(r => r.status === status).length])), model_calls: rows.reduce((n, r) => n + (r.metrics?.model_calls || 0), 0), human_confirmed: rows.filter(r => r.human_confirmation).length, note: '没有独立评分标签时，质量和问题检测指标不填充。' };
    await writeJson(path.join(output, 'summary.json'), report); console.log(JSON.stringify(report, null, 2));
  } else throw new Error('命令：validate | smoke | run | system | score | compare | review | report');
} catch (e) { console.error(e instanceof Error ? e.message : String(e)); process.exitCode = 1; }
