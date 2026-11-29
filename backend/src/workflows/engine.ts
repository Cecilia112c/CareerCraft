import { id } from '../../../agents/contracts/index.js';
import { now } from '../config.js';
import { Store, type Row } from '../db/store.js';
import { check, errorText } from '../errors.js';

export class Workflows {
  constructor(readonly store: Store) {}
  start(user: number, kind: string, subject: Row) { return this.store.insert('workflowrun', { id: id(), user_id: user, kind, subject }); }
  step(run: Row, name: string, node_type = 'agent', input_refs: Row[] = []) {
    const existing = this.store.all('SELECT * FROM workflowstep WHERE run_id=? AND name=? ORDER BY ordinal', run.id, name)[0];
    if (existing) return existing;
    const ordinal = this.store.one('SELECT coalesce(max(ordinal),0)+1 AS n FROM workflowstep WHERE run_id=?', run.id)!.n;
    return this.store.insert('workflowstep', { id: id(), run_id: run.id, ordinal, name, node_type, input_refs });
  }
  async execute<T>(run: Row, name: string, work: (step: Row) => Promise<T>, commit: (result: T, step: Row) => Row | void, refs: Row[] = [], terminal = true): Promise<any> {
    const step = this.step(run, name, 'agent', refs);
    if (step.status === 'done') { if (terminal) this.store.update('workflowrun', run.id, { status: 'done', finished_at: now() }); return step.output_value ?? step; }
    this.store.update('workflowstep', step.id, { status: 'running', error: '', started_at: now(), input_refs: refs });
    try {
      const result = await work(step);
      return this.store.transaction(() => {
        const output = commit(result, step) || {};
        this.store.update('workflowstep', step.id, { status: 'done', output_summary: output.summary || '完成', output_refs: output.refs || [], output_value: output.value ?? result, finished_at: now(), agent_run_ids: output.agent_run_ids || [] });
        if (terminal) this.store.update('workflowrun', run.id, { status: 'done', finished_at: now() });
        return output.value ?? result;
      });
    } catch (e) {
      this.store.transaction(() => { this.store.update('workflowstep', step.id, { status: 'failed', error: errorText(e), finished_at: now() }); this.store.update('workflowrun', run.id, { status: 'failed', finished_at: now() }); });
      throw e;
    }
  }
  wait(run: Row, name: string, refs: Row[] = []) {
    const step = this.step(run, name, 'gate', refs);
    this.store.update('workflowstep', step.id, { status: 'waiting_user', started_at: now() });
    this.store.update('workflowrun', run.id, { status: 'waiting_user' });
  }
  resume(user: number, runId: string) {
    const run = this.store.owned('workflowrun', runId, user);
    check(run.status === 'waiting_user' || run.status === 'failed', '工作流状态不允许继续', 409);
    this.store.transaction(() => {
      for (const s of this.store.all("SELECT * FROM workflowstep WHERE run_id=? AND status='waiting_user'", run.id)) this.store.update('workflowstep', s.id, { status: 'done', finished_at: now(), output_summary: '用户确认继续' });
      this.store.update('workflowrun', run.id, { status: 'running', finished_at: null });
    });
    return this.store.get('workflowrun', run.id)!;
  }
}
