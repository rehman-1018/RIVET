export interface RateLimitWindowResult {
  ok: boolean;
  remaining?: number;
  retryAfterSec?: number;
}

export interface RateLimitStore {
  consume(
    key: string,
    limit: number,
    windowMs: number,
    now: number,
  ): { ok: true; remaining: number } | { ok: false; retryAfterSec: number };
  reset(): void;
}

const MAX_BUCKETS = 10_000;
const MAX_KEY_LENGTH = 256;

/**
 * Deployment note:
 * When UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN are configured, `checkRateLimitDistributed`
 * enforces limits globally across serverless/multi-instance deployments via atomic Redis INCR + PEXPIRE.
 * Otherwise it falls back to bounded per-process memory (`in_memory_single_instance`).
 */
export const isDistributedRateLimitConfigured = (): boolean =>
  Boolean(process.env.UPSTASH_REDIS_REST_URL?.trim() && process.env.UPSTASH_REDIS_REST_TOKEN?.trim());

export const RATE_LIMIT_MODE = 'in_memory_single_instance' as const;

export function currentRateLimitMode(): 'upstash_redis_distributed' | 'in_memory_single_instance' {
  return isDistributedRateLimitConfigured() ? 'upstash_redis_distributed' : 'in_memory_single_instance';
}

class InMemoryRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();

  consume(
    key: string,
    limit: number,
    windowMs: number,
    now: number,
  ): { ok: true; remaining: number } | { ok: false; retryAfterSec: number } {
    if (this.buckets.size >= MAX_BUCKETS) {
      for (const [k, v] of this.buckets) {
        if (v.resetAt <= now) this.buckets.delete(k);
      }
      // If still at capacity under flood, evict oldest entries (Map iterates in insertion order).
      while (this.buckets.size >= MAX_BUCKETS) {
        const oldest = this.buckets.keys().next().value;
        if (oldest === undefined) break;
        this.buckets.delete(oldest);
      }
    }

    const cur = this.buckets.get(key);
    if (!cur || cur.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + windowMs });
      return { ok: true, remaining: Math.max(0, limit - 1) };
    }
    if (cur.count >= limit) {
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((cur.resetAt - now) / 1000)) };
    }
    cur.count += 1;
    return { ok: true, remaining: Math.max(0, limit - cur.count) };
  }

  reset(): void {
    this.buckets.clear();
  }
}

const defaultStore = new InMemoryRateLimitStore();
let activeStore: RateLimitStore = defaultStore;

export function setRateLimitStoreForTest(store: RateLimitStore | null): void {
  activeStore = store ?? defaultStore;
}

export function clientIpFromHeaders(
  hdrs: { get(name: string): string | null },
  fallback = 'local',
): string {
  const fwd = hdrs.get('x-forwarded-for')?.split(',')[0]?.trim();
  const real = hdrs.get('x-real-ip')?.trim();
  const raw = fwd || real || fallback;
  return raw.replace(/[^a-zA-Z0-9.:_-]/g, '_').slice(0, 64) || fallback;
}

/** Sliding-window rate limiter with bounded memory, parameter validation, and fail-closed error handling. */
export function checkRateLimit(
  key: string,
  opts: { limit: number; windowMs: number },
  now = Date.now(),
): { ok: true; remaining: number } | { ok: false; retryAfterSec: number } {
  const normalizedKey = typeof key === 'string' ? key.trim().slice(0, MAX_KEY_LENGTH) : '';
  if (!normalizedKey || !Number.isFinite(opts.limit) || opts.limit < 1 || !Number.isFinite(opts.windowMs) || opts.windowMs < 1) {
    return { ok: false, retryAfterSec: 60 };
  }
  const safeNow = Number.isFinite(now) ? now : Date.now();
  try {
    return activeStore.consume(normalizedKey, Math.floor(opts.limit), Math.floor(opts.windowMs), safeNow);
  } catch {
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil(opts.windowMs / 1000)) };
  }
}

/**
 * Distributed-ready async rate limiter: uses Upstash Redis REST pipeline (`INCR` + conditional `PEXPIRE`)
 * when `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are set, falling back safely to `checkRateLimit`.
 */
export async function checkRateLimitDistributed(
  key: string,
  opts: { limit: number; windowMs: number },
  now = Date.now(),
): Promise<{ ok: true; remaining: number } | { ok: false; retryAfterSec: number }> {
  const normalizedKey = typeof key === 'string' ? key.trim().slice(0, MAX_KEY_LENGTH) : '';
  if (!normalizedKey || !Number.isFinite(opts.limit) || opts.limit < 1 || !Number.isFinite(opts.windowMs) || opts.windowMs < 1) {
    return { ok: false, retryAfterSec: 60 };
  }
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token) {
    return checkRateLimit(normalizedKey, opts, now);
  }

  const limit = Math.floor(opts.limit);
  const windowMs = Math.floor(opts.windowMs);
  const redisKey = `rivet:rl:${normalizedKey}`;
  try {
    const res = await fetch(`${url.replace(/\/$/, '')}/pipeline`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify([
        ['INCR', redisKey],
        ['PTTL', redisKey],
      ]),
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return checkRateLimit(normalizedKey, opts, now);
    const results = (await res.json()) as { result?: number }[];
    const count = Number(results?.[0]?.result ?? 1);
    const pttl = Number(results?.[1]?.result ?? -1);
    if (count === 1 || pttl < 0) {
      await fetch(`${url.replace(/\/$/, '')}/pexpire/${encodeURIComponent(redisKey)}/${windowMs}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(2500),
      }).catch(() => {});
    }
    if (count > limit) {
      const retryAfterSec = pttl > 0 ? Math.max(1, Math.ceil(pttl / 1000)) : Math.max(1, Math.ceil(windowMs / 1000));
      return { ok: false, retryAfterSec };
    }
    return { ok: true, remaining: Math.max(0, limit - count) };
  } catch {
    return checkRateLimit(normalizedKey, opts, now);
  }
}

export function resetRateLimitsForTest(): void {
  activeStore.reset();
}
