import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, it, mock } from "bun:test";
import { drizzle } from "drizzle-orm/bun-sqlite";

import { ensureSecurityConstraints } from "@/core/database/constraints";
import * as schema from "@/core/database/schema";

/**
 * These tests exercise the anti-ballot-stuffing fix end-to-end against a
 * real, in-memory `bun:sqlite` database:
 *
 *  - a voter token must be registered by the server (`registerVoterToken`)
 *    before it is accepted for voting (`isVoterTokenIssued` /
 *    `InvalidVoterTokenError`);
 *  - the `votes_poll_voter_unique` DB-level unique index prevents a second
 *    vote row for the same (pollId, voterToken), even if application checks
 *    are bypassed by calling the repository directly;
 *  - the service layer surfaces `DuplicateVoteError` for repeat votes;
 *  - distinct, properly issued tokens can each vote once.
 *
 * The production code (`src/core/database/client.ts`) opens a
 * `better-sqlite3` connection at import time, and `better-sqlite3`'s native
 * binding is not supported under Bun. So this suite replaces
 * `@/core/database/client` with a `bun:sqlite` + `drizzle-orm/bun-sqlite`
 * backed implementation via `mock.module`, *before* dynamically importing
 * the repository/service modules that depend on it. The database schema is
 * created with raw SQL mirroring `src/core/database/schema.ts`, and the real
 * `ensureSecurityConstraints` (from `src/core/database/constraints.ts`) is
 * used to create the `voter_tokens` table and the `votes_poll_voter_unique`
 * unique index, so the security-critical bootstrap logic under test is the
 * genuine production implementation, not a reimplementation.
 *
 * No other test file in this project imports `@/core/database/client` (only
 * `src/features/polls/repository.ts` does, transitively), so this
 * process-wide `mock.module` call does not affect other suites.
 */

const bunDb = new Database(":memory:");
bunDb.exec("PRAGMA foreign_keys = ON");

bunDb.exec(`
  CREATE TABLE polls (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
  );
`);
bunDb.exec(`
  CREATE TABLE poll_options (
    id TEXT PRIMARY KEY,
    poll_id TEXT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0
  );
`);
bunDb.exec(`
  CREATE TABLE votes (
    id TEXT PRIMARY KEY,
    poll_id TEXT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
    option_id TEXT NOT NULL REFERENCES poll_options(id) ON DELETE CASCADE,
    voter_token TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
  );
`);

// Real production bootstrap: creates voter_tokens and the
// votes_poll_voter_unique unique index (votes already exists above).
ensureSecurityConstraints(bunDb);

const testDb = drizzle(bunDb, { schema });

mock.module("@/core/database/client", () => ({
  db: testDb,
  ensureSecurityConstraints,
}));

