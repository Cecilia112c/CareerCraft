import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { check } from '../errors.js';
import type { Services } from '../services/context.js';
declare module 'fastify' { interface FastifyRequest { userId: number } }
export type RouteSetup = (app: FastifyInstance, services: Services) => void;
export type Req = FastifyRequest<{ Params: Record<string, string>; Querystring: Record<string, string>; Body: any }>;
export const params = (req: FastifyRequest) => req.params as Record<string, string>;
export const query = (req: FastifyRequest) => req.query as Record<string, string>;
export function numeric(req: FastifyRequest, key = 'id') { const value = Number(params(req)[key]); check(Number.isSafeInteger(value) && value > 0, 'ID 无效', 422); return value; }
export const body = <T>(req: FastifyRequest, schema: z.ZodType<T, any, any>): T => schema.parse(req.body ?? {});
export const objectBody = (req: FastifyRequest) => body(req, z.record(z.unknown())) as Record<string, any>;
export async function upload(req: FastifyRequest, limit = 20 * 1024 * 1024) {
  let file: { filename: string; data: Buffer } | undefined;
  const fields: Record<string, string> = {};
  for await (const part of req.parts({ limits: { fileSize: limit, files: 1, fields: 8, parts: 9 } })) {
    if (part.type === 'file') { const data = await part.toBuffer(); check(!part.file.truncated && data.length > 0, '上传文件为空或过大', 400); file = { filename: part.filename.slice(0, 120), data }; }
    else fields[part.fieldname] = String(part.value);
  }
  check(file, '请选择上传文件', 400); return { ...file, fields };
}
