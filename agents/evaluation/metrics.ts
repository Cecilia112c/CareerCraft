import { check } from '../../backend/src/errors.js';
export const ratio = (n: number, d: number) => d ? n / d : null;
export function scoreLabels(labels: any) {
  const claims: any[] = labels.claims || [], quality = labels.quality || {}, matches: any[] = labels.issue_matches || [];
  check(claims.every(c => ['supported', 'unsupported', 'contradicted'].includes(c.support)), '事实标签必须为 supported/unsupported/contradicted');
  const dimensions = ['relevance', 'projects', 'evidence', 'structure'];
  check(!Object.keys(quality).length || Object.keys(quality).length === 4 && dimensions.every(k => typeof quality[k] === 'number' && quality[k] >= 0 && quality[k] <= 4), '质量评分需要四维 0–4 分');
  check(matches.every(m => ['TP', 'FP', 'FN'].includes(m.label)), '问题匹配标签必须为 TP/FP/FN');
  const count = (label: string) => matches.filter(m => m.label === label).length, precision = ratio(count('TP'), count('TP') + count('FP')), recall = ratio(count('TP'), count('TP') + count('FN'));
  return { factual_claims: claims.length, unsupported_claim_rate: ratio(claims.filter(c => c.support !== 'supported').length, claims.length), quality_mean: Object.keys(quality).length ? dimensions.reduce((s, k) => s + quality[k], 0) / 4 : null, issue_precision: precision, issue_recall: recall, issue_f1: precision !== null && recall !== null ? precision + recall ? 2 * precision * recall / (precision + recall) : 0 : null };
}
export function pairedInterval(rows: any[], treatment: string, baseline: string, metric: string, repetitions = 2000, seed = 2026) {
  const index = new Map<string, any>(), groups = new Map<string, number[]>();
  for (const row of rows) { const key = `${row.candidate_id}:${row.case_id}:${row.arm}`; check(!index.has(key), '每个案例每组只能有一条记录'); index.set(key, row); }
  for (const row of rows.filter(r => r.arm === treatment)) {
    const other = index.get(`${row.candidate_id}:${row.case_id}:${baseline}`);
    if (row[metric] == null || other?.[metric] == null) continue;
    groups.set(row.candidate_id, [...(groups.get(row.candidate_id) || []), row[metric] - other[metric]]);
  }
  const clusters = [...groups.values()], flat = clusters.flat(), average = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
  if (!flat.length) return { difference: null, ci95: null, candidates: 0, pairs: 0 };
  const difference = average(flat); if (clusters.length < 2) return { difference, ci95: null, candidates: clusters.length, pairs: flat.length };
  // Seeded PRNG; protocol v4 intentionally does not claim Python RNG bit parity.
  const random = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t ^= t + Math.imul(t ^ t >>> 7, 61 | t); return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const estimates = Array.from({ length: repetitions }, () => average(Array.from({ length: clusters.length }, () => clusters[Math.floor(random() * clusters.length)]).flat())).sort((a, b) => a - b);
  return { difference, ci95: [estimates[Math.floor(.025 * repetitions)], estimates[Math.min(Math.floor(.975 * repetitions), repetitions - 1)]], candidates: clusters.length, pairs: flat.length };
}
