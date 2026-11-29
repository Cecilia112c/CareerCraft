# Agent 剩余问题根因排查

日期：2026-11-26。本次为诊断，未修改业务实现。诊断脚本位于 agents/evaluation/diagnose_remaining.py，隔离复现与只读历史核对结果位于 agents/evaluation/remaining_diagnosis_20261126_r2/findings.json。

## 结论分类

| 问题 | 结论 | 主要位置 |
| --- | --- | --- |
| SkillCatalog偶发找不到已有Skill | 已复现并发初始化竞态；加载失败还会污染缓存 | agents/harness/skills/loader.py，_all |
| 记忆不减少读取 | 当前功能主要是偏好和会话摘要，没有跨轮材料结果缓存或确定性复用器；不能据此认定所有记忆失效 | memory/manager.py、memory/working.py、tools/builtin/material.py |
| 摘要丢失最新信息 | 摘要是有损自然语言，没有关键事实不变量校验；同时有消息窗口缺口、前缀截断和并发压缩问题 | memory/working.py、runtime.py、context/budget.py |
| 上下文继续膨胀 | 预算只检查初始slots，工具消息与修复历史追加后不重算整条请求 | runtime.py，_loop |
| 摘要开销统计不完整 | 摘要调用绕过_loop中的add_usage和iterations记录 | runtime.py，_summarize_turns |
| 交接产物版本竞态 | 独立Artifact表仍用MAX(version)+1，没有原子版本分配或唯一约束 | workflows/artifacts.py |
| 恢复后新增JobBrief版本 | 已提交产物与步骤完成非同一提交边界，重放没有幂等产物定位；原文还在恢复路径中丢失 | routers/jobs.py、routers/workflows.py、workflows/engine.py |
| 外层完成掩盖局部失败 | 项目改写异常被捕获为保留原文，后台任务只要返回就标记done | resume_agent/agent.py、services/tasks.py |
| 并发4未明显优于并发2 | 重任务并发固定为2，是可见调度上限；不能把全部延迟差异都归因于模型 | services/tasks.py，_heavy_slots |

## 一 SkillCatalog缓存发布过早

_all先把self._cache设为空字典，然后逐文件填充。另一个线程只判断是否为None，因而把空字典或半成品当作加载完成。

隔离复现：第一个线程阻塞在解析文件；第二个线程立即得到KeyError；释放第一个线程后，star-writing正常存在。这与原评测中的两条错误一致。

附带复现：第一次读文件抛出OSError后，空缓存已发布；文件恢复可读后，第二次load仍返回KeyError，没有再次读取。

建议：构建局部完整快照、成功后原子发布，并加初始化锁；失败时保持未加载状态。单纯启动预热只能降低触发机会，不能替代修复。

## 二 记忆没有提供材料复用机制

MemoryManager.prepare读取长期偏好和工作记忆，并未读取上次工具结果的资源快照。工作记忆记录instruction与结果摘要，没有统一的resource_id、source_version、读取回执和失效规则。episodes虽被记录，但当前推理路径没有调用list_episodes。

因此，跨轮少读材料依赖模型从文字历史中推断是否可复用，不能期待稳定节省读取。上一轮新加的工具去重作用域是单次harness调用，也不是跨轮资料缓存。

四条件记忆测试还要求回答相同材料值；长期偏好记忆能影响style，却本来不承担材料value缓存。读取次数相同不能证明长期偏好无效。隔离复跑中偏好与值均答对，说明这里有一部分是机制目标与指标不对齐。

建议：将“偏好记忆”“会话状态”“带版本的材料/工具结果缓存”分开设计；跨轮复用依据确定性元数据判断，模型负责语义选择。

## 三 工作记忆有三种信息缺失路径

### 可见窗口缺口

数据库保存7条消息时，view只返回最近6条，但compact要超过12条才执行。第1条既不在显示窗口，也没有进入摘要。复现中CRITICAL_FIRST_MESSAGE仍在数据库，却从模型可见内容中消失。

MAX_TURNS实际统计消息条数，而非完整用户问答轮数；record_turn分别追加user和assistant，12条约对应6轮。

建议：未摘要消息不得直接移出可见窗口，或在移出时完成摘要；明确“消息数”与“轮数”的配置单位。

### 有损摘要与截断

摘要提示聚焦修改要求、偏好、已完成事项，并要求200字。旧消息随后被删除；没有检查关键修正、版本关系和必要事实是否保留。摘要文本再取前1200字符，工作记忆slot还可能被再次裁剪。

fallback只抽取用户消息前120字符，会丢失assistant结果中承载的工具返回事实。通用truncate_to_tokens保留前缀，尾部最新修正可以直接被切掉。

