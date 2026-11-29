import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import dotenv from 'dotenv';

// Works both from src and the compiled dist/backend/src tree.
const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = process.env.CAREERCRAFT_ROOT || (here.includes(`${path.sep}dist${path.sep}`) ? path.resolve(here, '../../../..') : path.resolve(here, '../..'));
dotenv.config({ path: path.join(ROOT, '.env'), quiet: true } as dotenv.DotenvConfigOptions);
export const DATA_DIR = process.env.CAREERCRAFT_DATA_DIR || path.join(ROOT, 'backend/data');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
export const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
for (const folder of [DATA_DIR, UPLOAD_DIR]) mkdirSync(folder, { recursive: true });
export const now = () => new Date().toISOString();
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
