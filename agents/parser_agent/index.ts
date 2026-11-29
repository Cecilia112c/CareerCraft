import { normalizeDoc, DocSchema, text, type ResumeDoc } from '../contracts/index.js';
import { terms } from '../jd_agent/index.js';
import type { Runtime, InvokeContext } from '../harness/runtime.js';
const sections: [string, RegExp][] = [['education', /^(教育(?:背景|经历)?|学历|education)$/i], ['experience', /^(实习(?:经历|经验)?|工作(?:经历|经验)?|职业经历|experience|employment)$/i], ['projects', /^(项目(?:经历|经验|实践)?|科研(?:经历|经验)?|projects?)$/i], ['skills', /^(专业技能|技术(?:技能|栈)|技能(?:特长)?|skills?)$/i], ['awards', /^(荣誉(?:奖项)?|获奖(?:情况|经历)?|证书|awards?|certifications?)$/i], ['summary', /^(个人(?:介绍|简介|优势|总结)|自我评价|summary|profile)$/i]];
const dates = /(?:19|20)\d{2}(?:[.年/\-]\d{1,2}月?)?\s*[-~—–至到]+\s*(?:(?:19|20)\d{2}(?:[.年/\-]\d{1,2}月?)?|至今|现在|present)/i;
export function parseRules(raw: string): ResumeDoc {
  const doc = normalizeDoc({}), lines = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean), basic = lines.slice(0, 20).join('\n');
  doc.basic.email = raw.match(/[\w.+-]+@[\w.-]+\.[a-zA-Z]+/)?.[0] || '';
  doc.basic.phone = raw.match(/(?:\+?86[-\s]?)?(1[3-9]\d[-\s]?\d{4}[-\s]?\d{4})/)?.[1]?.replace(/\s|-/g, '') || '';
  doc.basic.name = lines.slice(0, 8).map(l => l.replace(/^姓\s*名[:：]\s*/, '')).find(l => /^[\u4e00-\u9fff·]{2,5}$|^[A-Za-z][A-Za-z .]{1,24}$/.test(l) && !/大学|学院|简历|resume/i.test(l)) || '';
  doc.basic.headline = basic.match(/(?:求职意向|意向岗位|应聘岗位)[:：]?\s*([^\n|｜]{2,30})/)?.[1] || '';
  doc.basic.city = basic.match(/(?:现居|所在地|城市|地址)[:：]?\s*([\u4e00-\u9fff]{2,6})/)?.[1] || '';
  doc.basic.links = [...basic.matchAll(/https?:\/\/[^\s，；|]+/g)].map(m => ({ label: /github/i.test(m[0]) ? 'GitHub' : '链接', url: m[0] }));
  let section = '', current: any;
  const project = () => normalizeDoc({ projects: [{}] }).projects[0];
  for (const rawLine of lines) {
    const heading = rawLine.replace(/[\s:：]+/g, ''), found = sections.find(([, re]) => re.test(heading));
    if (found) { section = found[0]; current = undefined; continue; }
    const isBullet = /^[•·●▪\-*\d]+[.、)）\s]/.test(rawLine), line = rawLine.replace(/^(?:[•·●▪\-*]|\d+[.、)）])\s*/, '');
    const date = line.match(dates)?.[0] || '', rest = line.replace(dates, '').trim(), fields = rest.split(/\s*[|｜]\s*|\s{2,}|\t/).filter(Boolean);
    if (section === 'education') {
      if (/大学|学院|university|college|institute/i.test(rest) && !isBullet) {
        current = { school: fields[0] || rest, degree: rest.match(/本科|硕士|博士|学士|研究生|专科|bachelor|master|ph\.?d/i)?.[0] || '', major: fields.find(f => f !== fields[0] && !/本科|硕士|博士|学士/i.test(f)) || '', dates: date, bullets: [] }; doc.education.push(current);
      } else if (current) current.bullets.push({ text: line });
    } else if (section === 'projects') {
      if (!current || (!isBullet && (date || /^项目(?:名称)?[:：]/.test(line)))) {
        current = project(); current.name = fields[0]?.replace(/^项目(?:名称)?[:：]\s*/, '') || rest; current.dates = date; current.role = fields.slice(1).join('｜'); doc.projects.push(current);
      } else if (/^(技术栈|关键词|技术)[:：]/.test(line)) current.keywords = [...terms(line)];
      else (current[/^(?:项目)?(?:背景|简介|描述)[:：]/.test(line) ? 'background' : /\d.*[%％倍万]|提升|降低|减少|覆盖|完成\s*\d/.test(line) ? 'impact' : 'responsibilities']).push({ text: line });
    } else if (section === 'experience') {
      if (!current || date && !isBullet) { current = { company: fields[0] || rest, title: fields[1] || '', team: '', dates: date, projects: [project()] }; current.projects[0].name = fields[0] || rest; doc.experience.push(current); }
      else current.projects[0].responsibilities.push({ text: line });
    } else if (section === 'skills') doc.skills.push(...[...terms(line)], ...(!terms(line).size ? [line] : []));
    else if (section === 'awards') doc.awards.push({ name: rest, date: date || line.match(/20\d{2}/)?.[0] || '' } as any);
    else if (section === 'summary') doc.basic.summary += (doc.basic.summary ? '\n' : '') + line;
  }
  doc.skills = [...new Set(doc.skills)]; return normalizeDoc(doc);
}
export async function parseWithModel(runtime: Runtime, raw: string, ctx: InvokeContext) {
  const result = await runtime.invoke({ id: 'parser.extract_section', agent: 'parser', role: 'processor', instruction: '将简历抽取为 basic,education,experience,projects,skills,awards 结构。项目含 background,responsibilities,impact，句子为 {id,text,evidence_ids:[]}。只能抽取原文出现的信息，不得补写。', schema: DocSchema, materials: ['resume_text'], tier: 'fast', maxTokens: 30000 }, { resume_text: raw }, ctx);
  return normalizeDoc(result);
}