describe("voting anti-ballot-stuffing", () => {
  let repository: typeof import("../repository");
  let service: typeof import("../service");
  let errors: typeof import("../errors");

  beforeAll(async () => {
    repository = await import("../repository");
    service = await import("../service");
    errors = await import("../errors");
  });

  afterAll(() => {
    bunDb.close();
  });

  function seedPoll(): { pollId: string; optionId: string } {
    const pollId = crypto.randomUUID();
    const optionId = crypto.randomUUID();
    bunDb.prepare("INSERT INTO polls (id, title) VALUES (?, ?)").run(pollId, "Test poll");
    bunDb
      .prepare("INSERT INTO poll_options (id, poll_id, text, position) VALUES (?, ?, ?, 0)")
      .run(optionId, pollId, "Option A");
    return { pollId, optionId };
  }

  function countVotes(pollId: string): number {
    const row = bunDb
      .prepare("SELECT COUNT(*) as count FROM votes WHERE poll_id = ?")
      .get(pollId) as { count: number };
    return row.count;
  }

  it("rejects a forged/unissued voter token with InvalidVoterTokenError", () => {
    const { pollId, optionId } = seedPoll();
    const forgedToken = crypto.randomUUID(); // well-formed UUID, but never registered

    expect(() => service.castVote({ pollId, optionId, voterToken: forgedToken })).toThrow(
      errors.InvalidVoterTokenError,
    );
    expect(countVotes(pollId)).toBe(0);
  });

  it("records a vote once an issued token votes", () => {
    const { pollId, optionId } = seedPoll();
    const token = crypto.randomUUID();
    repository.registerVoterToken(token);

    const result = service.castVote({ pollId, optionId, voterToken: token });

    expect(result).toEqual({ recorded: true, alreadyVoted: false });
    expect(countVotes(pollId)).toBe(1);
  });

  it("rejects a second vote from the same issued token with DuplicateVoteError", () => {
    const { pollId, optionId } = seedPoll();
    const token = crypto.randomUUID();
    repository.registerVoterToken(token);

    service.castVote({ pollId, optionId, voterToken: token });

    expect(() => service.castVote({ pollId, optionId, voterToken: token })).toThrow(
      errors.DuplicateVoteError,
    );
    expect(countVotes(pollId)).toBe(1);
  });

  it("enforces uniqueness at the database layer even when calling the repository directly", () => {
    const { pollId, optionId } = seedPoll();
    const token = crypto.randomUUID();
    repository.registerVoterToken(token);

    const first = repository.recordVote(pollId, optionId, token);
    const second = repository.recordVote(pollId, optionId, token);

    expect(first).toBeDefined();
    expect(second).toBeUndefined();
    expect(countVotes(pollId)).toBe(1);
  });

  it("rejects a raw duplicate INSERT into votes with a UNIQUE constraint error", () => {
    const { pollId, optionId } = seedPoll();
    const token = crypto.randomUUID();
    repository.registerVoterToken(token);

    bunDb
      .prepare("INSERT INTO votes (id, poll_id, option_id, voter_token) VALUES (?, ?, ?, ?)")
      .run(crypto.randomUUID(), pollId, optionId, token);

    expect(() =>
      bunDb
        .prepare("INSERT INTO votes (id, poll_id, option_id, voter_token) VALUES (?, ?, ?, ?)")
        .run(crypto.randomUUID(), pollId, optionId, token),
    ).toThrow(/UNIQUE constraint failed/);
    expect(countVotes(pollId)).toBe(1);
  });

  it("allows distinct issued tokens to each cast one vote", () => {
    const { pollId, optionId } = seedPoll();
    const tokenA = crypto.randomUUID();
    const tokenB = crypto.randomUUID();
    repository.registerVoterToken(tokenA);
    repository.registerVoterToken(tokenB);

    service.castVote({ pollId, optionId, voterToken: tokenA });
    service.castVote({ pollId, optionId, voterToken: tokenB });

    expect(countVotes(pollId)).toBe(2);
  });

  it("isVoterTokenIssued / issueVoterToken round-trip", () => {
    const token = crypto.randomUUID();
    expect(service.isVoterTokenIssued(token)).toBe(false);
    service.issueVoterToken(token);
    expect(service.isVoterTokenIssued(token)).toBe(true);
    // Registering twice is idempotent and must not throw.
    expect(() => service.issueVoterToken(token)).not.toThrow();
  });
});

describe("ensureSecurityConstraints", () => {
  it("is idempotent when called twice on the same connection", () => {
    const connection = new Database(":memory:");
    connection.exec(`
      CREATE TABLE votes (
        id TEXT PRIMARY KEY,
        poll_id TEXT NOT NULL,
        option_id TEXT NOT NULL,
        voter_token TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (unixepoch())
      );
    `);

    expect(() => ensureSecurityConstraints(connection)).not.toThrow();
    expect(() => ensureSecurityConstraints(connection)).not.toThrow();

    const index = connection
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'votes_poll_voter_unique'",
      )
      .get();
    expect(index).toBeDefined();

    connection.close();
  });

  it("dedups legacy duplicate votes and creates the unique index", () => {
    const connection = new Database(":memory:");
    connection.exec(`
      CREATE TABLE votes (
        id TEXT PRIMARY KEY,
        poll_id TEXT NOT NULL,
        option_id TEXT NOT NULL,
        voter_token TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (unixepoch())
      );
    `);
    // Insert legacy duplicate votes for the same (poll_id, voter_token) pair,
    // which a committed unique index would otherwise reject.
    connection
      .prepare("INSERT INTO votes (id, poll_id, option_id, voter_token) VALUES (?, ?, ?, ?)")
      .run("v1", "poll-1", "option-1", "token-1");
    connection
      .prepare("INSERT INTO votes (id, poll_id, option_id, voter_token) VALUES (?, ?, ?, ?)")
      .run("v2", "poll-1", "option-2", "token-1");

    expect(() => ensureSecurityConstraints(connection)).not.toThrow();

    const remaining = connection.prepare("SELECT id FROM votes").all() as { id: string }[];
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.id).toBe("v1");

    const index = connection
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'votes_poll_voter_unique'",
      )
      .get();
    expect(index).toBeDefined();

    connection.close();
  });

  it("only creates voter_tokens when the votes table does not exist", () => {
    const connection = new Database(":memory:");

    expect(() => ensureSecurityConstraints(connection)).not.toThrow();

    const voterTokensTable = connection
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'voter_tokens'")
      .get();
    expect(voterTokensTable).toBeDefined();

    const index = connection
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'votes_poll_voter_unique'",
      )
      .get();
    expect(index).toBeNull();

    connection.close();
  });
});