既有模型实验已证明20/40轮的最终摘要输入不含BLUE29；归档没有保存每次摘要正文，不能逐次断言究竟是模型遗漏还是文本截断。并发压缩则是另外复现的缺陷，不用于解释原先的顺序实验。

建议：结构化保留当前事实、修正关系和来源版本；摘要只组织背景。删除原消息前检查关键状态不变量，避免单纯按前缀剪裁。

### 同会话并发压缩覆盖

读取旧消息、生成摘要、写入摘要、删除旧消息不是同一个受保护操作。两个压缩器可基于重叠快照计算，旧计算后写入会覆盖新摘要。

确定性复现：第二个压缩器正确保留CRITICAL_OLD7并删除原消息；第一个压缩器随后写入不含该信息的旧摘要，最终原消息和摘要都不再包含该信息。此复现不使用模型，排除了模型随机性。

建议：会话级串行化，或摘要版本CAS；只删除被成功提交摘要覆盖的精确消息快照。多个进程部署时不能只依赖Python锁。

## 四 初始预算不是整次调用预算

ContextBuilder只在模型循环开始前运行。工具返回、assistant工具请求、错误修复提示后续直接追加到messages，下一次provider.complete前没有重新计量。

离线复现：配置1500 token预算，初始manifest为455；模型第一轮内容估计456，工具返回后第二轮内容估计4457，仍继续调用。这里还没计入工具schema和消息封装开销。

建议：每次模型请求前对完整消息和工具定义检查预算；保持tool-call/result配对，优先保留当前指令与关键事实。不能只裁剪初始材料或把字符数当作真实计费用量。

## 五 摘要用量没有进入AgentRun

_summarize_turns直接调用provider，未通过_loop中的run.add_usage。结束时的duration包含摘要等待，但usage、iterations只代表主任务模型循环。

确定性复现：provider实际调用2次，已知夹具用量110输入、22输出；AgentRun只记录1次迭代、10输入、2输出。

此前真实评测的Recorded包装器记录了全部provider调用，所以评测表中的摘要成本没有因此少算。缺陷在应用内部AgentRun统计，不能反过来修改原评测结果。

建议：统一模型调用span与用量记录，区分main、summary、judge等目的并聚合到父运行。

## 六 Artifact版本是另一套并发逻辑

已修复的ResumeVersion不再重复，但Artifact仍先查询最大version再加1；两个写入者可以得到相同下一个版本，且没有单一active产物约束。

隔离复现：两个并发JobBrief写入都生成v2，同一subject出现两个active产物。

建议：按用户、kind和规范化subject定位版本头，原子分配版本和当前指针；数据库约束与事务同时兜底。这不是简历版本修复失效，而是尚未处理的另一张表。

## 七 恢复重放与来源漂移

save_artifact先提交，之后才设置job.brief_artifact_id、保存步骤结果及完成状态。进程在中间终止时，恢复器看到步骤未完成，会再次执行产物生产。

更具体的问题是：导入流程提前把run.subject从含source_text改为只有job_id，该变更会随save_artifact提交。恢复时raw为空，于是从summary、responsibilities和requirements拼回文本，重新生成source_quote。

只读核对两份历史恢复数据库：均有1个职位、2个JobBrief版本；两个版本哈希不同，变化仅在requirements的source_quote。不能称为“完全相同内容重复写入”，也不能指望单纯比较body哈希解决。

建议：保留不可变原文快照及输入哈希；产物、业务指针、步骤输出引用尽量在同一事务完成；按workflow/step/input快照识别已提交产物，恢复先复用，再决定是否重算。

## 八 降级与并发上限

项目生成捕获异常后返回原文和warnings，run_task只要收到返回值就标记done。容错本身有价值，但缺少明确的degraded或partial_success状态，容易把流程完成误读为全部Agent成功。

_heavy_slots固定为2，HTTP并发升到4时会排队。本轮负载平台期与这个设置相符；远端模型缓存、网络和样本数量仍影响实测时间，不能断言修改为4就会获得两倍吞吐。

建议：区分完成与降级，公开关键子步骤失败；按业务负载测量后配置并发，并单独记录排队和执行耗时。

## 后续优先级

1. 先修Artifact版本原子性、工作记忆并发压缩与Skill缓存初始化。
2. 再修完整请求预算、记忆可见窗口和关键状态保护。
3. 补齐不可变输入快照及恢复幂等边界。
4. 最后做跨轮材料复用优化，并完善摘要用量和降级状态观测。

上述属于根因定位与建议，业务修复尚未在本次执行。
