# CareerCraft · AI 求职助手

后端与 Agent 执行链使用 **TypeScript / Node.js**。前端为 Vue 3 + Vite + Element Plus，数据库沿用 SQLite。服务不依赖 Python，不需要激活 Conda。

上传简历、完善资料 → 收藏职位并查看技能词云 → 匹配确认依据、生成和润色简历 → 模拟面试、记录投递与笔试日程。

## 启动

需要 Node.js 22.14+。根目录执行：

```powershell
cd D:\project\Resume\CareerCraft
npm ci
# 仅首次配置时复制；已有 .env 请保留
Copy-Item .env.example .env
npm run dev
```

后端默认 `http://127.0.0.1:8000`。另开终端，在 frontend 目录执行 `npm ci`、`npm run dev`，访问 `http://localhost:5173`。

单端口演示：先在 frontend 目录执行 `npm run build`，再在根目录执行 `npm run build`、`npm start`，访问 `http://127.0.0.1:8000`。

PDF 导出使用 Playwright Chromium；Windows 没有该 Chromium 时尝试系统 Edge。其它环境先执行 `npx playwright install chromium`，或设置 `PLAYWRIGHT_CHANNEL`。

## 双 Agent 工作流

简历 Agent 根据岗位要求、选区和用户反馈预取个人资料库片段，证据不足时可以调用 `search_knowledge` 补查 PDF、DOCX 和笔记。摘录带有来源和分块编号。改写使用原有经历和已确认事实，待核实的成果进入确认列表。

面试 Agent 根据岗位介绍、简历和本场问答出题、评价、追问并生成报告。JD 结构化、简历解析和资料事实抽取作为固定输入输出的模型处理步骤运行。简历解析默认使用模型，也可选择规则模式。

每个任务固定系统提示和工具定义。动态上下文按“偏好 → 工作记忆 → 任务材料 → 本次用户请求”组装，用户请求永远排在末尾并完整保留。预算不足时先就地压缩材料（附件摘录、面试历史、检索事实）和较早工作记忆轮次，再丢弃低相关材料条目，工作记忆最后让位；必要输入仍然超限时返回错误。

## 目录

```text
backend/src/
  app.ts / server.ts     Fastify 初始化、生命周期、HTTP 入口
  routes/               原 /api 接口、认证、输入验证
  services/             资料、岗位、知识库、简历、面试、任务、调度
  db/                   SQLite schema、事务、启动备份
  workflows/            步骤、交接产物、版本头、依赖失效
backend/test/           Node test runner 集成与机制测试
agents/
  contracts/index.ts    Zod 契约、稳定文本 ID
  harness/              模型、工具、记忆、上下文、运行追踪
  parser_agent/         规则/模型抽取
  jd_agent/             JD 结构化、评分、技能词云
  knowledge_agent/      候选事实抽取
  resume_agent/         写作提示词与 HTML 简历模板
  interview_agent/      隔离输入、诊断、问题、评价、报告
  evaluation/           TS 评测、指标、A/B/C/C0、历史数据
frontend/               Vue 界面
scripts/                API/PDF/浏览器验证
```

简历生成编排位于 `backend/src/services/resumes.ts`，调用统一 Harness；没有 Python 子进程或双后端。

## 配置和数据

保留现有 `.env`。沿用 `LLM_API_KEY`、`LLM_BASE_URL`、`LLM_MODEL_FAST`、`LLM_MODEL_STRONG`、`LLM_TIMEOUT`、`LLM_JSON_MODE`；搜索使用 `BOCHA_API_KEY`，兼容 `SEARCH_API_KEY`，可选择 `SEARCH_PROVIDER=tavily` 和 `TAVILY_API_KEY`。

`JWT_SECRET` 保持原值可沿用有效令牌。`HOST` / `PORT` 默认 127.0.0.1 / 8000；`TASK_CONCURRENCY` 默认 2，`TASK_TIMEOUT_MS` 默认 600000。每日刷新按 Asia/Shanghai，每 `PUSH_TICK_MINUTES`（默认 15）分钟检查。

保留 `backend/data/careercraft.db`、`agent_memory.db`、uploads。首次 TS 升级前生成 SQLite 在线备份 `.pre-ts-时间戳.bak`，再添加新表和恢复字段。通过 `CAREERCRAFT_DATA_DIR` 可以指定完整的独立数据目录。

## 测试与评测

```powershell
npm run typecheck
npm test
npm run build
npm.cmd run evaluate -- validate
npm.cmd run evaluate -- smoke --output agents/evaluation/my-new-smoke
npm.cmd run evaluate -- system --output agents/evaluation/my-new-system-check
npx tsx scripts/verify-backend.ts
# 真实模型冒烟，使用隔离数据库、上传目录与合成资料
npx tsx scripts/verify-backend.ts --live
# 先构建前端，再验证浏览器登录和页面接口
npx tsx scripts/verify-frontend.ts
```

新评测使用新目录。旧论文实验、JSON 标注与结果保留；机制回归和合成资料冒烟不等于新的论文质量结论。AI 代审与实际人工审核分别记录来源。

迁移设计见 [docs/TS-MIGRATION.md](docs/TS-MIGRATION.md)，评测用法见 [agents/evaluation/TYPESCRIPT.md](agents/evaluation/TYPESCRIPT.md)。旧设计文档保留历史背景，其中 Python 路径不再是执行入口。
