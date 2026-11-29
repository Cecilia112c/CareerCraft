import Database from 'better-sqlite3';
import { now } from '../../backend/src/config.js';
import { check } from '../../backend/src/errors.js';
import { hash } from '../contracts/index.js';

export class Memory {
  readonly db: Database.Database;
  constructor(filename: string) {
    this.db = new Database(filename);
    this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS memory_items(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id TEXT NOT NULL,namespace TEXT NOT NULL,key TEXT NOT NULL,value TEXT NOT NULL,status TEXT NOT NULL,source TEXT NOT NULL DEFAULT '',evidence TEXT NOT NULL DEFAULT '',confidence REAL NOT NULL DEFAULT 1,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS working_turns(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id TEXT NOT NULL,agent TEXT NOT NULL,session TEXT NOT NULL,role TEXT NOT NULL,content TEXT NOT NULL,created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS working_summaries(user_id TEXT NOT NULL,agent TEXT NOT NULL,session TEXT NOT NULL,summary TEXT NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(user_id,agent,session));
      CREATE TABLE IF NOT EXISTS episodes(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id TEXT NOT NULL,agent TEXT NOT NULL,spec_id TEXT NOT NULL,session TEXT NOT NULL,summary TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_runs(run_id TEXT PRIMARY KEY,user_id TEXT NOT NULL,agent TEXT NOT NULL,spec_id TEXT NOT NULL,status TEXT NOT NULL,started_at TEXT NOT NULL,data TEXT NOT NULL);`);
  }
  list(user: number, statuses = ['active', 'proposed']): any[] {
    return this.db.prepare(`SELECT * FROM memory_items WHERE user_id=? AND status IN (${statuses.map(() => '?')}) ORDER BY id DESC LIMIT 200`).all(String(user), ...statuses);
  }
  preferences(user: number, namespaces: string[]) { return this.list(user, ['active']).filter(i => namespaces.includes(i.namespace)); }
  get(user: number, id: number): any { const row = this.db.prepare('SELECT * FROM memory_items WHERE id=? AND user_id=?').get(id, String(user)); check(row, '记忆不存在', 404); return row; }
  add(user: number, namespace: string, value: string, explicit = true) {
    const stamp = now(), key = hash(value.trim());
    const existing: any = this.db.prepare("SELECT * FROM memory_items WHERE user_id=? AND namespace=? AND key=? AND status IN ('active','proposed')").get(String(user), namespace, key);
    if (existing) return existing;
    const r = this.db.prepare('INSERT INTO memory_items(user_id,namespace,key,value,status,source,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run(String(user), namespace, key, value, explicit ? 'active' : 'proposed', explicit ? 'user_manual' : 'agent_proposal', stamp, stamp);
    return this.get(user, Number(r.lastInsertRowid));
  }
  edit(user: number, id: number, patch: { value?: string; status?: string }) {
    const row = this.get(user, id);
    this.db.prepare('UPDATE memory_items SET value=?,key=?,status=?,updated_at=? WHERE id=? AND user_id=?').run(patch.value ?? row.value, hash(patch.value ?? row.value), patch.status ?? row.status, now(), id, String(user));
    return this.get(user, id);
  }
  working(user: number, agent: string, session: string) {
    const summary: any = this.db.prepare('SELECT summary FROM working_summaries WHERE user_id=? AND agent=? AND session=?').get(String(user), agent, session);
    // All turns since the last compaction are returned; no silent keep_recent gap.
    const turns = this.db.prepare('SELECT * FROM working_turns WHERE user_id=? AND agent=? AND session=? ORDER BY id').all(String(user), agent, session) as { id: number; role: string; content: string; created_at: string }[];
    return { summary: summary?.summary || '', turns };
  }
  record(user: number, agent: string, session: string, role: string, content: string) {
    this.db.prepare('INSERT INTO working_turns(user_id,agent,session,role,content,created_at) VALUES(?,?,?,?,?,?)').run(String(user), agent, session, role, content, now());
  }
  compact(user: number, agent: string, session: string, throughId: number, expectedSummary: string, newSummary: string) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const view = this.working(user, agent, session);
      check(view.summary === expectedSummary, '记忆压缩版本冲突', 409);
      this.db.prepare('INSERT INTO working_summaries VALUES(?,?,?,?,?) ON CONFLICT(user_id,agent,session) DO UPDATE SET summary=excluded.summary,updated_at=excluded.updated_at').run(String(user), agent, session, newSummary, now());
      this.db.prepare('DELETE FROM working_turns WHERE user_id=? AND agent=? AND session=? AND id<=?').run(String(user), agent, session, throughId);
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  clear(user: number, agent: string, session: string) {
    for (const table of ['working_turns', 'working_summaries']) this.db.prepare(`DELETE FROM ${table} WHERE user_id=? AND agent=? AND session=?`).run(String(user), agent, session);
  }
  saveRun(run: any) {
    this.db.prepare('INSERT OR REPLACE INTO agent_runs VALUES(?,?,?,?,?,?,?)').run(run.run_id, String(run.user_id), run.agent, run.spec_id, run.status, run.started_at, JSON.stringify(run));
  }
  runs(user: number, limit = 30) { return this.db.prepare('SELECT data FROM agent_runs WHERE user_id=? ORDER BY started_at DESC LIMIT ?').all(String(user), Math.min(100, Math.max(1, limit))).map((r: any) => JSON.parse(r.data)); }
  episode(user: number, agent: string, spec: string, session: string, summary: string) { this.db.prepare('INSERT INTO episodes(user_id,agent,spec_id,session,summary,status,created_at) VALUES(?,?,?,?,?,?,?)').run(String(user), agent, spec, session, summary, 'done', now()); }
  forgetUser(user: number) { for (const table of ['memory_items', 'working_turns', 'working_summaries', 'episodes', 'agent_runs']) this.db.prepare(`DELETE FROM ${table} WHERE user_id=?`).run(String(user)); }
  close() { this.db.close(); }
}
