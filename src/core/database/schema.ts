import { sql } from "drizzle-orm";
import { integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

const timestamps = {
  createdAt: integer("created_at", { mode: "timestamp" }).default(sql`(unixepoch())`).notNull(),
};

export const polls = sqliteTable("polls", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description"),
  status: text("status").notNull().default("open"),
  ...timestamps,
});

export const pollOptions = sqliteTable("poll_options", {
  id: text("id").primaryKey(),
  pollId: text("poll_id")
    .notNull()
    .references(() => polls.id, { onDelete: "cascade" }),
  text: text("text").notNull(),
  position: integer("position").notNull().default(0),
});

export const votes = sqliteTable(
  "votes",
  {
    id: text("id").primaryKey(),
    pollId: text("poll_id")
      .notNull()
      .references(() => polls.id, { onDelete: "cascade" }),
    optionId: text("option_id")
      .notNull()
      .references(() => pollOptions.id, { onDelete: "cascade" }),
    voterToken: text("voter_token").notNull(),
    ...timestamps,
  },
  (table) => [uniqueIndex("votes_poll_voter_unique").on(table.pollId, table.voterToken)],
);

/**
 * Server-side registry of voter tokens. A token is only considered valid for
 * voting once it has been issued (inserted) here by the server. This prevents
 * clients from forging/choosing their own `poll_voter_token` cookie value to
 * bypass the one-vote-per-poll restriction (see votes_poll_voter_unique).
 */
export const voterTokens = sqliteTable("voter_tokens", {
  token: text("token").primaryKey(),
  ...timestamps,
});
