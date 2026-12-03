import { Database } from "bun:sqlite";
import { beforeEach, describe, expect, it } from "bun:test";
import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/bun-sqlite";

import { pollOptions, polls, votes } from "@/core/database/schema";

/**
 * Verifies that the `votes_poll_voter_unique` index (poll_id, voter_token)
 * makes vote recording safe under concurrency: a second insert for the same
 * voter/poll pair is rejected at the database layer rather than relying on
 * an application-level SELECT-then-INSERT, which is racy across workers.
 *
 * Uses an in-memory bun:sqlite database with drizzle-orm/bun-sqlite instead
 * of the app's better-sqlite3 client, since better-sqlite3's native binding
 * is not loadable under the Bun test runner.
 */
function createTestDb() {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");

  // Mirrors src/core/database/schema.ts, including the unique index that
  // prevents duplicate votes for the same (poll_id, voter_token) pair.
  sqlite.exec(`
    CREATE TABLE polls (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE TABLE poll_options (
      id TEXT PRIMARY KEY,
      poll_id TEXT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE votes (
      id TEXT PRIMARY KEY,
      poll_id TEXT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
      option_id TEXT NOT NULL REFERENCES poll_options(id) ON DELETE CASCADE,
      voter_token TEXT NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE UNIQUE INDEX votes_poll_voter_unique ON votes (poll_id, voter_token);
  `);

  return { sqlite, db: drizzle(sqlite, { schema: { polls, pollOptions, votes } }) };
}

describe("votes unique index", () => {
  let sqlite: Database;
  let db: ReturnType<typeof createTestDb>["db"];
  let pollId: string;
  let optionAId: string;
  let optionBId: string;
  const voterToken = "voter-token-1";

  beforeEach(() => {
    const ctx = createTestDb();
    sqlite = ctx.sqlite;
    db = ctx.db;

    pollId = randomUUID();
    optionAId = randomUUID();
    optionBId = randomUUID();

    db.insert(polls).values({ id: pollId, title: "Test poll" }).run();
    db.insert(pollOptions)
      .values([
        { id: optionAId, pollId, text: "A", position: 0 },
        { id: optionBId, pollId, text: "B", position: 1 },
      ])
      .run();
  });

  it("onConflictDoNothing inserts the first vote and returns the row", () => {
    const inserted = db
      .insert(votes)
      .values({ id: randomUUID(), pollId, optionId: optionAId, voterToken })
      .onConflictDoNothing({ target: [votes.pollId, votes.voterToken] })
      .returning()
      .all();

    expect(inserted).toHaveLength(1);
    expect(inserted[0]?.voterToken).toBe(voterToken);
  });

  it("onConflictDoNothing silently skips a duplicate vote and keeps count at 1", () => {
    db.insert(votes)
      .values({ id: randomUUID(), pollId, optionId: optionAId, voterToken })
      .onConflictDoNothing({ target: [votes.pollId, votes.voterToken] })
      .returning()
      .all();

    const secondAttempt = db
      .insert(votes)
      .values({ id: randomUUID(), pollId, optionId: optionBId, voterToken })
      .onConflictDoNothing({ target: [votes.pollId, votes.voterToken] })
      .returning()
      .all();

    expect(secondAttempt).toHaveLength(0);

    const count = sqlite
      .query("SELECT COUNT(*) as count FROM votes WHERE poll_id = ? AND voter_token = ?")
      .get(pollId, voterToken) as { count: number };
    expect(count.count).toBe(1);
  });

  it("different voters on the same poll can each record one vote", () => {
    const first = db
      .insert(votes)
      .values({ id: randomUUID(), pollId, optionId: optionAId, voterToken: "voter-a" })
      .onConflictDoNothing({ target: [votes.pollId, votes.voterToken] })
      .returning()
      .all();
    const second = db
      .insert(votes)
      .values({ id: randomUUID(), pollId, optionId: optionBId, voterToken: "voter-b" })
      .onConflictDoNothing({ target: [votes.pollId, votes.voterToken] })
      .returning()
      .all();

    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
  });

  it("a plain duplicate INSERT without ON CONFLICT throws a UNIQUE constraint error", () => {
    db.insert(votes).values({ id: randomUUID(), pollId, optionId: optionAId, voterToken }).run();

    expect(() => {
      db.insert(votes).values({ id: randomUUID(), pollId, optionId: optionBId, voterToken }).run();
    }).toThrow(/UNIQUE constraint failed/);
  });
});
