import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from '../../backend/src/config.js';
import { JobSchema, hash, docText, type ResumeDoc } from '../contracts/index.js';
import type { Runtime, InvokeContext } from '../harness/runtime.js';
const { LEXICON, CATEGORY_LABELS } = JSON.parse(readFileSync(path.join(ROOT, 'agents/jd_agent/lexicon.json'), 'utf8')) as { LEXICON: Record<string, string[]>; CATEGORY_LABELS: Record<string, string> };
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function terms(text: string, extras: string[] = []): Set<string> {
  const found = new Set<string>();
  for (const [term, [, ...aliases]] of Object.entries(LEXICON)) {
    if ([term, ...aliases].some(alias => /[\u3400-\u9fff]/.test(alias) ? text.includes(alias) : new RegExp(`(?<![a-zA-Z0-9])${escape(alias)}(?![a-zA-Z0-9])`, alias.length <= 3 ? '' : 'i').test(text))) found.add(term);
  }
  for (const extra of extras) if (extra.length >= 2 && extra.length <= 40 && ![...found].some(t => t.toLowerCase() === extra.toLowerCase()) && !Object.values(LEXICON).some(aliases => aliases.slice(1).some(a => a.toLowerCase() === extra.toLowerCase()))) found.add(extra);
  return found;
}
export function insight(jobs: any[], profile: ResumeDoc) {
  const mine = terms(docText(profile), profile.skills), counts = new Map<string, any[]>();
  let total = 0;
  for (const job of jobs) {
    const d = job.data || job, skills = terms([d.title, d.summary, ...(d.requirements || []), ...(d.responsibilities || [])].join('\n'), d.keywords || []);
    if (!skills.size) continue; total++;
    for (const term of skills) counts.set(term, [...(counts.get(term) || []), job.id]);
  }
  const stats = [...counts].map(([term, ids]) => ({ term, count: ids.length, ratio: Math.round(ids.length / Math.max(1, total) * 1000) / 1000, have: mine.has(term), category: LEXICON[term]?.[0] || 'other', doc_ids: ids } )).sort((a, b) => b.count - a.count || a.term.localeCompare(b.term)).slice(0, 40);
  const hard = stats.filter(t => t.category !== 'soft').slice(0, 15), weight = hard.reduce((s, t) => s + t.count, 0);
  return { total_docs: total, terms: stats, coverage: weight ? Math.round(hard.filter(t => t.have).reduce((s, t) => s + t.count, 0) / weight * 100) / 100 : 0, have_top: hard.filter(t => t.have).slice(0, 8).map(t => t.term), missing_top: hard.filter(t => !t.have).slice(0, 8).map(t => t.term), categories: CATEGORY_LABELS, source: 'library' };
}
export function scoreJob(job: any, profile: ResumeDoc, goal: any = {}) {
  const mine = terms(docText(profile), profile.skills), wanted = terms([job.title, job.summary, ...(job.requirements || [])].join('\n'), job.keywords || []);
  const matched = [...wanted].filter(t => mine.has(t)), missing = [...wanted].filter(t => !mine.has(t));
  const salary = String(job.salary || '').match(/(\d+)\s*[-~—]\s*(\d+)\s*[kK千]/), low = salary ? Number(salary[1]) : null, high = salary ? Number(salary[2]) : null;
  const pref_notes = [];
  if (goal.cities?.length && !goal.cities.some((c: string) => job.city.includes(c))) pref_notes.push('城市与偏好不符');
  if (goal.salary_min && high && high < goal.salary_min) pref_notes.push('薪资上限低于期望');
  return { ...job, score: wanted.size ? Math.round(matched.length / wanted.size * 100) : 0, matched, missing, salary_low: low, salary_high: high, pref_match: !pref_notes.length, pref_notes };
}
export async function normalizeJob(runtime: Runtime, source: string, url: string, ctx: InvokeContext) {
  const result = await runtime.invoke({ id: 'jd.normalize', agent: 'jd', role: 'processor', prompt: 'agents/jd_agent/prompts/normalize.md', instruction: '只抽取职位原文，返回岗位字段；非职位页面必须 is_job_page=false。', schema: JobSchema.extend({ is_job_page: (await import('zod')).z.boolean().default(true) }), materials: ['job_page'], tier: 'fast', maxTokens: 22000, maxIterations: 2 }, { job_page: source }, { ...ctx, variables: { hit_title: '', hit_url: url } });
  if (!result.is_job_page) throw new Error('内容不是有效的职位描述');
  return { ...result, source_url: url, published_text: result.published_text || '用户导入' };
}
export function buildBrief(job: any, raw = '') {
  return { title: job.title || '', company: job.company || '', city: job.city || '', responsibilities: job.responsibilities || [], skills: job.keywords || [], summary: job.summary || '', requirements: (job.requirements || []).map((requirement: string) => ({ req_id: `req_${hash(requirement).slice(0, 12)}`, text: requirement, category: 'must', skills: [...terms(requirement)], source_quote: raw.includes(requirement) ? requirement : '' })) };
}
