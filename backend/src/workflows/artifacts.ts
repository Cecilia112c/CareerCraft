import { hash, id, canonical, type ArtifactRef } from '../../../agents/contracts/index.js';
import { Store, type Row } from '../db/store.js';
import { check } from '../errors.js';
export const ref = (artifact: Row): ArtifactRef => ({ id: artifact.id, version: artifact.version, content_hash: artifact.content_hash });
export class Artifacts {
  constructor(readonly store: Store) {}
  validate(user: number, refs: ArtifactRef[], historical = false) {
    for (const input of refs) {
      const row = this.store.owned('artifact', input.id, user);
      check(row.version === input.version && row.content_hash === input.content_hash, '交接产物版本或摘要不一致', 409);
      if (row.produced_by?.runtime === 'typescript') check(hash(row.body) === row.content_hash, '交接产物正文摘要校验失败', 409);
      check(row.status === 'active' || historical && row.status === 'superseded', '交接产物已过期，请重新生成', 409);
    }
  }
  latest(user: number, kind: string, subject: Row) {
    const scope = canonical(subject), head = this.store.one('SELECT * FROM artifact_head WHERE user_id=? AND kind=? AND scope=?', user, kind, scope);
    if (head) return this.store.owned('artifact', head.current_id, user);
    return this.store.all('SELECT * FROM artifact WHERE user_id=? AND kind=? ORDER BY version DESC,created_at DESC,id DESC', user, kind).find(a => canonical(a.subject) === scope);
  }
  save(user: number, kind: string, subject: Row, body: Row, produced_by: Row, inputs: ArtifactRef[] = [], sources: Row[] = [], historical = false) {
    return this.store.transaction(() => {
      this.validate(user, inputs, historical);
      const scope = canonical(subject), content_hash = hash(body);
      const previous = this.store.all('SELECT * FROM artifact WHERE user_id=? AND kind=? ORDER BY version DESC,created_at DESC,id DESC', user, kind).filter(a => canonical(a.subject) === scope);
      // Exact durable-step replay is idempotent, even after restart.
      if (produced_by.step_id) {
        const same = previous.find(a => a.produced_by?.step_id === produced_by.step_id && a.produced_by?.workflow_id === produced_by.workflow_id && a.content_hash === content_hash && canonical(a.inputs) === canonical(inputs));
        if (same) { check(same.status === 'active', '该步骤的历史产物已被新版本替代', 409); return same; }
      }
      const legacyMax = previous.reduce((n, a) => Math.max(n, a.version), 0);
      this.store.run('INSERT OR IGNORE INTO artifact_head(user_id,kind,scope,version,current_id) VALUES(?,?,?,?,?)', user, kind, scope, legacyMax, previous[0]?.id || '');
      const head = this.store.one('UPDATE artifact_head SET version=version+1 WHERE user_id=? AND kind=? AND scope=? RETURNING version', user, kind, scope)!;
      const artifactId = id();
      this.store.run('INSERT INTO artifact_revision VALUES(?,?,?,?,?)', user, kind, scope, head.version, artifactId);
      for (const row of previous) if (row.status === 'active') this.store.update('artifact', row.id, { status: 'superseded' });
      const result = this.store.insert('artifact', { id: artifactId, user_id: user, kind, subject, body, produced_by: { ...produced_by, runtime: 'typescript' }, inputs, sources, content_hash, version: head.version });
      this.store.run('UPDATE artifact_head SET current_id=? WHERE user_id=? AND kind=? AND scope=?', result.id, user, kind, scope);
      for (const row of previous) this.invalidateFrom(user, row.id);
      return result;
    });
  }
  invalidateFrom(user: number, artifactId: string) {
    const queue = [artifactId], visited = new Set(queue), rows = this.store.list('artifact', user);
    for (let n = 0; n < queue.length; n++) for (const row of rows) {
      if (visited.has(row.id) || !row.inputs?.some((r: any) => r.id === queue[n])) continue;
      visited.add(row.id); queue.push(row.id);
      if (row.status === 'active') this.store.update('artifact', row.id, { status: 'stale' });
    }
  }
  invalidateEvidence(user: number) {
    this.store.transaction(() => {
      for (const row of this.store.list('artifact', user)) if (['ResumeEvidence', 'ResumeDraft', 'ProfileUpdateProposal'].includes(row.kind) && row.status === 'active') { this.store.update('artifact', row.id, { status: 'stale' }); this.invalidateFrom(user, row.id); }
    });
  }
}
