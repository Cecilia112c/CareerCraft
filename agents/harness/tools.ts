import { z } from 'zod';
import { canonical, hash } from '../contracts/index.js';
import { check } from '../../backend/src/errors.js';
import type { Store } from '../../backend/src/db/store.js';

export type ToolContext = { user: number; signal: AbortSignal; snapshot: string; commit<T>(fn: () => T): T };
export type Tool = { name: string; description: string; schema: z.ZodTypeAny; parameters: Record<string, any>; effect: 'read' | 'write'; execute(args: any, ctx: ToolContext): Promise<unknown> | unknown };
export class ToolExecutor {
  private cache = new Map<string, Promise<unknown>>();
  calls = 0;
  events: any[] = [];
  constructor(private store: Store, private tools: Tool[], private user: number, private allowed: string[], private snapshot: string, private signal: AbortSignal, private maxCalls = 3) {}
  async invoke(name: string, args: unknown, timeoutMs = 15000): Promise<unknown> {
    this.signal.throwIfAborted();
    const tool = this.tools.find(t => t.name === name);
    check(tool && this.allowed.includes(name), `工具未授权：${name}`, 403);
    const input = tool.schema.parse(args), key = hash([this.user, name, input, this.allowed.toSorted(), this.snapshot]);
    if (this.cache.has(key)) { this.events.push({ name, cached: true, key }); return this.cache.get(key)!; }
    check(this.calls < this.maxCalls, '工具调用预算已耗尽', 429);
    this.calls++;
    const controller = new AbortController(), combined = AbortSignal.any([this.signal, controller.signal]);
    let active = true;
    const ctx: ToolContext = { user: this.user, signal: combined, snapshot: this.snapshot, commit: fn => {
      check(active && !combined.aborted, '工具执行已取消', 409); return this.store.transaction(fn);
    } };
    let timer: ReturnType<typeof setTimeout>;
    const promise = (async () => {
      if (tool.effect === 'write') {
        const receipt = this.store.one('SELECT * FROM tool_receipt WHERE user_id=? AND key=?', this.user, key);
        if (receipt?.status === 'done') return JSON.parse(receipt.result);
        check(!receipt, '上次写入结果不确定，请核对后再重试', 409);
        this.store.run('INSERT INTO tool_receipt(user_id,key,status) VALUES(?,?,?)', this.user, key, 'pending');
      }
      try {
        const result = await Promise.race([
          Promise.resolve().then(() => tool.execute(input, ctx)),
          new Promise<never>((_, reject) => { timer = setTimeout(() => { active = false; controller.abort(); reject(new Error(`工具超时：${name}`)); }, timeoutMs); }),
        ]);
        combined.throwIfAborted();
        if (tool.effect === 'write') ctx.commit(() => this.store.run("UPDATE tool_receipt SET status='done',result=? WHERE user_id=? AND key=?", JSON.stringify(result ?? null), this.user, key));
        this.events.push({ name, cached: false, key, status: 'done', arguments: canonical(input) });
        return result;
      } finally { active = false; clearTimeout(timer!); }
    })();
    this.cache.set(key, promise);
    try { return await promise; }
    catch (e) { if (tool.effect === 'read') this.cache.delete(key); this.events.push({ name, key, status: 'failed' }); throw e; }
  }
}
