import type { Provider } from '../../agents/harness/runtime.js';
import { normalizeDoc } from '../../agents/contracts/index.js';
export const fixture = () => normalizeDoc({ basic: { name: '测试同学', email: 'test@example.com', summary: '负责用户系统接口和自动化测试，使用 TypeScript 和 SQLite，实现岗位投递记录与面试准备流程。' }, skills: ['TypeScript', 'SQLite', 'Node.js'], projects: [{ id: 'p1', name: 'Career Platform', role: 'Developer', responsibilities: [{ id: 'b1', text: '使用 TypeScript 和 SQLite 开发用户接口及任务执行流程。' }], impact: [{ id: 'b2', text: '完成 30 次契约测试。' }], keywords: ['TypeScript', 'SQLite'] }] });
export const mockProvider: Provider = async (messages, options) => {
  const user = messages.find(m => m.role === 'user')!, data = JSON.parse(user.content || '{}'), m = data.materials;
  let out: any;
  switch (options.spec) {
    case 'evaluation.draft': out = m.draft || m.profile; break;
    case 'evaluation.review': out = { coverage: [], issues: [], strengths: ['结构完整'] }; break;
    case 'memory.compact': out = { summary: '保留最新用户修正及当前版本。' }; break;
    case 'jd.normalize': out = { title: 'TypeScript Engineer', company: 'Example Inc', city: '深圳', salary: '20-30K', requirements: ['熟悉 TypeScript 和 SQLite'], responsibilities: ['开发用户接口'], keywords: ['TypeScript', 'SQLite'], summary: m.job_page, is_job_page: true }; break;
    case 'resume.match': out = { matches: m.job_brief.requirements.map((r: any) => ({ req_id: r.req_id, coverage: 'strong', evidence_ids: [m.confirmed_evidence.find((f: any) => f.project_id === 'p1')?.id || m.confirmed_evidence[0]?.id].filter(Boolean), reason: '资料包含相关技术' })) }; break;
    case 'resume.rewrite_project': out = { background: m.project.background, responsibilities: m.project.responsibilities, impact: m.project.impact, keywords: m.project.keywords }; break;
    case 'resume.headline': out = { headline: 'TypeScript Engineer', summary: m.profile_brief.basic.summary }; break;
    case 'resume.polish': out = { patches: m.selected.slice(0, 1).map((r: any) => ({ id: r.id, new_text: r.text + ' 完成接口验证。', reason: '突出交付', evidence_ids: [] })), needs_confirmation: [] }; break;
    case 'knowledge.extract_claims': out = { claims: [{ statement: m.knowledge_chunk, claim_type: 'project', quote: m.knowledge_chunk }] }; break;
    case 'interview.diagnose': out = { coverage: [{ requirement: 'TypeScript', status: 'covered', quote: 'TypeScript' }], issues: [{ category: 'ownership', severity: 'high', quote: '不存在的引用', problem: '个人职责描述需要说明', suggestion: '补充模块职责', likely_question: '你负责哪些模块？' }], strengths: ['有接口开发经历'] }; break;
    case 'interview.questions': out = { questions: Array.from({ length: 10 }, (_, n) => ({ qid: '', project: 'Career Platform', level: n % 3 + 1, question: `请讲解任务执行设计 ${n + 1}？`, intent: '验证技术深度', anchor: 'TypeScript', is_follow_up: false })) }; break;
    case 'interview.evaluate': out = { scores: { correctness: 3, depth: 3, ownership: 3, evidence: 3, consistency: 3 }, comment: '回答清楚', strengths: ['说明设计取舍'], weaknesses: [], follow_up: '' }; break;
    case 'interview.report': out = { summary: '完成项目设计讨论', risks: ['还需要更多性能验证'], suggestions: ['补充压测'], review_topics: ['事务隔离'] }; break;
    case 'parser.extract_section': out = fixture(); break;
    default: throw new Error(`Unexpected spec ${options.spec}`);
  }
  return { content: JSON.stringify(out), model: 'deterministic-test-double', usage: { prompt_tokens: 100, completion_tokens: 50 } };
};
