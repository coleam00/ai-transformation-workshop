import { describe, expect, it } from "bun:test";
import { randomUUID } from "node:crypto";

import { issueVoterToken, verifyVoterToken } from "@/features/polls/voter-token-signing";

describe("voter-token-signing", () => {
  it("verifies a freshly issued token", () => {
    const token = issueVoterToken();
    expect(verifyVoterToken(token)).toBe(token);
  });

  it("rejects an unsigned, plain random UUID", () => {
    expect(verifyVoterToken(randomUUID())).toBeUndefined();
  });

  it("rejects a token with a tampered signature", () => {
    const token = issueVoterToken();
    const [id, signature] = token.split(".");
    const tamperedSignature = `${signature?.slice(0, -1)}${signature?.at(-1) === "A" ? "B" : "A"}`;
    expect(verifyVoterToken(`${id}.${tamperedSignature}`)).toBeUndefined();
  });

  it("rejects a token with a different id but a reused valid signature", () => {
    const tokenA = issueVoterToken();
    const [, signatureA] = tokenA.split(".");
    const otherId = randomUUID();
    expect(verifyVoterToken(`${otherId}.${signatureA}`)).toBeUndefined();
  });

  it("rejects undefined", () => {
    expect(verifyVoterToken(undefined)).toBeUndefined();
  });

  it("rejects null", () => {
    expect(verifyVoterToken(null)).toBeUndefined();
  });

  it("rejects an empty string", () => {
    expect(verifyVoterToken("")).toBeUndefined();
  });

  it("rejects a malformed token with no separator", () => {
    expect(verifyVoterToken("not-a-valid-token")).toBeUndefined();
  });

  it("rejects a malformed token with too many separators", () => {
    const token = issueVoterToken();
    expect(verifyVoterToken(`${token}.extra`)).toBeUndefined();
  });

  it("rejects a token that is too long", () => {
    const tooLong = `${"a".repeat(100)}.${"b".repeat(50)}`;
    expect(verifyVoterToken(tooLong)).toBeUndefined();
  });

  it("rejects a token whose id segment is not a valid UUID", () => {
    const token = issueVoterToken();
    const [, signature] = token.split(".");
    expect(verifyVoterToken(`not-a-uuid.${signature}`)).toBeUndefined();
  });

  it("issues tokens that are unique across calls", () => {
    const tokenA = issueVoterToken();
    const tokenB = issueVoterToken();
    expect(tokenA).not.toBe(tokenB);
  });
});
