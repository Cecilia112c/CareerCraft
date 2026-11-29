# Agent 评测

> 2026-11-27 已迁移到 TypeScript。当前命令和协议见 [TYPESCRIPT.md](TYPESCRIPT.md)，根目录入口为 `npm.cmd run evaluate -- <命令>`。下文保留原实验过程及结论，Python 源码和对应启动命令已退役，既有数据、标注和 JSON 结果保留。

## 最新系统评测结果 2026-11-26

本轮 E1–E9 有界执行矩阵已结束，验收未通过。完整报告：[system_evaluation_20261126/REPORT.md](system_evaluation_20261126/REPORT.md)；机器指标：[results.json](system_evaluation_20261126/results.json)；原始结果路径及哈希：[results_manifest.json](system_evaluation_20261126/results_manifest.json)。

包含20个真实生产API全链任务、40轮隔离记忆对照、16项真实模型上下文实验、SDK故障及工具权限矩阵、20次HTTP版本与并发检查、8个真实中断及启动恢复窗口、产物交接和反事实实验、12个模型负载请求、4次流式模型诊断、54项最终AI复评。20个全链任务均完成，但发现同基础版本并发均成功且产生重复版本号、SkillCatalog并发首次加载失败、超时晚到副作用、匹配产物未进入写作输入，以及摘要/裁剪丢失最新修正等问题。108项既有回归通过不能替代这些验收项。

此前 system_runs_20261126_r3/execution_report.json 是较早的部分执行快照，保留历史；上述最新报告是本轮汇总。公开简历研究数据的正式A/B冻结实验与系统机制矩阵分开，不混为新的论文结论。恢复实验隔离数据库和外部调度器，API采用ASGI TestClient但模型调用真实；未宣称部署代理网络性能或真实人工盲审。

2026-11-23 系统级口径修订：以整个 Agent 执行过程为评测对象，覆盖记忆、工具、权限、版本回滚、进程恢复、Agent 交接、延迟和上下文增长。当前方案见 docs/Agent评测计划.md 第 6–8 节，机器可读配置见 [system_evaluation_protocol.json](system_evaluation_protocol.json)。简历润色结合代码、测试、文档、用户资料和原简历，接受合理归纳与措辞增强，不再把相对原简历的新增表达自动算错。旧 pilot 结果保留，不按新口径冒称已经完成系统评测。该配置仍是设计，尚无系统级实测结果。

方案见 ../../docs/Agent评测计划.md。运行时使用 agent 环境，与业务数据库隔离。

```powershell
D:\Anaconda\envs\agent\python.exe -m agents.evaluation init
D:\Anaconda\envs\agent\python.exe -m agents.evaluation validate
D:\Anaconda\envs\agent\python.exe -m agents.evaluation smoke --output agents/evaluation/smoke_results
D:\Anaconda\envs\agent\python.exe -m agents.evaluation run --split dev --arms A B C C0
D:\Anaconda\envs\agent\python.exe -m agents.evaluation report
```

合成数据初稿包含 20 个输入、20 份待复核标注及 20 张待复核答题卡。使用 ScriptedProvider 的 smoke 只验证调用链和指标逻辑。真实运行保存失败记录、调用输入哈希、用量、初稿、逐轮稿及反馈，目录已存在时拒绝覆盖。

protocol_version=2 的 B 组保留连续的模型输入与响应历史，保存为 conversation.json。C/C0 使用生产 JD 解析、JobBrief、依据匹配、简历生成及独立面试诊断。C 支持人工反馈续跑，最后单独确认当前文档。运行记录和产物存储于独立实验目录。尚待接入后端工作流表、产物血缘与故障恢复验证，以及固定草稿上下文消融、双人盲审、成本预算冻结和公共 JD 快照。配对 bootstrap 函数位于 metrics.py。数据通过审核并冻结后开放测试集，测试输出单独审阅。

