import { isSupabaseConfigured } from './supabase/config';
import { createSupabaseServerClient } from './supabase/server';

export interface RateLimitResult {
  readonly allowed: boolean;
  readonly remaining: number;
  /** Seconds until the window resets. */
  readonly retryAfterSeconds: number;
}

export interface AsyncRateLimiter {
  check(key: string): Promise<RateLimitResult>;
}

interface Bucket {
  count: number;
  resetAt: number;
}

/**
 * Fixed-window, in-memory rate limiter.
 *
 * Used in local development/tests and as a graceful fallback if a distributed backend is
 * transiently unreachable. Production deployments should configure Upstash Redis, Supabase RPC,
 * or Vercel Firewall rate limiting for cross-instance enforcement.
 */
export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly maxKeys = 5000,
  ) {}

  check(key: string, now: number = Date.now()): RateLimitResult {
    this.prune(now);
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
      return {
        allowed: true,
        remaining: this.limit - 1,
        retryAfterSeconds: Math.ceil(this.windowMs / 1000),
      };
    }
    bucket.count += 1;
    const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    return {
      allowed: bucket.count <= this.limit,
      remaining: Math.max(0, this.limit - bucket.count),
      retryAfterSeconds,
    };
  }

  /** Drops expired buckets, and the oldest ones if the map would grow without bound. */
  private prune(now: number): void {
    if (this.buckets.size < this.maxKeys) return;
    for (const [k, b] of this.buckets) if (b.resetAt <= now) this.buckets.delete(k);
    while (this.buckets.size >= this.maxKeys) {
      const oldest = this.buckets.keys().next().value;
      if (oldest === undefined) break;
      this.buckets.delete(oldest);
    }
  }
}

export interface DistributedLimiterOptions {
  readonly prefix: string;
  readonly limit: number;
  readonly windowMs: number;
  readonly fetchImpl?: typeof fetch;
}

async function checkUpstashFixedWindow(
  redisUrl: string,
  redisToken: string,
  bucketKey: string,
  limit: number,
  windowSeconds: number,
  fetchImpl: typeof fetch,
): Promise<RateLimitResult> {
  const windowBucket = Math.floor(Date.now() / (windowSeconds * 1000));
  const fullKey = `rl:${bucketKey}:${windowBucket}`;
  const endpoint = `${redisUrl.replace(/\/+$/, '')}/pipeline`;
  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${redisToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify([
      ['INCR', fullKey],
      ['EXPIRE', fullKey, String(windowSeconds), 'NX'],
    ]),
    signal: AbortSignal.timeout(1500),
  });
  if (!response.ok) {
    throw new Error(`Upstash HTTP ${response.status}`);
  }
  const payload = (await response.json()) as { result?: unknown }[];
  const count = Number(payload[0]?.result);
  if (!Number.isFinite(count) || count < 1) {
    throw new Error('Unexpected Upstash rate-limit response');
  }
  const elapsedInWindow = Math.floor(Date.now() / 1000) % windowSeconds;
  const retryAfterSeconds = Math.max(1, windowSeconds - elapsedInWindow);
  return {
    allowed: count <= limit,
    remaining: Math.max(0, limit - count),
    retryAfterSeconds,
  };
}

/**
 * Creates a rate limiter that uses Upstash Redis REST or Supabase Postgres RPC when configured,
 * falling back cleanly to the bounded in-memory limiter if no distributed store is configured.
 */
export function createDistributedRateLimiter(options: DistributedLimiterOptions): AsyncRateLimiter {
  const memory = new RateLimiter(options.limit, options.windowMs);
  const windowSeconds = Math.max(1, Math.ceil(options.windowMs / 1000));

  return {
    async check(key: string): Promise<RateLimitResult> {
      const sanitizedKey = `${options.prefix}:${key}`.slice(0, 128);
      const backend = process.env.RATE_LIMIT_BACKEND ?? 'memory';
      const upstashUrl = process.env.UPSTASH_REDIS_REST_URL;
      const upstashToken = process.env.UPSTASH_REDIS_REST_TOKEN;

      if (
        (backend === 'upstash' || (backend !== 'memory' && upstashUrl && upstashToken)) &&
        upstashUrl &&
        upstashToken
      ) {
        try {
          return await checkUpstashFixedWindow(
            upstashUrl,
            upstashToken,
            sanitizedKey,
            options.limit,
            windowSeconds,
            options.fetchImpl ?? fetch,
          );
        } catch (error) {
          console.warn(
            JSON.stringify({
              event: 'rate_limit_backend_fallback',
              backend: 'upstash',
              errorType: error instanceof Error ? error.name : 'UnknownError',
            }),
          );
          return memory.check(sanitizedKey);
        }
      }

      if (backend === 'supabase' && isSupabaseConfigured()) {
        try {
          const supabase = await createSupabaseServerClient();
          const { data, error } = await supabase.rpc('consume_rate_limit', {
            p_bucket_key: sanitizedKey,
            p_limit: options.limit,
            p_window_seconds: windowSeconds,
          });
          const row = Array.isArray(data) ? data[0] : data;
          if (!error && row && typeof row.allowed === 'boolean') {
            return {
              allowed: row.allowed,
              remaining: Number(row.remaining ?? 0),
              retryAfterSeconds: Math.max(1, Number(row.retry_after_seconds ?? windowSeconds)),
            };
          }
        } catch (error) {
          console.warn(
            JSON.stringify({
              event: 'rate_limit_backend_fallback',
              backend: 'supabase',
              errorType: error instanceof Error ? error.name : 'UnknownError',
            }),
          );
        }
      }

      return memory.check(sanitizedKey);
    },
  };
}
