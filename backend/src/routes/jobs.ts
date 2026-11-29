import { z } from 'zod';
import { body, numeric, query, type RouteSetup } from './types.js';
import { jobStatuses, jobView, pushSetting, persistJob, matchEvidence } from '../services/jobs.js';
import { loadProfile } from '../services/profile.js';
import { JobSchema } from '../../../agents/contracts/index.js';
import { scoreJob } from '../../../agents/jd_agent/index.js';
import { check } from '../errors.js';
import { now, today } from '../config.js';
const ImportItem = z.object({ text: z.string().min(20).max(20000), url: z.string().max(2000).default('') });
const PushSchema = z.object({ enabled: z.boolean().default(false), titles: z.array(z.string().max(100)).max(3).default([]), cities: z.array(z.string().max(40)).max(5).default([]), sources: z.array(z.enum(['boss', 'tencent', 'bytedance', 'alibaba', 'huawei', 'shixiseng', 'liepin', 'nowcoder'])).max(8).default(['boss', 'tencent', 'bytedance', 'alibaba', 'huawei', 'shixiseng']), salary_min: z.number().int().min(0).max(200).default(0), salary_max: z.number().int().min(0).max(200).default(0), top_n: z.number().int().min(1).max(30).default(10), push_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default('09:00') });
function clipUrl(raw: string) { const url = new URL(raw); check(url.protocol === 'https:' && ['zhipin.com', 'liepin.com', 'shixiseng.com', 'nowcoder.com'].some(d => url.hostname === d || url.hostname.endsWith(`.${d}`)) && (!url.hostname.endsWith('zhipin.com') || url.pathname.includes('/job_detail/')), '不是支持的职位详情链接', 400); url.search = ''; url.hash = ''; return url.toString().replace(/\/$/, ''); }
export const jobRoutes: RouteSetup = (app, s) => {
  app.post('/api/jobs/import', async req => {
    const data = body(req, z.object({ text: z.string().max(20000).default(''), url: z.string().max(2000).default(''), items: z.array(ImportItem).max(10).default([]) }));
    const items = data.text.trim() ? [ImportItem.parse(data), ...data.items] : data.items; check(items.length && items.length <= 10, '请粘贴 1~10 个岗位描述，每条至少 20 字', 400);
    return { task_id: s.tasks.submit(req.userId, 'jobs.import', { items }, 'jobs:import').id };
  });
  app.get('/api/jobs', async req => {
    const { scope = 'all', status = '' } = query(req); check(['all', 'today', 'target'].includes(scope), '无效的职位范围'); if (status) check(jobStatuses.includes(status), '无效的投递状态', 400);
    const rows = s.store.list('job', req.userId).filter(j => (!status || j.status === status) && (scope !== 'today' || j.pushed_date === today()) && (scope !== 'target' || j.is_target)).slice(0, 200);
    if (scope === 'today') rows.sort((a, b) => b.score - a.score); return rows.map(jobView);
  });
  app.get('/api/jobs/:id', async req => jobView(s.store.owned('job', numeric(req), req.userId)));
  app.patch('/api/jobs/:id', async req => {
    const data = body(req, z.object({ status: z.string().optional(), notes: z.string().max(5000).optional() })), row = s.store.owned('job', numeric(req), req.userId);
    if (data.status) check(jobStatuses.includes(data.status), '无效的投递状态', 400);
    const status_history = data.status && data.status !== row.status ? [...row.status_history, { status: data.status, at: now(), note: '' }] : row.status_history;
    return jobView(s.store.update('job', row.id, { ...data, status_history, updated_at: now() }));
  });
  app.post('/api/jobs/:id/target', async req => { const data = body(req, z.object({ value: z.boolean().default(true) })), row = s.store.owned('job', numeric(req), req.userId); return jobView(s.store.update('job', row.id, { is_target: data.value, updated_at: now() })); });
  app.delete('/api/jobs/:id', async req => {
    const row = s.store.owned('job', numeric(req), req.userId);
    s.store.transaction(() => { s.store.run('UPDATE todo SET job_id=NULL WHERE job_id=? AND user_id=?', row.id, req.userId); s.store.remove('job', row.id); for (const a of s.store.list('artifact', req.userId)) if (a.subject.job_id === row.id && a.status === 'active') { s.store.update('artifact', a.id, { status: 'stale' }); s.artifacts.invalidateFrom(req.userId, a.id); } }); return { ok: true };
  });
  for (const url of ['/api/push-setting', '/api/preferences']) {
    app.get(url, async req => pushSetting(s, req.userId));
    app.put(url, async req => {
      const data = body(req, PushSchema); data.titles = data.titles.map(t => t.trim()).filter(Boolean); data.cities = data.cities.map(c => c.trim()).filter(Boolean); data.sources = [...new Set(data.sources)]; check(!data.enabled || data.titles.length, '开启每日刷新前请填写目标职位', 400); check(!data.salary_min || !data.salary_max || data.salary_min <= data.salary_max, '薪资范围无效'); pushSetting(s, req.userId);
      const keys = Object.keys(data), values = Object.values(data).map(v => Array.isArray(v) ? JSON.stringify(v) : typeof v === 'boolean' ? Number(v) : v);
      s.store.run(`UPDATE pushsetting SET ${keys.map(k => `${k}=?`).join(',')} WHERE user_id=?`, ...values, req.userId); return pushSetting(s, req.userId);
    });
  }
  app.post('/api/push-setting/run-now', async req => { const setting = pushSetting(s, req.userId); check(setting.titles.length, '请先填写目标职位', 400); return { task_id: s.tasks.submit(req.userId, 'insights.market', { titles: setting.titles, cities: setting.cities }, 'push:daily').id }; });
  app.get('/api/jobs/:id/evidence', async req => { const job = s.store.owned('job', numeric(req), req.userId); return s.artifacts.latest(req.userId, 'ResumeEvidence', { job_id: job.id }) || null; });
  app.post('/api/jobs/:id/evidence', async req => matchEvidence(s, req.userId, numeric(req)));
  app.post('/api/clip/save', async req => {
    const card = z.object({ title: z.string().min(2).max(200), salary: z.string().max(80).default(''), company: z.string().max(120).default(''), area: z.string().max(120).default(''), tags: z.array(z.string()).max(20).default([]), url: z.string().max(500) });
    const data = body(req, z.object({ detail: card.extend({ skills: z.array(z.string()).max(30).default([]), description: z.string().min(40).max(20000), responsibilities: z.array(z.string()).max(100).default([]), requirements: z.array(z.string()).max(100).default([]) }).nullable().default(null), cards: z.array(card).max(50).default([]) }));
    check(data.detail || data.cards.length, '请选择职位详情或卡片', 400);
    const ids: number[] = []; let added = 0;
    for (const c of [...(data.detail ? [data.detail] : []), ...data.cards]) {
      const detail = 'description' in c ? c as NonNullable<typeof data.detail> : undefined, url = clipUrl(c.url), old = s.store.one('SELECT * FROM job WHERE user_id=? AND source_url=?', req.userId, url);
      if (old && (!detail || old.detail_level === 'full')) { ids.push(old.id); continue; }
      const posting = scoreJob(JobSchema.parse({ title: c.title, company: c.company, city: c.area, salary: c.salary, source_url: url, keywords: detail?.skills || c.tags, responsibilities: detail?.responsibilities || [], requirements: detail?.requirements || [], summary: detail?.description.slice(0, 500) || c.tags.join(' · ') }), loadProfile(s, req.userId), pushSetting(s, req.userId));
      const extra = { detail_level: detail ? 'full' : 'summary', origin: detail ? 'clip_detail' : 'clip_card', site: url.includes('zhipin.com') ? 'boss' : 'other' };
      const out = persistJob(s, req.userId, posting, detail?.description || JSON.stringify(c), undefined, undefined, extra); ids.push(out.job.id); added += Number(out.created);
    }
    return { job_ids: ids, new: added };
  });
  app.get('/api/boss-link', async req => { const setting = pushSetting(s, req.userId); return { url: `https://www.zhipin.com/web/geek/job?query=${encodeURIComponent(setting.titles[0] || '')}` }; });
};

