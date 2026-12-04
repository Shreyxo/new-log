/**
 * Shared Upstash Redis rate limiter for serverless production deployments.
 *
 * Limitations of the in-memory Map fallback on Vercel:
 * - Vercel Serverless Functions execute across isolated ephemeral instances.
 * - An in-memory Map is local to a single instance and resets on cold starts,
 *   so it cannot enforce global brute-force limits across concurrent requests.
 *
 * Therefore, production deployments MUST configure UPSTASH_REDIS_REST_URL and
 * UPSTASH_REDIS_REST_TOKEN. When `sensitive: true` is set on authentication
 * endpoints in production (NODE_ENV === "production" and VERCEL_ENV !== "preview"),
 * missing or unreachable distributed rate limiting fails closed (ok: false) rather
 * than silently degrading to per-instance memory.
 */

import { createHash } from "node:crypto";

type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();

export type RateLimitResult = {
  ok: boolean;
  remaining: number;
  retryAfterMs: number;
  unavailable?: boolean;
};

export type RateLimitOptions = {
  /**
   * Mark true on sensitive authentication endpoints (login, signup, password reset,
   * verification). In production (non-preview), missing/unavailable Upstash Redis
   * fails closed instead of falling back to per-instance memory.
   */
  sensitive?: boolean;
};

function isProductionDistributedRequired(options?: RateLimitOptions): boolean {
  return Boolean(
    options?.sensitive &&
      process.env.NODE_ENV === "production" &&
      process.env.VERCEL_ENV !== "preview",
  );
}

function localRateLimit(key: string, limit: number, windowMs: number): RateLimitResult {
  const now = Date.now();
  const existing = buckets.get(key);

  if (!existing || existing.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true, remaining: limit - 1, retryAfterMs: 0 };
  }

  if (existing.count >= limit) {
    return { ok: false, remaining: 0, retryAfterMs: existing.resetAt - now };
  }

  existing.count += 1;
  return { ok: true, remaining: limit - existing.count, retryAfterMs: 0 };
}

export async function rateLimit(
  key: string,
  limit: number,
  windowMs: number,
  options?: RateLimitOptions,
): Promise<RateLimitResult> {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  const failClosed = isProductionDistributedRequired(options);

  if (url && token) {
    try {
      const now = Date.now();
      const windowId = Math.floor(now / windowMs);
      const subject = createHash("sha256").update(key).digest("hex");
      const redisKey = `be-logbook:auth:${limit}:${windowMs}:${windowId}:${subject}`;
      const script = [
        "local count = redis.call('INCR', KEYS[1])",
        "if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end",
        "return count",
      ].join("\n");
      const response = await fetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(["EVAL", script, "1", redisKey, String(windowMs)]),
        cache: "no-store",
      });
      if (!response.ok) throw new Error(`Upstash returned HTTP ${response.status}`);
      const result = (await response.json()) as { result?: unknown };
      const count = Number(result.result);
      if (!Number.isFinite(count)) throw new Error("Upstash returned an invalid rate-limit count");
      return {
        ok: count <= limit,
        remaining: Math.max(0, limit - count),
        retryAfterMs: count <= limit ? 0 : (windowId + 1) * windowMs - now,
      };
    } catch (error) {
      if (failClosed) {
        console.error("[RATE_LIMIT] Distributed Upstash limiter failed for sensitive auth endpoint; failing closed:", error);
        return { ok: false, remaining: 0, retryAfterMs: 60_000, unavailable: true };
      }
      console.warn("Shared Upstash rate limiter unavailable; falling back to local limiter:", error);
      return localRateLimit(key, limit, windowMs);
    }
  }

  if (failClosed) {
    console.error(
      "[RATE_LIMIT] Missing UPSTASH_REDIS_REST_URL or UPSTASH_REDIS_REST_TOKEN in production for sensitive auth endpoint; failing closed.",
    );
    return { ok: false, remaining: 0, retryAfterMs: 60_000, unavailable: true };
  }

  return localRateLimit(key, limit, windowMs);
}

/** Test/maintenance helper. */
export function resetRateLimits(): void {
  buckets.clear();
}

/** Common windows used by the auth endpoints. */
export const RATE_LIMITS = {
  signup: { limit: 10, windowMs: 10 * 60 * 1000 },
  login: { limit: 15, windowMs: 5 * 60 * 1000 },
  passwordReset: { limit: 5, windowMs: 15 * 60 * 1000 },
  resendVerification: { limit: 3, windowMs: 15 * 60 * 1000 },
} as const;
