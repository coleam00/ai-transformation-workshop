import { randomUUID } from "node:crypto";

import { cookies } from "next/headers";

import { issueVoterToken, isVoterTokenIssued } from "./service";

const COOKIE_NAME = "poll_voter_token";
const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

// Matches a standard UUID (any version). The cookie value must look like a
// token this server would have minted before we trust it further.
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isWellFormedToken(value: string | undefined): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

/**
 * Returns the caller's voter token, minting and registering a new one if the
 * existing cookie is missing, malformed, or was never issued by this server
 * (i.e. an attacker-chosen value). Only ever call this from a context that
 * can set cookies (Server Actions / Route Handlers), not plain Server
 * Components.
 */
export async function getOrCreateVoterToken(): Promise<string> {
  const store = await cookies();
  const existing = store.get(COOKIE_NAME)?.value;
  if (isWellFormedToken(existing) && isVoterTokenIssued(existing)) {
    return existing;
  }

  const token = randomUUID();
  issueVoterToken(token);
  store.set(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: ONE_YEAR_SECONDS,
  });
  return token;
}

/**
 * Returns the caller's voter token only if it is well-formed and was issued
 * by this server; otherwise undefined. Safe to call from Server Components,
 * which cannot set cookies, so this never mints a new token.
 */
export async function getVoterToken(): Promise<string | undefined> {
  const store = await cookies();
  const existing = store.get(COOKIE_NAME)?.value;
  if (isWellFormedToken(existing) && isVoterTokenIssued(existing)) {
    return existing;
  }
  return undefined;
}
