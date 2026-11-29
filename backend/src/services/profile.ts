import { normalizeDoc, textRefs, iterProjects, hash, type ResumeDoc } from '../../../agents/contracts/index.js';
import type { Services } from './context.js';
import { now } from '../config.js';
import { check } from '../errors.js';
export const loadProfile = (s: Services, user: number): ResumeDoc => normalizeDoc(s.store.one('SELECT * FROM profile WHERE user_id=?', user)?.data || {});
export function saveProfile(s: Services, user: number, data: unknown) {
  return s.store.transaction(() => {
    const doc = normalizeDoc(data), old = s.store.one('SELECT * FROM profile WHERE user_id=?', user);
    const row = old ? s.store.update('profile', old.id, { data: doc, updated_at: now() }) : s.store.insert('profile', { user_id: user, data: doc });
    s.artifacts.invalidateEvidence(user); return { data: doc, updated_at: row.updated_at };
  });
}
export function projectId(s: Services, user: number, id: string) {
  if (id) check(iterProjects(loadProfile(s, user)).some(p => p.id === id), '关联项目不存在', 422); return id;
}
export function facts(s: Services, user: number) {
  const profile = loadProfile(s, user);
  const out = textRefs(profile).filter(r => r.text).map(r => ({ id: `profile:${r.id}`, evidence_id: `profile:${r.id}`, statement: r.text, project_id: r.project_id }));
  if (profile.skills.length) out.push({ id: 'profile:skills', evidence_id: 'profile:skills', statement: profile.skills.join('、'), project_id: '' });
  for (const p of iterProjects(profile)) {
    if (p.keywords.length) out.push({ id: `profile:${p.id}.keywords`, evidence_id: `profile:${p.id}.keywords`, statement: p.keywords.join('、'), project_id: p.id });
  }
  for (const row of s.store.list('evidenceclaim', user)) if (row.status === 'confirmed' && row.level === 'L1') out.push({ id: `claim:${row.id}`, evidence_id: `claim:${row.id}`, statement: row.statement, project_id: row.project_id });
  return out;
}
export function factHash(s: Services, user: number) { return hash(facts(s, user).sort((a, b) => a.id.localeCompare(b.id))); }
export function validateCitations(s: Services, user: number, doc: ResumeDoc) {
  const allowed = new Set(facts(s, user).map(f => f.id));
  for (const sentence of textRefs(doc)) for (const ref of sentence.evidence_ids) check(allowed.has(ref), `引用不存在或尚未确认：${ref}`, 422);
}
