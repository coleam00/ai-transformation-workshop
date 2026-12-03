import { getLogger } from "@/core/logging";

const logger = getLogger("database.constraints");

/**
 * Minimal structural interface describing the subset of the SQLite driver
 * surface this module needs. Both `better-sqlite3`'s `Database` and
 * `bun:sqlite`'s `Database` satisfy this shape, which lets
 * `ensureSecurityConstraints` run unmodified against either driver (the real
 * production database in Node/better-sqlite3, or an in-memory `bun:sqlite`
 * database in tests run under Bun).
 */
export interface SqlConnection {
  exec(sql: string): unknown;
  prepare(sql: string): { get(...params: never[]): unknown };
}

/**
 * Idempotently bootstrap the security-critical database objects that are not
 * yet part of a committed drizzle migration (this project relies on
 * `drizzle-kit push` rather than checked-in migrations). This guarantees:
 *
 * - a `voter_tokens` registry table exists so the app can track which voter
 *   tokens were actually issued by the server (see voter-token.ts), and
 * - a UNIQUE index on votes(poll_id, voter_token) exists so a single vote per
 *   poll per voter token is enforced at the database layer even if
 *   application-level checks are bypassed.
 *
 * If legacy duplicate votes already exist (from before this fix), the unique
 * index creation would fail; in that case we remove the duplicate rows,
 * keeping only the earliest vote per (poll_id, voter_token), since those
 * duplicates are exactly the corrupted votes this fix addresses.
 */
export function ensureSecurityConstraints(connection: SqlConnection): void {
  connection.exec(
    `CREATE TABLE IF NOT EXISTS voter_tokens (
      token TEXT PRIMARY KEY NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    )`,
  );

  const votesTableExists = connection
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'votes'")
    .get();
  if (!votesTableExists) {
    return;
  }

  try {
    connection.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS votes_poll_voter_unique ON votes(poll_id, voter_token)",
    );
  } catch {
    // Legacy duplicate votes are present (pre-fix data corruption). Remove
    // every duplicate but the earliest row per (poll_id, voter_token), then
    // retry creating the unique index.
    connection.exec(`
      DELETE FROM votes
      WHERE rowid NOT IN (
        SELECT MIN(rowid)
        FROM votes
        GROUP BY poll_id, voter_token
      )
    `);
    connection.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS votes_poll_voter_unique ON votes(poll_id, voter_token)",
    );
    logger.warn(
      "Removed duplicate votes to enforce votes_poll_voter_unique (legacy data corruption).",
    );
  }
}
