const fs=require('node:fs');const p='docs/showcase/CareerCraft-introduction.template.html';let h=fs.readFileSync(p,'utf8');
const prefix="function resetInternal(){internalGeneration++;internalIndex=-1;";
const start=h.indexOf(prefix),end=h.indexOf("document.querySelector('#internalTitle')",start);if(start<0||end<0)throw Error('Reset anchors missing');
const labels="document.querySelector('[data-lane=decision] span').textContent=internalAgent==='resume'?'LLM → tool_calls / 候选 patches':'LLM → scores / comment / follow_up';document.querySelector('[data-lane=execution] span').textContent=internalAgent==='resume'?'授权工具执行 / HTTP 请求':'模型 HTTP 请求（无业务工具）';document.querySelector('#agent-internals .loop-arrow').textContent=internalAgent==='resume'?'工具返回 → role:tool 消息 → 重适配上下文 → 再次模型决策 ↻':'评价 JSON → 分数归整与追问规则 → 更新当前题目 / 下一题';";
h=h.slice(0,start)+prefix+labels+h.slice(end);fs.writeFileSync(p,h);
