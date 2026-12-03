import { cookies } from "next/headers";

import { VOTER_TOKEN_COOKIE, verifyVoterToken } from "@/features/polls/voter-token-signing";

/**
 * Read the caller's voter identity token, if any, without ever minting a
 * new one. A missing or invalid cookie yields `undefined`. Issuing fresh
 * tokens is handled exclusively by the proxy (see src/proxy.ts) on GET
 * requests, so this function is safe to call from the vote-casting path
 * without accidentally granting an anonymous caller a free new identity.
 */
export async function getVoterToken(): Promise<string | undefined> {
  const store = await cookies();
  return verifyVoterToken(store.get(VOTER_TOKEN_COOKIE)?.value);
}
