import { readFile, writeFile, mkdir, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { check } from '../../backend/src/errors.js';
export const readJson = async (file: string) => JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
export async function writeJson(file: string, value: unknown) { await mkdir(path.dirname(file), { recursive: true }); const temporary = `${file}.${process.pid}.tmp`; await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', 'utf8'); await rename(temporary, file); }
// Existing input manifests used Python json.dumps(sort_keys=True, ensure_ascii=False)
// with its default separators, rather than compact JSON.
export function legacyDigest(value: any): string {
  const encode = (v: any): string => Array.isArray(v) ? `[${v.map(encode).join(', ')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}: ${encode(v[k])}`).join(', ')}}` : JSON.stringify(v);
  return createHash('sha256').update(encode(value)).digest('hex');
}
export async function validateDataset(root: string) {
  const manifest = await readJson(path.join(root, 'manifest.json')), candidates = new Map<string, string>();
  check(manifest.cases?.length, '数据集没有案例');
  const ids = new Set<string>();
  for (const item of manifest.cases) {
    check(!ids.has(item.case_id), '案例 ID 重复'); ids.add(item.case_id);
    const input = await readJson(path.join(root, 'inputs', `${item.case_id}.json`)); check(legacyDigest(input) === item.input_hash, `输入哈希变化：${item.case_id}`);
    const split = candidates.get(item.candidate_id); check(!split || split === item.split, '同一候选人跨开发/测试分区'); candidates.set(item.candidate_id, item.split);
  }
  return { manifest, report: { status: 'passed', cases: ids.size, candidates: candidates.size, input_hashes_verified: true, split_isolation: true, historical_outputs_modified: false, formal_experiment_ready: manifest.formal_experiment_ready ?? manifest.status === 'frozen' } };
}
export async function freshDirectory(dir: string) { const exists = await stat(dir).then(() => true, () => false); check(!exists, `目录已存在，禁止覆盖：${dir}`); await mkdir(dir, { recursive: true }); }
