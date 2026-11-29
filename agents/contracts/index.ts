import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
export const id = () => randomUUID();
export const canonical = (v: unknown): string => JSON.stringify(v, (_key, value) => value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value);
export const hash = (v: unknown) => createHash('sha256').update(v instanceof Uint8Array ? v : typeof v === 'string' ? v : canonical(v)).digest('hex');
export const text = (v: unknown): string => v == null ? '' : Array.isArray(v) ? v.map(text).join('；') : String(v).trim();
export const strings = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,，、;；|\n]+/) : []).map(text).filter(Boolean);
const str = z.preprocess(text, z.string());
const strList = z.preprocess(strings, z.array(z.string()));
const entityId = z.preprocess(v => text(v) || id(), z.string());
const list = (v: unknown) => v == null ? [] : Array.isArray(v) ? v : [v];
export const TextItemSchema = z.object({ id: entityId, text: str, evidence_ids: strList });
const items = z.preprocess(v => list(v).map(x => typeof x === 'string' ? { text: x } : x), z.array(TextItemSchema));
export const ProjectSchema = z.object({ id: entityId, name: str, subtitle: str, role: str, url: str, dates: str, background: items, responsibilities: items, impact: items, keywords: strList });
const projects = z.preprocess(list, z.array(ProjectSchema));
export const DocSchema = z.object({
  basic: z.preprocess(v => v ?? {}, z.object({ name: str, phone: str, email: str, city: str, headline: str, summary: str, headline_evidence_ids: strList, summary_evidence_ids: strList, links: z.preprocess(list, z.array(z.object({ label: str, url: str }))) })),
  education: z.preprocess(list, z.array(z.object({ id: entityId, school: str, major: str, degree: str, dates: str, bullets: items }))),
  experience: z.preprocess(list, z.array(z.object({ id: entityId, company: str, team: str, title: str, dates: str, projects }))),
  projects, skills: strList,
  awards: z.preprocess(list, z.array(z.object({ id: entityId, name: str, date: str }))),
  target_job_id: z.number().int().positive().nullable().default(null),
  presentation: z.preprocess(v => v ?? {}, z.object({ accent_color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#2f67a7'), hidden_ids: strList, photo: str })),
});
export type ResumeDoc = z.infer<typeof DocSchema>;
export type Project = z.infer<typeof ProjectSchema>;
export const normalizeDoc = (v: unknown): ResumeDoc => DocSchema.parse(v ?? {});
export const iterProjects = (doc: ResumeDoc) => [...doc.projects, ...doc.experience.flatMap(e => e.projects)];
export type TextRef = { id: string; text: string; context: string; project_id: string; evidence_ids: string[] };
export function textRefs(doc: ResumeDoc): TextRef[] {
  const out: TextRef[] = ['headline', 'summary'].map(k => ({ id: `basic.${k}`, text: (doc.basic as any)[k], context: k, project_id: '', evidence_ids: (doc.basic as any)[`${k}_evidence_ids`] }));
  for (const e of doc.education) for (const b of e.bullets) out.push({ ...b, context: e.school, project_id: '' });
  for (const p of iterProjects(doc)) for (const field of ['background', 'responsibilities', 'impact'] as const) for (const b of p[field]) out.push({ ...b, context: `${p.name}｜${field}`, project_id: p.id });
  return out;
}
export function setText(doc: ResumeDoc, key: string, value: string): boolean {
  if (key === 'basic.headline' || key === 'basic.summary') { doc.basic[key.slice(6) as 'summary'] = value; return true; }
  for (const e of doc.education) for (const b of e.bullets) if (b.id === key) { b.text = value; return true; }
  for (const p of iterProjects(doc)) {
    for (const f of ['background', 'responsibilities', 'impact'] as const) for (const b of p[f]) if (b.id === key) { b.text = value; return true; }
    if (key === `${p.id}.keywords`) { p.keywords = strings(value); return true; }
    for (const f of ['name', 'subtitle', 'role', 'url', 'dates'] as const) if (key === `${p.id}.${f}`) { p[f] = value; return true; }
  }
  return false;
}
export const docText = (doc: ResumeDoc) => [doc.basic.name, doc.basic.city, doc.basic.headline, doc.basic.summary, ...doc.skills, ...doc.education.map(e => `${e.school} ${e.degree} ${e.major} ${e.dates}`), ...doc.experience.map(e => `${e.company} ${e.title} ${e.dates}`), ...iterProjects(doc).map(p => `${p.name} ${p.role} ${p.dates} ${p.keywords.join(' ')} ${[...p.background, ...p.responsibilities, ...p.impact].map(b => b.text).join('\n')}`), ...doc.awards.map(a => `${a.name} ${a.date}`)].filter(Boolean).join('\n');
export const JobSchema = z.object({ source_url: str, title: str, company: str, city: str, salary: str, experience: str, education: str, published_text: str, published_at: z.string().nullable().default(null), responsibilities: strList, requirements: strList, keywords: strList, summary: str }).passthrough();
export const GapSchema = z.object({ coverage: z.array(z.object({ requirement: str, status: z.enum(['covered', 'partial', 'missing']), quote: str })), issues: z.array(z.object({ category: str, severity: z.enum(['high', 'medium', 'low']), quote: str, problem: str, suggestion: str, likely_question: str })), strengths: strList });
export const QuestionSchema = z.object({ qid: str, project: str, level: z.preprocess(v => Math.min(3, Math.max(1, Number(String(v ?? 1).replace(/\D/g, '').slice(0, 1)) || 1)), z.number()), question: z.string().min(1), intent: str, anchor: str, is_follow_up: z.boolean().default(false) });
export const EvaluationSchema = z.object({ scores: z.record(z.coerce.number()), comment: str, strengths: strList, weaknesses: strList, follow_up: str });
export const ReportSchema = z.object({ summary: str, risks: strList, suggestions: strList, review_topics: strList });
/**
 * ResumeFeedback：面试 Agent → 简历 Agent 的交接产物，由代码从 InterviewReport 投影。
 * 只携带“哪里讲不清、哪里缺证据”的诊断，不携带面试回答原文（回答是未确认的用户陈述，不能变成简历事实）。
 */
const FeedbackItem = z.object({ project: z.string(), dimension: z.string(), scores: z.array(z.number()), first_round: z.number().int() }).strict();
/** 按岗位累积的“反馈账本”：每轮面试合并进来，已改善的项移入 resolved，只保留最近 3 次分数和最近的风险建议。 */
export const ResumeFeedbackSchema = z.object({
  job_id: z.number().int().positive(),
  interview_id: z.number().int().positive(),
  round: z.number().int().positive(),
  overall: z.number(),
  rounds: z.array(z.object({ round: z.number().int(), overall: z.number() })),
  open: z.array(FeedbackItem),
  resolved: z.array(FeedbackItem),
  risks: z.array(z.string()),
  suggestions: z.array(z.string()),
}).strict();
export type ResumeFeedback = z.infer<typeof ResumeFeedbackSchema>;
export type ArtifactRef ={ id: string; version: number; content_hash: string };
