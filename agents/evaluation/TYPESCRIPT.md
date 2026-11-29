# TypeScript 评测入口

根目录使用 npm run evaluate。新实现 protocol_version=4，旧生成记录保留，不冒充 Python v2 的逐位复现。

```powershell
npm.cmd run evaluate -- validate
npm.cmd run evaluate -- smoke --output agents/evaluation/ts-smoke-new
npm.cmd run evaluate -- system --output agents/evaluation/ts-system-new
npm.cmd run evaluate -- run --dataset agents/evaluation/data_public_v3 --split dev --arms A,B,C,C0 --exploratory --output agents/evaluation/ts-dev-new
npm.cmd run evaluate -- report --output agents/evaluation/ts-dev-new
npm.cmd run evaluate -- score --labels path/to/labels.json
npm.cmd run evaluate -- compare --rows path/to/scored-rows.json --metric quality_mean --treatment C --baseline A
npm.cmd run evaluate -- review --run path/to/case/C --decision path/to/decision.json
```

smoke 使用确定性替身，system 保存机制回归的 TAP 与 JSON，run 调用 .env 模型。输入哈希沿用旧清单的 Python JSON 默认空格序列化。bootstrap 为新版本固定种子实现，不声称与 Python 随机序列逐位一致。

上述 Windows 命令使用 npm.cmd，以免本机 npm.ps1 转发时丢失 --output 等参数；其它系统使用 npm。

A 单次生成；B 共享连续对话的自我评审/修订；C 使用生产交接及隔离面试诊断，等待审核者采纳/补充/确认；C0 隔离评审并自动修订。所有生成组显式接收相同未确认材料，不将其加入 L1 引用；面试评审仅看可见简历和岗位。

C 修订决定含 round、document_hash、reviewer、reviewer_type=human|ai、accepted_issue_indexes、confirmed_facts。终稿单独提交 final_confirmed=true 或 final_rejected=true。缺少独立评分时质量和问题检测 P/R 为 null，AI 审核不标成人工确认。

输出包含输入、数据库、交接、调用哈希、用量、耗时、修订和审核记录。已有目录拒绝覆盖。公开 v3 的 formal_experiment_ready 仍为 false，只能显式探索运行，正式实验需要先满足原数据卡条件。

旧 README、protocol、pilot/system 报告及 JSON 标注作为历史材料保留，其中 Python 启动命令停止使用。旧批次固定标签应用、临时采集与一次性故障调查脚本不作为当前生产入口；数据和研究结论不会由迁移自动重算。
