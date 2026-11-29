import { canonical } from '../contracts/index.js';

type Working = { summary: string; turns: any[] };

/**
 * 组装面向模型的用户侧载荷，固定顺序：写作偏好 → 工作记忆 → 材料 → 变量 → 本次用户请求。
 * 用户请求永远排在最后，且不参与任何压缩、截断或丢弃；连请求本身都放不下时返回超限载荷，
 * 由调用方显式报错，绝不静默削弱用户的原话。
 *
 * 预算阶梯（每一步只在仍超限时执行）：
 *   1. 就地压缩材料，低相关优先：附件摘录（尾部优先）→ 面试历史（较早优先，最新两条保留）→ 检索事实（尾部优先）；
 *   2. 就地压缩较早的工作记忆轮次（最近两条保持完整）；
 *   3. 整块丢弃可选材料 profile；
 *   4. 低相关优先丢弃材料条目：附件摘录 → 检索事实 → 较早面试历史；
 *   5. 丢弃较早工作记忆轮次，随后丢弃剩余全部面试历史，再丢弃其余轮次，最后清空工作摘要。
 * 传入的 materials 与 working 不会被修改；dropped 记录每一步的取舍，供运行审计。
 */
export function fitContext(materials: Record<string, unknown>, preferences: string[], working: Working, instruction: string, system: string, tools: unknown[], limit: number, variables: Record<string, unknown> = {}) {
  const selected = { ...materials };
  const memory: Working = { summary: working.summary, turns: [...working.turns] };
  const dropped = { retrieval: 0, materials: 0, working_turns: 0, history: 0, compressed: 0 };
  // Keep the current request physically last in the user message.
  const content = () => JSON.stringify({ preferences, working: memory, materials: selected, variables, instruction });
  const size = () => Buffer.byteLength(canonical({ messages: [{ role: 'system', content: system }, { role: 'user', content: content() }], tools }), 'utf8');
  const retrieval = Array.isArray(selected.retrieved_knowledge) ? [...selected.retrieved_knowledge] : null;
  if (retrieval) selected.retrieved_knowledge = retrieval;
  const excerpts = Array.isArray(selected.retrieved_materials) ? [...selected.retrieved_materials] : null;
  if (excerpts) selected.retrieved_materials = excerpts;
  const history = Array.isArray(selected.history) ? [...selected.history] : null;
  if (history) selected.history = history;
  const shorten = (item: unknown, field: string, cap: number) => {
    const record = item as Record<string, unknown> | null;
    if (record && typeof record[field] === 'string' && (record[field] as string).length > cap) { record[field] = (record[field] as string).slice(0, cap); return true; }
    return false;
  };
  // 1. Compress materials in place: ranked lists shrink from the low-relevance tail, the newest history answers stay intact.
  if (size() > limit && excerpts) for (const cap of [640, 320, 160]) for (let i = excerpts.length - 1; i >= 0 && size() > limit; i--) if (shorten(excerpts[i], 'excerpt', cap)) dropped.compressed++;
  if (size() > limit && history) for (const cap of [480, 240, 120]) for (let i = 0; i < history.length - 2 && size() > limit; i++) if (shorten(history[i], 'answer', cap)) dropped.compressed++;
  if (size() > limit && retrieval) for (const cap of [400, 200, 100]) for (let i = retrieval.length - 1; i >= 0 && size() > limit; i--) if (shorten(retrieval[i], 'statement', cap)) dropped.compressed++;
  // 2. Compress older working-memory turns; the two most recent stay full.
  if (size() > limit) for (const cap of [180, 90]) for (let i = 0; i < memory.turns.length - 2 && size() > limit; i++) if (shorten(memory.turns[i], 'content', cap)) dropped.compressed++;
  // 3. Optional material yields wholesale before any entry-level drop.
  if (size() > limit && 'profile' in selected && 'selected' in selected) { delete selected.profile; dropped.materials++; }
  // 4. Drop material entries, least relevant first.
  while (size() > limit && excerpts?.length) { excerpts.pop(); dropped.materials++; }
  while (size() > limit && retrieval?.length) { retrieval.pop(); dropped.retrieval++; }
  while (size() > limit && history && history.length > 2) { history.shift(); dropped.history++; }
  // 5. Working memory yields last; interview history still yields before it.
  while (size() > limit && memory.turns.length > 2) { memory.turns.shift(); dropped.working_turns++; }
  while (size() > limit && history?.length) { history.shift(); dropped.history++; }
  while (size() > limit && memory.turns.length) { memory.turns.shift(); dropped.working_turns++; }
  if (size() > limit && memory.summary) { memory.summary = ''; dropped.compressed++; }
  return { content: content(), bytes: size(), dropped };
}
