import { type NextRequest, NextResponse } from "next/server";

import {
  issueVoterToken,
  VOTER_TOKEN_COOKIE,
  VOTER_TOKEN_MAX_AGE_SECONDS,
  verifyVoterToken,
} from "@/features/polls/voter-token-signing";

/**
 * Issues a signed voter identity cookie on safe (GET/HEAD) requests to poll
 * pages when the caller doesn't already have a valid one. This is the only
 * place a voter token is ever minted — the vote-casting server action
 * (castVoteAction) only ever reads an existing token and refuses to vote
 * when one is absent, so an anonymous request can never buy itself a fresh
 * identity on the write path.
 */
export function proxy(request: NextRequest): NextResponse {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return NextResponse.next();
  }

  const existing = verifyVoterToken(request.cookies.get(VOTER_TOKEN_COOKIE)?.value);
  if (existing) {
    return NextResponse.next();
  }

  const response = NextResponse.next();
  response.cookies.set(VOTER_TOKEN_COOKIE, issueVoterToken(), {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: VOTER_TOKEN_MAX_AGE_SECONDS,
    secure: process.env.NODE_ENV === "production",
  });
  return response;
}

export const config = {
  matcher: ["/poll/:path*"],
};
