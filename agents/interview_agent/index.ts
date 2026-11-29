import { z } from 'zod';
import { GapSchema, QuestionSchema, EvaluationSchema, ReportSchema } from '../contracts/index.js';
import type { Runtime, InvokeContext } from '../harness/runtime.js';
export const InterviewInputSchema = z.object({
  job: z.object({ title: z.string(), company: z.string(), summary: z.string(), requirements: z.array(z.string()), responsibilities: z.array(z.string()), keywords: z.array(z.string()) }).strict(),
  resume_text: z.string().min(20).max(20000),
  history: z.array(z.object({ qid: z.string(), project: z.string(), question: z.string(), answer: z.string(), is_follow_up: z.boolean() }).strict()),
  claimed_coverage: z.array(z.object({ req_id: z.string(), requirement: z.string(), quote: z.string() }).strict()),
}).strict();
export type InterviewInput = z.infer<typeof InterviewInputSchema>;
export const dimensions = ['correctness', 'depth', 'ownership', 'evidence', 'consistency'];
const round = (v: number) => Math.round(v * 100) / 100;
const base = { agent: 'interview', namespaces: ['interview'], tier: 'strong', maxTokens: 50000 };
const materials = (raw: unknown) => { const input = InterviewInputSchema.parse(raw); return { job: input.job, resume: input.resume_text, history: input.history, claimed_coverage: input.claimed_coverage }; };
export async function diagnose(runtime: Runtime, input: InterviewInput, ctx: InvokeContext) {
  const out = await runtime.invoke({ ...base, id: 'interview.diagnose', prompt: 'agents/interview_agent/prompts/diagnose.md', instruction: '对照可见资料诊断，返回 coverage、issues、strengths。高风险问题标 severity=high，不能根据不可见资料作出推断。', schema: GapSchema, materials: ['job', 'resume', 'history', 'claimed_coverage'] }, materials(input), ctx);
  const norm = (s: string) => s.replace(/\s/g, '');
  for (const item of [...out.coverage, ...out.issues]) if (item.quote && !norm(input.resume_text).includes(norm(item.quote))) item.quote = '';
  out.issues.sort((a, b) => ['high', 'medium', 'low'].indexOf(a.severity) - ['high', 'medium', 'low'].indexOf(b.severity));
  const coverage_rate = out.coverage.length ? round(out.coverage.reduce((sum, c) => sum + (c.status === 'covered' ? 1 : c.status === 'partial' ? 0.5 : 0), 0) / out.coverage.length) : 0;
  return { ...out, coverage_rate, fit: coverage_rate >= 0.75 && out.issues.filter(i => i.severity === 'high').length <= 1 ? 'strong' : coverage_rate >= 0.5 ? 'moderate' : 'weak' };
}
export async function questions(runtime: Runtime, input: InterviewInput, gaps: unknown, total: number, ctx: InvokeContext) {
  const out = await runtime.invoke({ ...base, id: 'interview.questions', prompt: 'agents/interview_agent/prompts/questions.md', instruction: '按 question_total 生成项目深挖问题，按概览到深入排序，返回 questions 数组，每题含 qid,project,level:1|2|3,question,intent,anchor,is_follow_up:false。', schema: z.object({ questions: z.array(QuestionSchema).min(1) }), materials: ['job', 'resume', 'history', 'claimed_coverage', 'gaps', 'question_total'], skills: ['interview-deep-dive'] }, { ...materials(input), gaps, question_total: total }, ctx);
  return out.questions.slice(0, total).map((q, n) => ({ ...q, qid: `q${n + 1}`, is_follow_up: false }));
}
export async function evaluate(runtime: Runtime, input: InterviewInput, question: any, answer: string, follows: number, ctx: InvokeContext) {
  const out = await runtime.invoke({ ...base, id: 'interview.evaluate', prompt: 'agents/interview_agent/prompts/evaluate.md', instruction: '评价候选人回答，scores 按 correctness,depth,ownership,evidence,consistency 各给 0~4 分，返回 comment,strengths,weaknesses,follow_up。', schema: EvaluationSchema, materials: ['job', 'resume', 'history', 'claimed_coverage', 'question'], skills: ['interview-deep-dive'], working: true }, { ...materials(input), question }, { ...ctx, instruction: answer });
  const scores = Object.fromEntries(dimensions.map(k => [k, Math.min(4, Math.max(0, Math.round(out.scores[k] || 0)))])), average = round(Object.values(scores).reduce((a, b) => a + b, 0) / dimensions.length);
  return { ...out, scores, average, next_action: answer.trim() && follows < 2 && out.follow_up.trim() ? 'follow_up' : 'next' };
}
export async function finalReport(runtime: Runtime, input: InterviewInput, turns: any[], ctx: InvokeContext) {
  const out = await runtime.invoke({ ...base, id: 'interview.report', prompt: 'agents/interview_agent/prompts/report.md', instruction: '根据本轮面试真实问答生成 summary,risks,suggestions,review_topics，不能引用不可见的写作或资料库记录。', schema: ReportSchema, materials: ['job', 'resume', 'history', 'claimed_coverage', 'transcript'] }, { ...materials(input), history: [], transcript: turns.map(t => ({ project: t.project, question: t.question, answer: t.answer, evaluation: t.evaluation })) }, ctx);
  const groups = new Map<string, any[]>();
  for (const t of turns) groups.set(t.project || '其他', [...(groups.get(t.project || '其他') || []), t.evaluation?.scores || {}]);
  const project_scores = Object.fromEntries([...groups].map(([p, rows]) => [p, Object.fromEntries(dimensions.map(k => [k, round(rows.reduce((a, r) => a + (r[k] || 0), 0) / rows.length)]))]));
  const overall = turns.length ? round(turns.reduce((sum, t) => sum + dimensions.reduce((acc, k) => acc + (t.evaluation?.scores?.[k] || 0), 0) / dimensions.length, 0) / turns.length) : 0;
  return { ...out, project_scores, overall, findings: out.risks.slice(0, 10).map((risk, n) => ({ req_id: '', question_id: turns[n % turns.length]?.qid || '', gap_type: 'interview_feedback', detail: risk })) };
}
