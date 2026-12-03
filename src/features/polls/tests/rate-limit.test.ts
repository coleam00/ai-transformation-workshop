import { beforeEach, describe, expect, it } from "bun:test";

import {
  checkPollCreationAllowed,
  createRateLimiter,
  globalPollCreationLimiter,
  perClientPollCreationLimiter,
  resetPollCreationLimiters,
} from "@/features/polls/rate-limit";

describe("createRateLimiter", () => {
  it("allows up to the limit within a window, then denies", () => {
    const limiter = createRateLimiter({ limit: 3, windowMs: 1000, maxKeys: 10 });
    const now = 0;

    expect(limiter.consume("a", now)).toBe(true);
    expect(limiter.consume("a", now)).toBe(true);
    expect(limiter.consume("a", now)).toBe(true);
    expect(limiter.consume("a", now)).toBe(false);
  });

  it("resets quota once the window has expired", () => {
    const limiter = createRateLimiter({ limit: 2, windowMs: 1000, maxKeys: 10 });

    expect(limiter.consume("a", 0)).toBe(true);
    expect(limiter.consume("a", 0)).toBe(true);
    expect(limiter.consume("a", 0)).toBe(false);

    // Still within window: still denied.
    expect(limiter.consume("a", 999)).toBe(false);

    // Window has elapsed: allowed again.
    expect(limiter.consume("a", 1000)).toBe(true);
  });

  it("tracks separate quota per key", () => {
    const limiter = createRateLimiter({ limit: 1, windowMs: 1000, maxKeys: 10 });

    expect(limiter.consume("a", 0)).toBe(true);
    expect(limiter.consume("b", 0)).toBe(true);
    expect(limiter.consume("a", 0)).toBe(false);
    expect(limiter.consume("b", 0)).toBe(false);
  });

  it("check() reports quota without consuming it", () => {
    const limiter = createRateLimiter({ limit: 1, windowMs: 1000, maxKeys: 10 });

    expect(limiter.check("a", 0)).toBe(true);
    expect(limiter.check("a", 0)).toBe(true);
    expect(limiter.consume("a", 0)).toBe(true);
    expect(limiter.check("a", 0)).toBe(false);
  });

  it("bounds memory by evicting the oldest key once maxKeys is reached", () => {
    const limiter = createRateLimiter({ limit: 5, windowMs: 1000, maxKeys: 3 });

    limiter.consume("a", 0);
    limiter.consume("b", 0);
    limiter.consume("c", 0);
    expect(limiter.size()).toBe(3);

    // Adding a 4th distinct key must evict the oldest ("a") rather than grow
    // unboundedly.
    limiter.consume("d", 0);
    expect(limiter.size()).toBeLessThanOrEqual(3);

    // "a"'s quota should have been reset by the eviction.
    expect(limiter.consume("a", 0)).toBe(true);
  });

  it("never exceeds maxKeys even with many distinct rotated keys", () => {
    const limiter = createRateLimiter({ limit: 1, windowMs: 1000, maxKeys: 5 });

    for (let i = 0; i < 1000; i++) {
      limiter.consume(`key-${i}`, 0);
      expect(limiter.size()).toBeLessThanOrEqual(5);
    }
  });

  it("prunes expired entries so size shrinks after windows elapse", () => {
    const limiter = createRateLimiter({ limit: 1, windowMs: 100, maxKeys: 10 });

    limiter.consume("a", 0);
    limiter.consume("b", 0);
    expect(limiter.size()).toBe(2);

    // Trigger pruning via a fresh consume() far past the window.
    limiter.consume("c", 1000);
    expect(limiter.size()).toBe(1);
  });
});

describe("checkPollCreationAllowed", () => {
  beforeEach(() => {
    resetPollCreationLimiters();
  });

  it("allows polls up to the per-client limit", () => {
    const now = 0;
    for (let i = 0; i < 5; i++) {
      expect(checkPollCreationAllowed("client-1", now)).toBe(true);
    }
    expect(checkPollCreationAllowed("client-1", now)).toBe(false);
  });

  it("denial does not consume quota from either limiter", () => {
    const now = 0;
    for (let i = 0; i < 5; i++) {
      checkPollCreationAllowed("client-1", now);
    }
    const perClientSizeBefore = perClientPollCreationLimiter.size();
    const globalCountBefore = globalPollCreationLimiter.check("__probe__", now);

    // client-1 is now over limit; this call must be denied and must not
    // consume any additional quota.
    expect(checkPollCreationAllowed("client-1", now)).toBe(false);
    expect(perClientPollCreationLimiter.size()).toBe(perClientSizeBefore);

    // Global limiter's remaining quota is unaffected by the denied attempt.
    expect(globalPollCreationLimiter.check("__probe__", now)).toBe(globalCountBefore);
  });

  it("enforces a global cap across many distinct client keys", () => {
    const now = 0;
    let allowedCount = 0;
    for (let i = 0; i < 100; i++) {
      if (checkPollCreationAllowed(`client-${i}`, now)) {
        allowedCount += 1;
      }
    }
    // Global limit is 30, so no more than 30 distinct-client creations can
    // succeed within the same window, even though each client has its own
    // per-client quota.
    expect(allowedCount).toBe(30);
  });

  it("allows new requests again once the window has elapsed", () => {
    for (let i = 0; i < 5; i++) {
      checkPollCreationAllowed("client-1", 0);
    }
    expect(checkPollCreationAllowed("client-1", 0)).toBe(false);

    const tenMinutesMs = 10 * 60 * 1000;
    expect(checkPollCreationAllowed("client-1", tenMinutesMs)).toBe(true);
  });
});