人工决定保存为 JSON，包含 round（当前反馈轮次）、reviewer（实际审核者）、accepted_issue_indexes（从 0 开始的采纳问题序号）和 confirmed_facts（可选，每条包含 statement、project_id）。调用 resume --case case_01 --decision <文件路径> --output <运行目录> 继续。新事实只由实际审核者填写，系统将其追加至本次实验的资料快照。达到两轮后仍等待终稿确认。

单独确认终稿时，提交 round、reviewer、final_confirmed=true、document_hash，并将 accepted_issue_indexes 和 confirmed_facts 留空。document_hash 为 checkpoint.json 解析后的对象经 dataset.digest 计算的值，确保确认对应实际查看的文档。旧版开发运行缺少 checkpoint，需以新目录重跑。

score 接收人工逐项标签，claims 的 support 为 supported/unsupported/contradicted，quality 含 relevance/projects/evidence/structure 四个 0–4 分，issue_matches 的 label 为 TP/FP/FN。输入中保留句子 ID 和审核者信息便于追溯。无标签的指标返回 null。

2026-11-21 已按用户授权完成 AI 代审。data/annotations 和 data/decisions 标记为 ai_annotated，现有 blind_review 文件标记为 ai_completed。逐项事实、四维评分、问题及依据解释保存在各文件中，汇总为 ai_annotation_report.json。审核来源为 Codex，independent_human_review=false。当前对话曾接触分组和运行历史，记录 blinding=arm_labels_hidden_prior_context_available。该批标签可以用于开发分析，报告中应称 AI 评审，不计算人类评分者一致性。质量评审与检测 Agent 意见匹配分开统计，未执行后者时 P/R 为 null。

用户于本次会话确认“我已经阅读了，全部合格，继续下一步”，审核记录位于 review_approval.json。60 份输入、标注及答题卡已按 JSON 内容哈希冻结，manifest.json 保存 frozen_files。冻结后重新运行标注脚本会改变哈希，实验入口会拒绝不一致的数据。此前已审阅的两个 v2 C 组开发版本按此批准记录完成终稿确认，新测试输出保持自己的确认状态。

python -m agents.evaluation.run_suite --output agents/evaluation/pilot_test_v2 执行四组测试集试运行。相同配置重启时保留已有结果，中断的 running 项需先检查。配置含模型、分区、代码及数据哈希。python -m agents.evaluation.summarize_suite agents/evaluation/pilot_test_v2 汇总执行状态、token、调用次数与机器时间。当前协议仍标记为 pilot，尚未完成后端工作流恢复验证，质量及审核结果见 pilot_test_v2/REPORT.md。

## 2026-11-23：测试集 AI 评审结果

本批 64 条真实模型运行均已有终态：63 条 done、1 条 rejected，无等待或执行异常。C 条件为 AI 代理审核，15 份确认、1 份拒绝，不标记为真实人类确认。93 份去重快照形成 128 条初稿/终态候选稿评分映射。

- 人类可读报告：[pilot_test_v2/REPORT.md](pilot_test_v2/REPORT.md)
- 逐稿标签：`pilot_test_v2/blind_review`；快照白名单：`reviewed_documents.json`
- 各组质量、成本和候选人聚类 bootstrap：`quality_comparison.json`
- 代理决定与修订来源：`proxy_decisions`、`continuation_configuration.json`
- 确认来源支持 `reviewer_type=human|ai`。`final_rejected=true` 与 `final_confirmed=true` 互斥，均必须校验当前文档哈希。拒绝稿保存为 `rejected.json`，没有 `final.json`。
- `pilot_review.py` 仅应用本次实际审阅的固定快照标签，遇到新稿或变动资料即拒绝处理；不是通用自动裁判。量表 `pilot-ai-v2` 在观察本批输出时细化，属于探索分析。
- C 的组间质量对比纳入拒绝稿，避免只统计通过稿；真实人类 HITL 收益、意见检测 P/R、固定稿上下文消融、真实进程中断恢复尚未完成。

