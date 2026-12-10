import { NextResponse } from 'next/server';
import type { AsyncRateLimiter, RateLimitResult, RateLimiter } from './rate-limit';
import { getPublicSiteUrl } from './supabase/config';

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

function rateLimitedResponse(result: RateLimitResult): NextResponse {
  return apiError(429, 'rate_limited', 'Too many requests. Please slow down.', undefined, {
    'Retry-After': String(result.retryAfterSeconds),
  });
}

export function enforceRateLimit(
  limiter: RateLimiter,
  request: Request,
): { response: NextResponse } | { result: RateLimitResult } {
  const result = limiter.check(clientKey(request));
  return result.allowed ? { result } : { response: rateLimitedResponse(result) };
}

export async function enforceDistributedRateLimit(
  limiter: AsyncRateLimiter,
  request: Request,
  scopeKey?: string,
): Promise<{ response: NextResponse } | { result: RateLimitResult }> {
  const key = scopeKey ? `${scopeKey}:${clientKey(request)}` : clientKey(request);
  const result = await limiter.check(key);
  return result.allowed ? { result } : { response: rateLimitedResponse(result) };
}

/**
 * Verifies same-origin for cookie-authenticated state-changing requests (defense in depth alongside
 * SameSite=Lax cookies). Rejects cross-site Fetch metadata and mismatched Origin/Referer headers.
 */
export function verifySameOrigin(request: Request): NextResponse | null {
  const secFetchSite = request.headers.get('sec-fetch-site');
  if (secFetchSite === 'cross-site') {
    return apiError(403, 'forbidden_origin', 'Cross-site requests are not allowed.');
  }

  let expectedOrigin: string;
  try {
    expectedOrigin = getPublicSiteUrl() ?? new URL(request.url).origin;
  } catch {
    expectedOrigin = new URL(request.url).origin;
  }

  const origin = request.headers.get('origin');
  if (origin) {
    try {
      if (new URL(origin).origin !== expectedOrigin) {
        return apiError(403, 'forbidden_origin', 'Request origin is not permitted.');
      }
    } catch {
      return apiError(403, 'forbidden_origin', 'Malformed request origin.');
    }
    return null;
  }

  const referer = request.headers.get('referer');
  if (referer) {
    try {
      if (new URL(referer).origin !== expectedOrigin) {
        return apiError(403, 'forbidden_origin', 'Request referer is not permitted.');
      }
    } catch {
      return apiError(403, 'forbidden_origin', 'Malformed request referer.');
    }
  }

  return null;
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
