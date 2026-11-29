import path from 'node:path';
import { readFile, writeFile, mkdir, unlink } from 'node:fs/promises';
import { unzipSync, strFromU8 } from 'fflate';
import { check } from '../errors.js';
import { UPLOAD_DIR } from '../config.js';
export function redact(text: string): string { return text.replace(/(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{20,})/g, '[REDACTED]').replace(/((?:api[_-]?key|secret|password|token)\s*[:=]\s*["']?)[^\s"'<>]{8,}/gi, '$1[REDACTED]'); }
export const chunks = (text: string, size = 5000) => { const out: string[] = []; for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size)); return out.slice(0, 100); };
export async function pdfText(data: Uint8Array): Promise<string> {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await getDocument({ data: Uint8Array.from(data), isEvalSupported: false, useSystemFonts: true }).promise;
  try {
    check(document.numPages <= 100, 'PDF 页数超过 100 页');
    const pages: string[] = [];
    for (let p = 1; p <= document.numPages; p++) {
      const content = await (await document.getPage(p)).getTextContent();
      const lines = new Map<number, { x: number; text: string }[]>();
      for (const item of content.items as any[]) {
        if (!item.str) continue;
        const y = Math.round(item.transform[5] / 3) * 3;
        lines.set(y, [...(lines.get(y) || []), { x: item.transform[4], text: item.str }]);
      }
      pages.push([...lines].sort(([a], [b]) => b - a).map(([, items]) => items.sort((a, b) => a.x - b.x).map(i => i.text).join(' ').trim()).join('\n'));
    }
    return pages.join('\n\n').slice(0, 500000);
  } finally { await document.destroy(); }
}
const blocked = /(^|\/)(\.git|node_modules|\.venv|venv|dist|build|__pycache__|\.env(?:\..*)?|id_rsa|credentials)(\/|$)|\.(pem|key|pfx)$/i;
export function zipText(data: Uint8Array, docx = false) {
  let total = 0, count = 0;
  const files = unzipSync(data, { filter(entry) {
    const name = entry.name.replaceAll('\\', '/');
    check(!name.startsWith('/') && !/^[a-z]:/i.test(name) && !name.split('/').includes('..'), '压缩包含非法路径');
    if (blocked.test(name) || name.endsWith('/')) return false;
    if (docx && name !== 'word/document.xml') return false;
    if (!docx && !/\.(md|txt|ts|tsx|js|jsx|json|py|go|rs|java|toml|ya?ml|sql|html|css)$/i.test(name)) return false;
    total += entry.originalSize; count++;
    check(entry.originalSize <= 5 * 1024 * 1024 && total <= 20 * 1024 * 1024 && count <= 300, '压缩包展开内容过大');
    return true;
  } });
  return Object.entries(files).map(([name, bytes]) => {
    const raw = strFromU8(bytes);
    const body = docx ? raw.replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, '').replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>') : raw;
    return `${docx ? '' : `文件：${name}\n`}${body}`;
  }).join('\n\n').slice(0, 500000);
}
export async function readMaterial(data: Uint8Array, extension: string) {
  if (extension === '.pdf') { check(Buffer.from(data).subarray(0, 4).toString() === '%PDF', 'PDF 文件无效'); return pdfText(data); }
  if (extension === '.zip' || extension === '.docx') return zipText(data, extension === '.docx');
  check(['.txt', '.md'].includes(extension), '不支持的文件类型'); return Buffer.from(data).toString('utf8');
}
export function ownedPath(user: number, file: string, uploadDir: string) {
  const root = path.resolve(uploadDir, String(user)), target = path.resolve(file);
  check(target.startsWith(root + path.sep), '文件路径不属于当前用户', 403); return target;
}
export async function saveFile(user: number, folder: string, name: string, data: Uint8Array, uploadDir: string) {
  const directory = path.join(uploadDir, String(user), folder); await mkdir(directory, { recursive: true });
  const file = ownedPath(user, path.join(directory, name), uploadDir); await writeFile(file, data); return file;
}
export async function deleteFile(user: number, file: string, uploadDir: string) { if (!file) return; await unlink(ownedPath(user, file, uploadDir)).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'ENOENT') throw e; }); }
export async function readOwnedFile(user: number, file: string, uploadDir: string) { return readFile(ownedPath(user, file, uploadDir)); }
export function githubParts(raw: string) {
  const match = raw.match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)(?:\/)?$/i); check(match, '请输入公开 GitHub 仓库地址');
  return [match[1], match[2].replace(/\.git$/, '')];
}
export async function githubOverview(raw: string, signal: AbortSignal) {
  const [owner, repo] = githubParts(raw), base = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const get = async (suffix: string) => {
    const response = await fetch(base + suffix, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'CareerCraft' }, signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]), redirect: 'error' });
    check(response.ok, `GitHub 返回 ${response.status}`, 502); return response.json() as Promise<any>;
  };
  const info = await get(''); check(!info.private, '只支持公开仓库');
  const readme = await get('/readme').catch(() => null), languages = await get('/languages');
  return `仓库：${owner}/${repo}\n说明：${info.description || ''}\n语言：${Object.keys(languages).join(', ')}\nREADME：\n${readme?.content ? Buffer.from(readme.content, 'base64').toString('utf8').slice(0, 100000) : ''}`;
}
