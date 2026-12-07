import { NextResponse } from 'next/server';
import type { RateLimiter, RateLimitResult } from './rate-limit';

export interface ApiErrorBody {
  readonly error: { readonly code: string; readonly message: string; readonly details?: unknown };
}

export function json<T>(data: T, init: ResponseInit & { cache?: string } = {}): NextResponse {
  const { cache = 'no-store', ...rest } = init;
  const headers = new Headers(rest.headers);
  headers.set('Cache-Control', cache);
  return NextResponse.json(data, { ...rest, headers });
}

export function apiError(
  status: number,
  code: string,
  message: string,
  details?: unknown,
  headers?: HeadersInit,
): NextResponse {
  const body: ApiErrorBody = {
    error: { code, message, ...(details === undefined ? {} : { details }) },
  };
  return json(body, { status, headers });
}

/** Best-effort client identifier for rate limiting (first hop of x-forwarded-for on Vercel). */
export function clientKey(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  const real = request.headers.get('x-real-ip')?.trim();
  return (forwarded || real || 'anonymous').slice(0, 64);
}

export function enforceRateLimit(
  limiter: RateLimiter,
  request: Request,
): { response: NextResponse } | { result: RateLimitResult } {
  const result = limiter.check(clientKey(request));
  if (result.allowed) return { result };
  return {
    response: apiError(429, 'rate_limited', 'Too many requests. Please slow down.', undefined, {
      'Retry-After': String(result.retryAfterSeconds),
    }),
  };
}

export class PayloadTooLargeError extends Error {}
export class InvalidJsonError extends Error {}

/** Reads a JSON body with a hard byte cap, before parsing. */
export async function readJson(request: Request, maxBytes: number): Promise<unknown> {
  const declared = Number(request.headers.get('content-length') ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) throw new PayloadTooLargeError();

  const reader = request.body?.getReader();
  if (!reader) throw new InvalidJsonError();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new PayloadTooLargeError();
    }
    chunks.push(value);
  }
  const text = new TextDecoder().decode(Buffer.concat(chunks));
  try {
    return JSON.parse(text);
  } catch {
    throw new InvalidJsonError();
  }
}

export function isJsonContentType(request: Request): boolean {
  return (request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json');
}
