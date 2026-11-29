import { insight } from '../../../agents/jd_agent/index.js';
import { now, today } from '../config.js';
import { check, errorText } from '../errors.js';
import type { Services } from './context.js';
import type { Row } from '../db/store.js';
import type { JobContext } from './tasks.js';
import { pushSetting } from './jobs.js';
import { loadProfile } from './profile.js';
const sites: Record<string, string> = { boss: 'zhipin.com', tencent: 'join.qq.com', bytedance: 'jobs.bytedance.com', alibaba: 'talent.alibaba.com', huawei: 'career.huawei.com', shixiseng: 'shixiseng.com', liepin: 'liepin.com', nowcoder: 'nowcoder.com' };
async function search(query: string, domain: string, signal: AbortSignal): Promise<{ title: string; snippet: string; url: string }[]> {
  const useTavily = process.env.SEARCH_PROVIDER === 'tavily' || !process.env.BOCHA_API_KEY && !process.env.SEARCH_API_KEY && !!process.env.TAVILY_API_KEY;
  const key = useTavily ? process.env.TAVILY_API_KEY : process.env.BOCHA_API_KEY || process.env.SEARCH_API_KEY;
  check(key, '未配置搜索 API Key', 503);
  const url = useTavily ? 'https://api.tavily.com/search' : process.env.BOCHA_API_URL || 'https://api.bocha.cn/v1/web-search';
  const body = useTavily ? { api_key: key, query, include_domains: [domain], max_results: 20 } : { query, include: domain, count: 20, summary: true, freshness: 'noLimit' };
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(useTavily ? {} : { Authorization: `Bearer ${key}` }) }, body: JSON.stringify(body), signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]) });
  check(response.ok, `搜索服务返回 ${response.status}`, 502); const data: any = await response.json();
  return useTavily ? (data.results || []).map((r: any) => ({ title: r.title || '', snippet: r.content || '', url: r.url })) : (data.data?.webPages?.value || []).map((r: any) => ({ title: r.name || '', snippet: r.summary || r.snippet || '', url: r.url }));
}
export async function marketInsight(s: Services, payload: Row, ctx: JobContext) {
  const setting = pushSetting(s, ctx.user), titles = payload.titles?.length ? payload.titles : setting.titles, cities = payload.cities?.length ? payload.cities : setting.cities;
  check(titles.length, '请先填写目标职位', 400);
  const queries = titles.slice(0, 2).flatMap((title: string) => setting.sources.filter((source: string) => sites[source]).map((source: string) => ({ domain: sites[source], query: `${title} 岗位职责 任职要求 ${cities[0] || ''}` }))).slice(0, 8);
  const seen = new Map<string, Row>(), warnings: string[] = [];
  for (const [n, item] of queries.entries()) {
    ctx.report(5 + Math.round(n / queries.length * 85), `采集市场样本 ${n + 1}/${queries.length}`);
    try { for (const hit of await search(item.query, item.domain, ctx.signal)) if (hit.url && hit.title.length + hit.snippet.length > 40) seen.set(hit.url, { id: hit.url, title: hit.title, summary: hit.snippet }); }
    catch (e) { if (ctx.signal.aborted) throw e; warnings.push(errorText(e)); if (/Key|401|403/.test(errorText(e))) break; }
  }
  check(seen.size, `没有采集到可用样本${warnings.length ? `：${warnings[0]}` : ''}`, 400);
  const data: any = { ...insight([...seen.values()], loadProfile(s, ctx.user)), source: 'market', sample_size: seen.size, warnings: [...new Set(warnings)] };
  for (const t of data.terms) t.doc_ids = [];
  return ctx.commit(() => {
    const query = { titles, cities, sources: setting.sources }, row = s.store.insert('insightsnapshot', { user_id: ctx.user, data, query });
    s.store.run('UPDATE pushsetting SET last_push_date=? WHERE user_id=?', today(), ctx.user);
    return { ...data, created_at: row.created_at, query };
  });
}
export function startScheduler(s: Services) {
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return; busy = true;
    try {
      const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
      for (const setting of s.store.all('SELECT * FROM pushsetting WHERE enabled=1')) {
        if (!setting.titles.length || setting.last_push_date === today() || time < setting.push_time) continue;
        const ongoing = s.store.one("SELECT id FROM task WHERE user_id=? AND kind='push:daily' AND status IN ('pending','running')", setting.user_id);
        if (!ongoing) s.tasks.submit(setting.user_id, 'insights.market', { titles: setting.titles, cities: setting.cities }, 'push:daily');
      }
    } finally { busy = false; }
  }, Number(process.env.PUSH_TICK_MINUTES || 15) * 60000);
  timer.unref(); return () => clearInterval(timer);
}
