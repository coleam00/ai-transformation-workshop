/**
 * Dependency-free in-memory rate limiter.
 *
 * Uses a fixed-window counter per key. Keys are pruned once their window has
 * expired, and if the number of tracked keys would exceed `maxKeys`, the
 * oldest entry is evicted before inserting a new one. This keeps memory
 * bounded even when an attacker rotates identifiers (e.g. spoofed
 * `x-forwarded-for` headers) to try to create unlimited keys.
 *
 * This module must NOT have a "use server" directive: it exports plain
 * synchronous functions/objects, which is not allowed in server action
 * files (those may only export async functions).
 */

type WindowEntry = {
  count: number;
  windowStart: number;
};

export type RateLimiter = {
  /**
   * Returns `true` if `key` currently has remaining quota, WITHOUT consuming
   * it. Does not mutate state beyond opportunistic pruning of expired
   * windows (pruning never affects the allow/deny outcome for `key` itself).
   */
  check: (key: string, now?: number) => boolean;
  /**
   * Checks whether `key` is allowed to proceed and, if so, consumes one unit
   * of quota. Returns `true` when allowed (and consumed), `false` when
   * denied (nothing consumed).
   */
  consume: (key: string, now?: number) => boolean;
  /** Current number of tracked keys (for tests/diagnostics). */
  size: () => number;
  /** Clears all tracked state (for tests). */
  reset: () => void;
};

export type RateLimiterOptions = {
  /** Maximum number of allowed consumptions per window, per key. */
  limit: number;
  /** Window size in milliseconds. */
  windowMs: number;
  /** Maximum number of distinct keys tracked at once. Oldest is evicted. */
  maxKeys: number;
};

/**
 * Creates a bounded-memory fixed-window rate limiter.
 */
export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const { limit, windowMs, maxKeys } = options;
  // Map preserves insertion order; re-inserting a key (delete + set) moves it
  // to the end, giving us a simple LRU-ish eviction by "oldest touched".
  const entries = new Map<string, WindowEntry>();

  function pruneExpired(now: number): void {
    for (const [key, entry] of entries) {
      if (now - entry.windowStart >= windowMs) {
        entries.delete(key);
      }
    }
  }

  function evictOldestIfNeeded(): void {
    if (entries.size < maxKeys) {
      return;
    }
    const oldestKey = entries.keys().next().value;
    if (oldestKey !== undefined) {
      entries.delete(oldestKey);
    }
  }

  function check(key: string, now: number = Date.now()): boolean {
    pruneExpired(now);

    const existing = entries.get(key);
    if (existing && now - existing.windowStart < windowMs) {
      return existing.count < limit;
    }
    return true;
  }

  function consume(key: string, now: number = Date.now()): boolean {
    pruneExpired(now);

    const existing = entries.get(key);
    if (existing && now - existing.windowStart < windowMs) {
      if (existing.count >= limit) {
        return false;
      }
      existing.count += 1;
      // Move to the end so frequently-used keys aren't evicted first.
      entries.delete(key);
      entries.set(key, existing);
      return true;
    }

    evictOldestIfNeeded();
    entries.set(key, { count: 1, windowStart: now });
    return true;
  }

  function size(): number {
    return entries.size;
  }

  function reset(): void {
    entries.clear();
  }

  return { check, consume, size, reset };
}

const PER_CLIENT_LIMIT = 5;
const PER_CLIENT_WINDOW_MS = 10 * 60 * 1000;
const PER_CLIENT_MAX_KEYS = 10_000;

const GLOBAL_LIMIT = 30;
const GLOBAL_WINDOW_MS = 10 * 60 * 1000;
const GLOBAL_KEY = "__global__";

export const perClientPollCreationLimiter = createRateLimiter({
  limit: PER_CLIENT_LIMIT,
  windowMs: PER_CLIENT_WINDOW_MS,
  maxKeys: PER_CLIENT_MAX_KEYS,
});

export const globalPollCreationLimiter = createRateLimiter({
  limit: GLOBAL_LIMIT,
  windowMs: GLOBAL_WINDOW_MS,
  maxKeys: 1,
});

/**
 * Checks whether a new poll creation from `clientKey` is allowed under both
 * the per-client and global-app-wide limits. Quota is only consumed when
 * BOTH limiters allow the request; a denial from either limiter consumes
 * nothing from the other.
 */
export function checkPollCreationAllowed(clientKey: string, now: number = Date.now()): boolean {
  const clientHasQuota = perClientPollCreationLimiter.check(clientKey, now);
  const globalHasQuota = globalPollCreationLimiter.check(GLOBAL_KEY, now);

  if (!clientHasQuota || !globalHasQuota) {
    return false;
  }

  // Both limiters have room: consume from both. Each `consume` call here is
  // expected to succeed since we just confirmed quota via `check` using the
  // same `now`, and poll creation requests are handled sequentially within a
  // single server action invocation (no concurrent mutation between the
  // check and consume above).
  perClientPollCreationLimiter.consume(clientKey, now);
  globalPollCreationLimiter.consume(GLOBAL_KEY, now);
  return true;
}

/** Resets all poll-creation limiter state. For tests only. */
export function resetPollCreationLimiters(): void {
  perClientPollCreationLimiter.reset();
  globalPollCreationLimiter.reset();
}
