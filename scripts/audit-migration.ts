import { readFileSync, writeFileSync, readdirSync, existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { ROOT } from '../backend/src/config.js';
import { hash } from '../agents/contracts/index.js';
import { check } from '../backend/src/errors.js';
const mode = process.argv[2], snapshotPath = path.join(ROOT, 'backend/data/ts-verification/protected-snapshot.json');
const root = realpathSync(ROOT), within = (file: string) => { const resolved = realpathSync(file); check(resolved.startsWith(root + path.sep), '审计文件在项目目录以外'); return resolved; };
const digestFile = (file: string) => hash(readFileSync(file));
const json = (file: string) => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const tables = ['user', 'profile', 'document', 'job', 'resume', 'resumeversion', 'artifact', 'knowledgesource', 'knowledgechunk', 'evidenceclaim', 'materialrequest', 'interview', 'todo'];
function databaseDigest() {
  const db = new Database(path.join(ROOT, 'backend/data/careercraft.db'), { readonly: true });
  try { return Object.fromEntries(tables.map(table => [table, hash(db.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all())])); }
  finally { db.close(); }
}
function uploads() {
  const db = new Database(path.join(ROOT, 'backend/data/careercraft.db'), { readonly: true }), out: Record<string, string> = {};
  try {
    for (const row of db.prepare("SELECT path FROM document UNION SELECT path FROM knowledgesource WHERE path<>''").all() as any[]) {
      check(row.path && existsSync(row.path), '业务上传文件缺失'); within(row.path); out[path.relative(ROOT, row.path)] = digestFile(row.path);
    }
    for (const source of db.prepare("SELECT path,sha256 FROM knowledgesource WHERE path<>'' AND sha256<>''").all() as any[]) check(digestFile(source.path) === source.sha256, '业务材料与登记 SHA-256 不符');
    return out;
  } finally { db.close(); }
}
if (mode === 'prepare') {
  for (const file of ['live-report.json', 'browser-report.json', 'startup-report.json']) check(json(path.join(ROOT, 'backend/data/ts-verification', file)).status === 'passed', `${file} 未通过`);
  const system = json(path.join(ROOT, 'agents/evaluation/typescript_system_final_20261127/result.json')); check(system.status === 'passed' && system.tests >= 24, '最终系统回归未通过');
  const files: Record<string, string> = {}, caches: string[] = [], skipped: string[] = [];
  const walk = (directory: string) => {
    let entries; try { entries = readdirSync(directory, { withFileTypes: true }); } catch (e: any) { if (e.code === 'EACCES' || e.code === 'EPERM') { skipped.push(path.relative(ROOT, directory)); return; } throw e; }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) { if (entry.name === '__pycache__') caches.push(path.relative(ROOT, within(full))); else walk(full); }
      else if (entry.isFile() && entry.name.endsWith('.json')) files[path.relative(ROOT, within(full))] = digestFile(full);
    }
  };
  walk(path.join(ROOT, 'agents/evaluation'));
  const python = execFileSync('rg', ['--files', '-g', '*.py'], { cwd: ROOT, encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/).filter(Boolean).map(file => ({ path: file, sha256: digestFile(within(path.join(ROOT, file))) }));
  // Discover source caches without traversing business data, dependencies or research outputs again.
  const sourceCaches = (directory: string) => { for (const entry of readdirSync(directory, { withFileTypes: true })) if (entry.isDirectory() && !entry.isSymbolicLink() && !['node_modules', 'data', 'dist', '.git', 'evaluation'].includes(entry.name)) { const full = path.join(directory, entry.name); if (entry.name === '__pycache__' || entry.name === '.pytest_cache') caches.push(path.relative(ROOT, within(full))); else sourceCaches(full); } };
  sourceCaches(ROOT);
  const snapshot = { created_at: new Date().toISOString(), historical_json: files, skipped_inaccessible_test_directories: skipped, business_tables: databaseDigest(), uploads: uploads() };
  writeFileSync(snapshotPath, JSON.stringify(snapshot, null, 2));
  writeFileSync(path.join(ROOT, 'docs/python-removal-manifest.json'), JSON.stringify({ created_at: snapshot.created_at, reason: 'User requested a complete TypeScript backend and removal of superseded Python code', python_files: python, cache_directories: [...new Set(caches)], extra_obsolete_files: ['requirements.txt', 'pytest.ini', 'backend/package-lock.json', 'scripts/capture-legacy.cjs', 'scripts/check-data-paths.cjs'], protected_historical_json_count: Object.keys(files).length, protected_upload_count: Object.keys(snapshot.uploads).length }, null, 2));
  console.log(JSON.stringify({ python_files: python.length, protected_json: Object.keys(files).length, uploads: Object.keys(snapshot.uploads).length, status: 'ready_for_authorized_cleanup' }));
} else if (mode === 'verify') {
  const before = json(snapshotPath);
  for (const [file, digest] of Object.entries(before.historical_json)) check(digestFile(path.join(ROOT, file)) === digest, `历史 JSON 变化：${file}`);
  check(hash(databaseDigest()) === hash(before.business_tables), '业务数据发生变化'); check(hash(uploads()) === hash(before.uploads), '业务上传文件发生变化');
  let scan = ''; try { scan = execFileSync('rg', ['--files', '-g', '*.py'], { cwd: ROOT, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e: any) { if (e.status !== 1) throw e; }
  check(!scan.trim(), '还有 Python 源文件');
  console.log(JSON.stringify({ status: 'passed', historical_json_unchanged: Object.keys(before.historical_json).length, business_tables_unchanged: tables.length, uploads_unchanged: Object.keys(before.uploads).length, remaining_python: 0 }));
} else throw new Error('audit-migration.ts prepare | verify');
