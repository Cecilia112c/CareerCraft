import { extractClaims } from '../../../agents/knowledge_agent/index.js';
import path from 'node:path';
import { hash } from '../../../agents/contracts/index.js';
import type { Services } from './context.js';
import type { Row } from '../db/store.js';
import type { JobContext } from './tasks.js';
import { chunks, redact, readMaterial, readOwnedFile, githubOverview } from './materials.js';
import { ref } from '../workflows/artifacts.js';
import { projectId } from './profile.js';
import { check } from '../errors.js';
import { now } from '../config.js';
export function sourceView(s: Services, user: number, source: Row) {
  const cs = s.store.all('SELECT * FROM knowledgechunk WHERE source_id=? AND user_id=? ORDER BY ord', source.id, user), ids = new Set(cs.map(c => c.id));
  const claims = s.store.list('evidenceclaim', user).filter(c => c.source_chunk_ids.some((id: number) => ids.has(id)));
  return { source, chunks: cs, claims };
}
export function queueExtract(s: Services, user: number, sourceId: number) {
  const source = s.store.owned('knowledgesource', sourceId, user); check(source.kind !== 'certificate', '证书事实已在上传时生成', 400);
  const run = s.workflows.start(user, 'knowledge_ingest', { source_id: sourceId }); return s.tasks.submit(user, 'knowledge.extract', { source_id: sourceId, run_id: run.id }, 'knowledge:extract').id;
}
export async function extractKnowledge(s: Services, payload: Row, ctx: JobContext) {
  const source = s.store.owned('knowledgesource', payload.source_id, ctx.user), run = payload.run_id ? s.store.owned('workflowrun', payload.run_id, ctx.user) : s.workflows.start(ctx.user, 'knowledge_ingest', { source_id: source.id });
  try {
    let existingChunks = sourceView(s, ctx.user, source).chunks;
    if (!existingChunks.length) {
      ctx.report(5, '读取并整理材料');
      const raw = source.kind === 'github' ? await githubOverview(source.meta.url, ctx.signal) : await readMaterial(await readOwnedFile(ctx.user, source.path, s.uploadDir), path.extname(source.path).toLowerCase());
      ctx.commit(() => {
        for (const [ord, text] of chunks(redact(raw)).entries()) s.store.insert('knowledgechunk', { source_id: source.id, user_id: ctx.user, ord, text, meta: { source_sha256: source.sha256 } });
        s.store.update('knowledgesource', source.id, { status: 'extracting', sha256: source.sha256 || hash(raw) });
        const step = s.workflows.step(run, '材料已入库', 'code'); s.store.update('workflowstep', step.id, { status: 'done', output_summary: `已分成 ${chunks(raw).length} 块` });
      });
      existingChunks = sourceView(s, ctx.user, source).chunks;
    }
    check(existingChunks.length, '材料中没有可读取文本；扫描件需要先进行 OCR', 400);
    const generated: Row[] = [];
    for (const [n, chunk] of existingChunks.entries()) {
      ctx.report(10 + Math.round(n / existingChunks.length * 80), `提取候选事实 ${n + 1}/${existingChunks.length}`);
      const value = await s.workflows.execute(run, `候选事实 ${chunk.id}`, step => extractClaims(s.runtime, chunk.text, { user: ctx.user, signal: ctx.signal, workflow_step_id: step.id }), (out, step) => ctx.commit(() => {
        const current = s.store.owned('knowledgechunk', chunk.id, ctx.user); check(current.text === chunk.text, '提取期间材料发生变化', 409);
        const claims: Row[] = [];
        for (const claim of out.claims) {
          check(claim.quote && chunk.text.includes(claim.quote), '候选事实缺少有效原文引用', 422);
          const duplicate = s.store.list('evidenceclaim', ctx.user).find(c => c.statement === claim.statement && c.source_chunk_ids.includes(chunk.id));
          claims.push(duplicate || s.store.insert('evidenceclaim', { user_id: ctx.user, ...claim, source_quote: claim.quote, source_chunk_ids: [chunk.id], project_id: source.linked_project_ids.length === 1 ? source.linked_project_ids[0] : '', confidence: 0.8 }));
        }
        const artifact = s.artifacts.save(ctx.user, 'CandidateClaims', { source_id: source.id, chunk_id: chunk.id }, { claim_ids: claims.map(c => c.id) }, { agent: 'knowledge', spec_id: 'knowledge.extract_claims', workflow_id: run.id, step_id: step.id });
        return { value: { claims }, refs: [ref(artifact)] };
      }), [], false);
      generated.push(...(value.claims || []));
    }
    ctx.commit(() => { s.store.update('knowledgesource', source.id, { status: 'ready', error: '' }); s.workflows.wait(run, '等待事实确认'); });
    return { source_id: source.id, claims: generated.length, workflow_id: run.id };
  } catch (e) { s.store.update('knowledgesource', source.id, { status: 'failed', error: e instanceof Error ? e.message : String(e) }); throw e; }
}
export function changeClaim(s: Services, user: number, claimId: number, action: string, body: Row = {}) {
  return s.store.transaction(() => {
    const claim = s.store.owned('evidenceclaim', claimId, user); check(['confirm', 'reject'].includes(action), '无效的操作');
    const pid = projectId(s, user, body.project_id ?? claim.project_id);
    if (body.statement !== undefined) check(typeof body.statement === 'string' && body.statement.trim().length > 0 && body.statement.length <= 2000, '事实内容无效');
    const row = s.store.update('evidenceclaim', claim.id, { statement: body.statement?.trim() ?? claim.statement, project_id: pid, status: action === 'confirm' ? 'confirmed' : 'rejected', level: action === 'confirm' ? 'L1' : 'L2', confirmed_at: action === 'confirm' ? now() : null });
    s.artifacts.invalidateEvidence(user);
    for (const run of s.store.list('workflowrun', user).filter(r => r.kind === 'knowledge_ingest' && r.status === 'waiting_user')) {
      const detail = sourceView(s, user, s.store.owned('knowledgesource', run.subject.source_id, user));
      if (!detail.claims.some(c => c.status === 'proposed')) { s.workflows.resume(user, run.id); s.store.update('workflowrun', run.id, { status: 'done', finished_at: now() }); }
    }
    return row;
  });
}
export function searchKnowledge(s: Services, user: number, query: string) {
  const match = [...query.matchAll(/[\p{L}\p{N}_]+/gu)].map(m => `"${m[0]}"`).join(' OR ');
  if (match) {
    const rows = s.store.all('SELECT c.*,bm25(knowledge_fts) AS rank FROM knowledge_fts JOIN knowledgechunk c ON c.id=knowledge_fts.chunk_id WHERE knowledge_fts MATCH ? AND c.user_id=? ORDER BY rank LIMIT 12', match, user);
    if (rows.length) return rows;
  }
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return s.store.list('knowledgechunk', user).map(c => ({ ...c, score: words.filter(w => c.text.toLowerCase().includes(w)).length })).filter(c => c.score > 0).sort((a, b) => b.score - a.score).slice(0, 12);
}
