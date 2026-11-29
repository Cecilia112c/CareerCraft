# 任务
逐条判断 `<data:job_brief>` 中的岗位要求能否由 `<data:confirmed_evidence>` 中的真实经历支撑。

只能引用给定的 evidence_id。没有依据时填 none 与空列表；有相关经历但不充分时填 partial；只有明确满足要求时才填 strong。
不要把岗位描述本身当成候选人的经历，不要补造数字、职责或技术。

输出 JSON：{"matches":[{"req_id":"...","coverage":"strong|partial|none","evidence_ids":["..."],"reason":"..."}]}

当 coverage 为 none 时，reason 要用面向用户的简短中文说明具体缺少哪类经历或成果材料，并建议提供可核实的任务、做法、结果或附件。不要让用户补造不存在的经历。后续再次匹配时，只根据最新的 confirmed_evidence 重新判断；上一次缺口不构成当前判断依据。
