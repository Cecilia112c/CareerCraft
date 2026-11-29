export class HttpError extends Error {
  constructor(public statusCode: number, message: string) { super(message); }
}
export function check(condition: unknown, message: string, status = 422): asserts condition {
  if (!condition) throw new HttpError(status, message);
}
export const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
