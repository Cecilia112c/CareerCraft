import Database from 'better-sqlite3';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DATA_DIR, ROOT, now } from '../config.js';
import { check } from '../errors.js';

export type Row = Record<string, any>;
const jsonFields = new Set('data subject produced_by inputs sources body input_refs output_refs output_value agent_run_ids linked_project_ids meta source_chunk_ids target origin resolution query titles cities status_history gap_report questions turns state report result'.split(' '));
const boolFields = new Set(['enabled', 'is_target', 'done']);
const defaults: Record<string, Row> = {
  user: {}, profile: { data: {} }, document: { path: '', text: '' },
  job: { source_url: '', title: '', company: '', city: '', salary: '', published_text: '', published_at: null, score: 0, data: {}, is_target: false, pushed_date: null, site: '', origin: 'paste', detail_level: 'full', status: 'saved', status_history: [], notes: '', brief_artifact_id: '', raw_sha256: '' },
  todo: { job_id: null, kind: 'interview', done: false }, insightsnapshot: { kind: 'market', query: {}, data: {} },
  pushsetting: { enabled: false, titles: [], cities: [], sources: ['boss', 'tencent', 'bytedance', 'alibaba', 'huawei', 'shixiseng'], salary_min: 0, salary_max: 0, top_n: 10, push_time: '09:00', last_push_date: null },
  resume: { job_id: null, title: '', current_version: 0, artifact_id: '' }, resumeversion: { data: {}, note: '', evidence_artifact_id: '' },
  interview: { job_id: null, title: '', source_label: '', resume_text: '', gap_report: {}, questions: [], turns: [], state: {}, report: {}, status: 'preparing', source_type: '', source_id: null, source_version: null, round: 1, previous_interview_id: null, mode: 'blind', brief_artifact_id: '' },
  task: { status: 'pending', progress: 0, stage: '', result: null, error: '' },
  artifact: { schema_version: '1', version: 1, subject: {}, produced_by: {}, inputs: [], sources: [], status: 'active', content_hash: '', body: {} },
  workflowrun: { subject: {}, status: 'running', finished_at: null },
  workflowstep: { ordinal: 0, node_type: 'agent', status: 'pending', input_summary: '', output_summary: '', input_refs: [], output_refs: [], agent_run_ids: [], error: '', started_at: null, finished_at: null },
  knowledgesource: { filename: '', path: '', size: 0, sha256: '', status: 'ready', error: '', linked_project_ids: [], meta: {} },
  knowledgechunk: { ord: 0, text: '', meta: {} },
  evidenceclaim: { statement: '', claim_type: 'other', project_id: '', source_chunk_ids: [], source_quote: '', status: 'proposed', level: 'L2', origin: 'extracted', confidence: 0, confirmed_at: null },
  materialrequest: { target: {}, gap_type: 'other', question: '', priority: 'medium', origin: {}, status: 'proposed', resolution: {} },
  resumepatchfeedback: { patch_id: '' },
};
function value(key: string, v: any) { return v === undefined ? null : jsonFields.has(key) && v !== null ? JSON.stringify(v) : typeof v === 'boolean' ? Number(v) : v; }
export function decode(raw: any): Row | undefined {
  if (!raw) return undefined;
  const row = { ...raw };
  for (const [k, v] of Object.entries(row)) {
    if (jsonFields.has(k) && typeof v === 'string') { try { row[k] = JSON.parse(v); } catch { /* preserve invalid legacy data for diagnosis */ } }
    if (boolFields.has(k)) row[k] = !!v;
    if ((k.endsWith('_at') || k === 'due_at') && typeof v === 'string' && /^\d{4}-\d\d-\d\d[ T]/.test(v)) {
      const date = new Date(v.replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1') + (/Z$|[+-]\d\d:\d\d$/.test(v) ? '' : 'Z'));
      if (!Number.isNaN(date.valueOf())) row[k] = date.toISOString();
    }
  }
  return row;
}
export class Store {
  readonly db: Database.Database;
  private columns = new Map<string, Set<string>>();
  private depth = 0;
  constructor(public filename = path.join(DATA_DIR, 'careercraft.db')) {
    if (filename !== ':memory:') mkdirSync(path.dirname(filename), { recursive: true });
    const existed = filename !== ':memory:' && existsSync(filename);
    this.db = new Database(filename);
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
    // Back up once before the first TypeScript schema upgrade. VACUUM captures WAL too.
    if (existed && !this.db.prepare("SELECT name FROM sqlite_master WHERE name='ts_schema_migration'").get()) {
      const backup = filename + '.pre-ts-' + Date.now() + '.bak';
      this.db.prepare('VACUUM INTO ?').run(backup);
    }
    const legacy = readFileSync(path.join(ROOT, 'backend/src/db/legacy-schema.sql'), 'utf8');
    this.db.exec('BEGIN IMMEDIATE');
    try {
    this.db.exec(legacy);
    if (!(this.db.prepare('PRAGMA table_info(workflowstep)').all() as any[]).some(c => c.name === 'output_value')) this.db.exec('ALTER TABLE workflowstep ADD COLUMN output_value TEXT');
    this.db.exec(`CREATE TABLE IF NOT EXISTS ts_schema_migration(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS artifact_head(user_id INTEGER NOT NULL,kind TEXT NOT NULL,scope TEXT NOT NULL,version INTEGER NOT NULL,current_id TEXT NOT NULL,PRIMARY KEY(user_id,kind,scope));
      CREATE TABLE IF NOT EXISTS artifact_revision(user_id INTEGER NOT NULL,kind TEXT NOT NULL,scope TEXT NOT NULL,version INTEGER NOT NULL,artifact_id TEXT NOT NULL UNIQUE,PRIMARY KEY(user_id,kind,scope,version));
      CREATE TABLE IF NOT EXISTS durable_work(task_id TEXT PRIMARY KEY,user_id INTEGER NOT NULL,operation TEXT NOT NULL,payload TEXT NOT NULL,lease_owner TEXT,lease_until INTEGER,attempts INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS agent_trace(run_id TEXT PRIMARY KEY,user_id INTEGER NOT NULL,agent TEXT NOT NULL,spec_id TEXT NOT NULL,status TEXT NOT NULL,started_at TEXT NOT NULL,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_session(user_id INTEGER NOT NULL,agent TEXT NOT NULL,session TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 0,summary TEXT NOT NULL DEFAULT '',turns TEXT NOT NULL DEFAULT '[]',PRIMARY KEY(user_id,agent,session));
      CREATE TABLE IF NOT EXISTS tool_receipt(user_id INTEGER NOT NULL,key TEXT NOT NULL,status TEXT NOT NULL,result TEXT,PRIMARY KEY(user_id,key));
      INSERT OR IGNORE INTO ts_schema_migration VALUES(1,datetime('now'));`);
    this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); this.db.close(); throw error; }
  }
  table(table: string) {
    check(/^[a-z_]+$/.test(table), 'Invalid table');
    if (!this.columns.has(table)) this.columns.set(table, new Set(this.db.prepare(`PRAGMA table_info("${table}")`).all().map((r: any) => r.name)));
    check(this.columns.get(table)!.size, 'Unknown table');
    return this.columns.get(table)!;
  }
  all(sql: string, ...params: any[]): Row[] { return this.db.prepare(sql).all(...params).map(r => decode(r)!); }
  one(sql: string, ...params: any[]): Row | undefined { return decode(this.db.prepare(sql).get(...params)); }
  run(sql: string, ...params: any[]) { return this.db.prepare(sql).run(...params); }
  get(table: string, id: string | number) { this.table(table); return this.one(`SELECT * FROM "${table}" WHERE id=?`, id); }
  owned(table: string, id: string | number, user: number) {
    this.table(table); const row = this.one(`SELECT * FROM "${table}" WHERE id=? AND user_id=?`, id, user);
    check(row, '记录不存在', 404); return row;
  }
  list(table: string, user: number) { this.table(table); return this.all(`SELECT * FROM "${table}" WHERE user_id=? ORDER BY rowid DESC`, user); }
  insert(table: string, data: Row): Row {
    const cols = this.table(table), row = { ...structuredClone(defaults[table] || {}), ...data };
    for (const key of ['created_at', 'updated_at']) if (cols.has(key) && row[key] === undefined) row[key] = now();
    if (cols.has('started_at') && table === 'workflowrun') row.started_at ??= now();
    const keys = Object.keys(row).filter(k => cols.has(k));
    const result = this.run(`INSERT INTO "${table}" (${keys.map(k => `"${k}"`).join(',')}) VALUES (${keys.map(() => '?').join(',')})`, ...keys.map(k => value(k, row[k])));
    if (cols.has('id')) return this.get(table, row.id ?? Number(result.lastInsertRowid))!;
    return row;
  }
  update(table: string, id: string | number, patch: Row): Row {
    const cols = this.table(table), keys = Object.keys(patch).filter(k => cols.has(k) && k !== 'id');
    if (keys.length) this.run(`UPDATE "${table}" SET ${keys.map(k => `"${k}"=?`).join(',')} WHERE id=?`, ...keys.map(k => value(k, patch[k])), id);
    return this.get(table, id)!;
  }
  remove(table: string, id: string | number) { this.table(table); this.run(`DELETE FROM "${table}" WHERE id=?`, id); }
  transaction<T>(fn: () => T): T {
    const nested = this.depth++ > 0, name = `nested_${this.depth}`;
    this.db.exec(nested ? `SAVEPOINT ${name}` : 'BEGIN IMMEDIATE');
    try { const out = fn(); check(!(out instanceof Promise), 'A transaction cannot contain async work', 500); this.db.exec(nested ? `RELEASE ${name}` : 'COMMIT'); return out; }
    catch (error) { this.db.exec(nested ? `ROLLBACK TO ${name}` : 'ROLLBACK'); if (nested) this.db.exec(`RELEASE ${name}`); throw error; }
    finally { this.depth--; }
  }
  close() { this.db.close(); }
}
