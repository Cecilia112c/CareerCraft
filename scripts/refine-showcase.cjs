const fs=require('node:fs'),path=require('node:path');const root=path.resolve(__dirname,'..'),dir=path.join(root,'docs/showcase');
const read=p=>JSON.parse(fs.readFileSync(path.join(root,p),'utf8'));
let html=fs.readFileSync(path.join(dir,'CareerCraft-introduction.template.html'),'utf8');
const draft=read('agents/evaluation/pilot_test_v2/case_05/C/draft.json'),final=read('agents/evaluation/pilot_test_v2/case_05/C/final.json');
const esc=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
html=html.replace('<section id="mechanism-results"',`<section id="resume-example" data-label="真实生成稿对照"><div class="eyebrow">04 / GENERATED RESUME</div><h2>看一份实际生成的简历</h2><p class="lead">case_05 / C 组 · 虚构候选人 3 · 后端岗位 · 2026-11-23</p><div class="grid two" style="margin-top:28px"><article class="glass card"><span class="tag">初稿个人简介</span><p style="font-size:20px">${esc(draft.basic.summary)}</p></article><article class="glass card"><span class="tag green">修订后个人简介</span><p style="font-size:20px">${esc(final.basic.summary)}</p></article></div><article class="glass card" style="margin-top:22px"><h3>保留具体项目行动</h3><p>${esc(final.projects[0].responsibilities[0].text)}</p><p class="muted">变化：将泛化的个人能力判断改成接口实现和功能测试行动，技术栈与项目任务保留。稿件直接读取已保存的 draft.json 与 final.json。</p></article></section><section id="mechanism-results"`);
html=html.replace('STAR 用于组织背景、任务、行动与结果。措辞可以基于项目材料做合理归纳；引用有效并不自动证明语义正确，最终内容仍需用户审核。','STAR 组织背景、任务、行动与结果；结合代码、文档、用户资料和原简历提炼能力，再由用户逐条决定最终表述。');
html=html.replace('旧任务若没有持久化输入，无法凭空恢复；记忆摘要也可能漏掉语义细节。这两类限制需要单独处理与评测。','任务快照用于恢复执行；版本与产物事务用于提交；用户确认节点用于控制下一步。');
fs.writeFileSync(path.join(dir,'CareerCraft-introduction.template.html'),html);
let speech=fs.readFileSync(path.join(dir,'CareerCraft-5分钟演讲稿.txt'),'utf8');
speech=speech.replace('建议时长：约 5 分钟；实际语速与操作等待时间以彩排为准。','详细版建议时长：约 7–9 分钟，包含工具、记忆、上下文动画和实验结果讲解。');
speech=speech.replace(/Part 2 — Methodology[\s\S]*?(?=Part 3)/,`Part 2 — Methodology（扩展讲解约 3 分钟）
【画面：三类核心业务 Agent＋两个资料处理 Agent】
当前代码一共有五类 Agent。三类核心业务 Agent 是 JD、Resume 和 Interview，分别处理岗位、简历和面试；两个资料处理 Agent 是 Parser 与 Knowledge，负责解析简历和提取材料事实。我们用“三类核心加两个资料支持”来解释架构，Coordinator 则是代码编排层。
所有模型任务共享 Harness，但各自有独立的输入契约、工具集合和记忆范围。例如，JD 只处理岗位文本，不需要整份个人资料；Interview 读取可见简历与本轮问答，Resume 则需要项目事实、写作偏好和选区信息。
【画面：工具调用动画，先正常读取，再重复读取】
工具调用不是模型直接操作数据库。模型返回 tool_calls 后，执行器先检查授权和参数，再执行工具，把结果以 tool 消息追加回上下文，由模型继续生成。
当前润色有四个工具：读取岗位材料、读取偏好、提出偏好记忆，以及检索已确认事实。最多执行三次实际工具调用，最多五轮模型迭代。同一用户、参数、权限和材料快照的重复读取会复用进行中的结果；材料变化后重新读取。写入超时后，提交入口检查取消状态，阻止晚到写入。
【画面：记忆压缩动画与偏好确认动画】
记忆分为三层。长期偏好保存跨会话的写作风格；工作记忆保存本轮指令和输出，并按用户、Agent、会话隔离；情节摘要和运行记录用于复盘，当前情节摘要没有自动读回模型。
工作记录超过十二条时，系统把旧记录压缩成摘要，保留最近六条。动画展示十四条记录如何变成旧八条的摘要加最近六条原文。摘要更新先校验旧版本，再删除已经处理的记录，期间新到的记录仍保留。
模型提出的偏好先处于 proposed 状态，用户确认后变成 active，下一次写作才会使用。
【画面：切换 JD、Resume、Interview 上下文；播放预算动画】
上下文由系统指令、技能、材料、偏好、工作摘要和近期记录组成，工具 schema 也计入预算。每次请求前，系统都会重新计算消息大小；工具结果和修复消息加入后，下次请求再次检查。运行时采用字节数保守估算，实际消耗使用提供方返回的 token 数据。
Agent 协作通过 JobBrief、ResumeEvidence、ResumeDraft 等产物完成。岗位匹配决定写作重点，面试反馈形成补充请求，再回到资料与简历优化。

`);
speech=speech.replace(/Part 4 — Key Results[\s\S]*?(?=Part 5)/,`Part 4 — Experiments and Results（扩展讲解约 2 分钟）
【画面：实验设计】
我们先设计了两类简历生成质量实验。
第一类比较生成与修订策略：十六个候选人岗位配对，四组共六十四次运行。A 为单次生成，B 为共享历史的自我修订，C 为独立评审加 AI 代审参与，C0 为独立评审加自动修订。质量按相关性、项目表达、证据和结构四维评分，满分四分。
第二类比较多源材料：工具执行与上下文管理两个代码任务，交叉比较单、多 Agent，以及仅简历、简历加代码。二十七份去重稿件分别交给招聘与工程两个 AI 评阅上下文，获得五十四次评分。这次按岗位相关性、项目表达、多源证据利用和可读性评分，允许合理归纳与措辞增强。
【画面：质量条形图与四组结果表】
多源实验中，仅用简历，单 Agent 均分为 1.063，多 Agent 为 1.625；加入代码后，分别提高到 4.000 和 3.750。这批任务中，项目材料补全带来的收益更明显。
四组策略实验里，A 和 B 都为 2.875，C 和 C0 都约为 2.844。A 使用十六次模型调用，B 为八十次，C 为八十一次，C0 为一百二十五次。共享历史的 B 输入约三十七万六千 token，C 约八万九千。增加调用次数没有在这批量表中带来更高均分。
【画面：真实初稿与修订稿对照】
这里展示 case_05 的实际稿件。初稿使用“能说明个人贡献”等概括，修订稿改为“实现接口并编写功能测试”，把表达落到具体行动上。
【画面：记忆、上下文与负载结果表】
系统实验还比较了记忆和上下文。四种记忆条件都完成十轮正确的事实与偏好回答，但工具均执行十次，读取减少率为零。
上下文实验中，完整历史和检索都是四次全部答对；检索输入为三千二百七十二 token，比完整历史少百分之八十八点二。摘要答对两次，预算裁剪答对一次。
并发从一提高到二时，吞吐从每秒 0.259 个任务提高到 0.552；并发四时为 0.541。当前 TypeScript 工程回归另外有二十五项通过。

`);
speech=speech.replace(/录制说明（不朗读）[\s\S]*/,'数据来源（不朗读）\n质量四组：pilot_test_v2/quality_comparison.json，2026-11-23，AI 评审。\n多源质量、记忆、上下文、负载：system_evaluation_20261126/results.json，2026-11-26。\n生成稿：pilot_test_v2/case_05/C/draft.json 与 final.json。\nAgent 机制：当前 agents/harness 与 backend/src/services/resumes.ts。\n实验批次、样本量和评分来源已在页面对应图表标注。\n');
fs.writeFileSync(path.join(dir,'CareerCraft-5分钟演讲稿.txt'),speech);
fs.writeFileSync(path.join(dir,'CareerCraft-详细演讲稿.txt'),speech);
console.log('Added actual draft/final excerpts and detailed narration.');
