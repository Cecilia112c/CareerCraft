import { id } from '../../../agents/contracts/index.js';
import { now } from '../config.js';
import { Store, type Row } from '../db/store.js';
import { check, errorText } from '../errors.js';
export type JobContext = { signal: AbortSignal; report(progress: number, stage: string): void; taskId: string; user: number; commit<T>(fn: () => T): T };
export type Operation = (payload: Row, ctx: JobContext) => Promise<Row>;
export class Tasks {
  private operations = new Map<string, Operation>();
  private active = new Map<string, AbortController>();
  private owner = id();
  private closed = false;
  private timer?: ReturnType<typeof setInterval>;
  constructor(readonly store: Store, readonly concurrency = Number(process.env.TASK_CONCURRENCY || 2)) {}
  register(name: string, operation: Operation) { this.operations.set(name, operation); }
  submit(user: number, operation: string, payload: Row, kind = operation) {
    check(this.operations.has(operation), '未知任务类型', 500);
    const task = this.store.transaction(() => {
      const row = this.store.insert('task', { id: id(), user_id: user, kind });
      this.store.run('INSERT INTO durable_work(task_id,user_id,operation,payload) VALUES(?,?,?,?)', row.id, user, operation, JSON.stringify(payload));
      return row;
    });
    queueMicrotask(() => this.pump()); return task;
  }
  start() {
    // Legacy Python tasks have no replay payload. Retain them, surface a retryable failure.
    this.store.run("UPDATE task SET status='failed',error='原任务没有持久化执行快照，请从工作流重试',updated_at=? WHERE status IN ('pending','running') AND id NOT IN (SELECT task_id FROM durable_work)", now());
    const replayable = new Set<string>();
    for (const work of this.store.all("SELECT w.payload FROM durable_work w JOIN task t ON t.id=w.task_id WHERE t.status IN ('pending','running')")) {
      const payload = JSON.parse(work.payload); if (payload.run_id) replayable.add(payload.run_id); for (const run of payload.run_ids || []) replayable.add(run);
    }
    this.store.transaction(() => {
      for (const run of this.store.all("SELECT * FROM workflowrun WHERE status='running'")) {
        if (replayable.has(run.id)) continue;
        const steps = this.store.all('SELECT * FROM workflowstep WHERE run_id=? ORDER BY ordinal', run.id), unfinished = steps.find(step => !['done', 'skipped'].includes(step.status));
        const error = '工作流执行中断且没有可自动重放的任务快照，请检查输入后重试';
        if (unfinished) this.store.update('workflowstep', unfinished.id, { status: 'failed', error, finished_at: now() });
        else this.store.insert('workflowstep', { id: id(), run_id: run.id, ordinal: steps.length + 1, name: '中断恢复检查', node_type: 'code', status: 'failed', error, finished_at: now() });
        this.store.update('workflowrun', run.id, { status: 'failed', finished_at: now() });
      }
    });
    this.timer = setInterval(() => this.pump(), 1000); this.timer.unref(); this.pump();
  }
  private pump() {
    if (this.closed) return;
    const available = Math.max(0, this.concurrency - this.active.size);
    for (let n = 0; n < available; n++) {
      const work = this.store.transaction(() => {
        const row = this.store.one("SELECT w.* FROM durable_work w JOIN task t ON t.id=w.task_id WHERE t.status IN ('pending','running') AND (w.lease_until IS NULL OR w.lease_until<?) ORDER BY t.created_at LIMIT 1", Date.now());
        if (!row) return;
        this.store.run('UPDATE durable_work SET lease_owner=?,lease_until=?,attempts=attempts+1 WHERE task_id=?', this.owner, Date.now() + 60000, row.task_id);
        this.store.update('task', row.task_id, { status: 'running', updated_at: now() }); return row;
      });
      if (!work) break;
      void this.execute(work);
    }
  }
  private async execute(work: Row) {
    const controller = new AbortController(); this.active.set(work.task_id, controller);
    const ensureLease = () => {
      controller.signal.throwIfAborted();
      const lease = this.store.one('SELECT * FROM durable_work WHERE task_id=? AND lease_owner=? AND lease_until>?', work.task_id, this.owner, Date.now());
      check(lease, '任务执行权已过期', 409);
    };
    const timeout = setTimeout(() => controller.abort(new Error('任务执行超时')), Number(process.env.TASK_TIMEOUT_MS || 600000));
    const heartbeat = setInterval(() => {
      if (!controller.signal.aborted) this.store.run('UPDATE durable_work SET lease_until=? WHERE task_id=? AND lease_owner=?', Date.now() + 60000, work.task_id, this.owner);
    }, 15000);
    const ctx: JobContext = { user: work.user_id, signal: controller.signal, taskId: work.task_id,
      report: (progress, stage) => { ensureLease(); this.store.update('task', work.task_id, { progress: Math.min(99, Math.max(0, progress)), stage, updated_at: now() }); },
      commit: fn => this.store.transaction(() => { ensureLease(); return fn(); }) };
    try {
      const operation = this.operations.get(work.operation); check(operation, '执行器不存在', 500);
      const result = await operation(JSON.parse(work.payload), ctx);
      ctx.commit(() => this.store.update('task', work.task_id, { status: 'done', progress: 100, stage: '完成', result, error: '', updated_at: now() }));
    } catch (e) {
      if (!this.closed) this.store.update('task', work.task_id, { status: 'failed', error: errorText(e), updated_at: now() });
      else this.store.update('task', work.task_id, { status: 'pending', stage: '服务重启后恢复', updated_at: now() });
    } finally {
      clearTimeout(timeout); clearInterval(heartbeat);
      this.store.run('UPDATE durable_work SET lease_owner=NULL,lease_until=NULL WHERE task_id=? AND lease_owner=?', work.task_id, this.owner);
      this.active.delete(work.task_id); if (!this.closed) queueMicrotask(() => this.pump());
    }
  }
  async close() {
    this.closed = true; clearInterval(this.timer);
    for (const c of this.active.values()) c.abort(new Error('服务关闭'));
    while (this.active.size) await new Promise(resolve => setTimeout(resolve, 20));
  }
  async cancelUser(user: number) {
    const ids = this.store.list('task', user).map(t => t.id);
    for (const taskId of ids) this.active.get(taskId)?.abort(new Error('账号已删除'));
    this.store.run("UPDATE task SET status='failed',error='账号任务已取消' WHERE user_id=? AND status IN ('running','pending')", user);
    while (ids.some(taskId => this.active.has(taskId))) await new Promise(resolve => setTimeout(resolve, 20));
  }
}
