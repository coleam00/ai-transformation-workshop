import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

import { env } from "@/core/config/env";
import { getLogger } from "@/core/logging";

const logger = getLogger("polls.voter-token-signing");

export const VOTER_TOKEN_COOKIE = "poll_voter_token";
export const VOTER_TOKEN_MAX_AGE_SECONDS = 60 * 60 * 24 * 365; // 1 year

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Max length a legitimately issued token can have: 36 (uuid) + 1 (".") + 43
// (base64url-encoded 32-byte HMAC-SHA256 digest, no padding) = 80 characters.
// Anything longer is rejected outright, well within CastVoteSchema's 128 cap.
const MAX_TOKEN_LENGTH = 128;

// Symbol keyed on globalThis so the fallback secret survives hot-reload in
// dev (module re-evaluation) but is still process-wide and never persisted.
const FALLBACK_SECRET_KEY = Symbol.for("polls.voter-token-signing.fallback-secret");

let warnedAboutFallbackSecret = false;

function getFallbackSecret(): Buffer {
  const globalWithSecret = globalThis as typeof globalThis & {
    [FALLBACK_SECRET_KEY]?: Buffer;
  };

  let secret = globalWithSecret[FALLBACK_SECRET_KEY];
  if (!secret) {
    secret = randomBytes(32);
    globalWithSecret[FALLBACK_SECRET_KEY] = secret;
  }

  if (!warnedAboutFallbackSecret) {
    warnedAboutFallbackSecret = true;
    logger.warn(
      {},
      "voter_token.using_ephemeral_secret: VOTER_TOKEN_SECRET is not set; voter tokens are " +
        "signed with a random in-memory secret that will not survive a restart and is not " +
        "shared across multiple instances. Set VOTER_TOKEN_SECRET in production.",
    );
  }

  return secret;
}

function getSecret(): Buffer | string {
  return env.VOTER_TOKEN_SECRET.length > 0 ? env.VOTER_TOKEN_SECRET : getFallbackSecret();
}

function sign(id: string): string {
  return createHmac("sha256", getSecret()).update(id).digest("base64url");
}

/**
 * Mint a brand-new, signed voter token. The returned string is
 * `${uuid}.${signature}` where `signature` is an HMAC-SHA256 of the uuid,
 * base64url-encoded. This should only be called when we intend to issue a
 * fresh voting identity (e.g. from the proxy on first GET of a poll page) —
 * never from the vote-casting path itself.
 */
export function issueVoterToken(): string {
  const id = randomUUID();
  return `${id}.${sign(id)}`;
}

/**
 * Validate a possibly-forged/absent voter token cookie value. Returns the
 * token unchanged if it is well-formed and its signature matches, otherwise
 * `undefined`. Never mints a new token.
 */
export function verifyVoterToken(value: string | undefined | null): string | undefined {
  if (!value || typeof value !== "string") {
    return undefined;
  }
  if (value.length > MAX_TOKEN_LENGTH) {
    return undefined;
  }

  const parts = value.split(".");
  if (parts.length !== 2) {
    return undefined;
  }

  const [id, signature] = parts;
  if (!id || !signature || !UUID_PATTERN.test(id)) {
    return undefined;
  }

  const expected = Buffer.from(sign(id));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length) {
    return undefined;
  }
  if (!timingSafeEqual(expected, actual)) {
    return undefined;
  }

  return value;
}