```powershell
D:\Anaconda\envs\agent\python.exe -m agents.evaluation.pilot_review apply
D:\Anaconda\envs\agent\python.exe -m agents.evaluation.pilot_review report
D:\Anaconda\envs\agent\python.exe -m agents.evaluation.write_pilot_report
D:\Anaconda\envs\agent\python.exe -m agents.evaluation.summarize_suite agents/evaluation/pilot_test_v2
```

原生成配置保持封存；修改 runner 后不得直接以当前代码重启旧 generation suite。续审变更单独记录。原始金标与答题卡仍冻结，不能重新运行旧标注器覆盖。解释备注曾受 PowerShell stdin 编码影响，已修复，原始记录保留在 `audit_originals`，修复路径与前后哈希见 `encoding_repair_log.json`；模型输入、事实与审核动作没有变化。

## 公开简历数据集 v3（2026-11-23）

新数据位于 [data_public_v3](data_public_v3)，与旧 data/、pilot_test_v2/ 分开。数据卡为 [dataset_card.json](data_public_v3/dataset_card.json)，分区与哈希见 [manifest.json](data_public_v3/manifest.json)。

- 10 份作者自行公开的简历，提取 80 条简短事实改写、30 个项目主题，形成 20 个候选人–岗位对。五类场景各 4 对；开发集 4 对，测试集 16 对，按作者隔离。
- GitHub 作者简历、GitHub Pages PDF、作者博客及个人站点均有记录；来源链接、页码/章节定位在 sources/。无法打开全文的 PDF、模板简历和产品 README 未作为真实简历入选。
- 模型输入使用代号，不含原姓名、联系方式、主页链接；来源审计目录保留 URL，因此是去标识化，不是不可回溯的匿名数据。
- 所有经历与指标只视作来源自述，不等于核实真实就业或复现原始实验。指标保留 baseline、分母、测试条件中原文明确提供的部分，缺失部分不补造。
- profiles/ 为基础资料；inputs/ 为岗位对；annotations/ 包含来源事实、要求匹配、固定评审草稿、可控错误标签；decisions/ 为未应用的反馈策略。来源目录和金标不传给生成 Agent。
- 岗位是研究者设计的实验 JD，不冒充真实招聘广告。P99 50ms、相互矛盾的职责声明均是单独标记的人工扰动，不归因于原作者。冲突来自两个同等级未确认补充，明确不称自然双来源冲突。
- 已知问题金标只覆盖可控扰动和设计的岗位缺口；开放式评论仍需逐条裁定，不能直接把未匹配评论全部计为 FP。
- personal_reference.json 根据用户提供 PDF 去标识化整理了 15 条事实和 4 个口径探针；不计入公开作者数、公开分区或主实验统计。真实学籍、姓名、联系方式与专利标识未进入该参考资料。
- 原始完整网页/PDF未复制入库；哈希覆盖整理后的记录，不能冒称完整网页字节快照。公开可读不视为取得整份简历的再分发许可。
- 当前状态 curated_not_experiment_frozen。v2 执行器没有向 C/C0 提供 pending supplements，已拒绝运行 v3，以避免不公平比较。接下来需统一可见资料、确定检索到生成的证据流、预先冻结量表和协议，再开启新实验。

校验命令：D:\Anaconda\envs\agent\python.exe -m agents.evaluation.build_public_dataset validate

在新的空目录重建：D:\Anaconda\envs\agent\python.exe -m agents.evaluation.build_public_dataset build --output agents/evaluation/data_public_v3_rebuild

来源目录的固定整理输入为 public_resume_catalog.json，采集与排除记录为 public_resume_collection_log.json。构建器拒绝覆盖既有目录，校验器核对作者分区、场景平衡、记录哈希、结构和模型输入中的联系方式。
