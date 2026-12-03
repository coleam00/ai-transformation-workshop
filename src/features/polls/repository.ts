import { randomUUID } from "node:crypto";

import { and, asc, desc, eq, lt, notExists, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";

import { db } from "@/core/database/client";
import { pollOptions, polls, votes } from "@/core/database/schema";

import type { NewPoll, NewPollOption, Poll, PollOption, PollResultOption, Vote } from "./models";

export function createPoll(data: Omit<NewPoll, "id" | "createdAt">): Poll {
  const id = randomUUID();
  const inserted = db
    .insert(polls)
    .values({ id, title: data.title, description: data.description ?? null })
    .returning()
    .all();
  const row = inserted[0];
  if (!row) {
    throw new Error("Failed to insert poll");
  }
  return row;
}

export function createPollOptions(pollId: string, optionTexts: string[]): PollOption[] {
  if (optionTexts.length === 0) {
    return [];
  }
  const rows: NewPollOption[] = optionTexts.map((text, index) => ({
    id: randomUUID(),
    pollId,
    text,
    position: index,
  }));
  return db.insert(pollOptions).values(rows).returning().all();
}

export function findPollById(id: string): Poll | undefined {
  return db.select().from(polls).where(eq(polls.id, id)).limit(1).all()[0];
}

export function findOptionsByPoll(pollId: string): PollOption[] {
  return db
    .select()
    .from(pollOptions)
    .where(eq(pollOptions.pollId, pollId))
    .orderBy(asc(pollOptions.position))
    .all();
}

export function findOptionById(optionId: string): PollOption | undefined {
  return db.select().from(pollOptions).where(eq(pollOptions.id, optionId)).limit(1).all()[0];
}

export function findVoteByToken(pollId: string, voterToken: string): Vote | undefined {
  return db
    .select()
    .from(votes)
    .where(sql`${votes.pollId} = ${pollId} AND ${votes.voterToken} = ${voterToken}`)
    .limit(1)
    .all()[0];
}

export function recordVote(pollId: string, optionId: string, voterToken: string): Vote | undefined {
  const id = randomUUID();
  const inserted = db
    .insert(votes)
    .values({ id, pollId, optionId, voterToken })
    .onConflictDoNothing({ target: [votes.pollId, votes.voterToken] })
    .returning()
    .all();
  return inserted[0];
}

export function listRecentPolls(limit = 10): Poll[] {
  return db.select().from(polls).orderBy(desc(polls.createdAt)).limit(limit).all();
}

export function aggregateResults(pollId: string): PollResultOption[] {
  // Dedup guard: only the earliest vote row per (poll_id, voter_token) is
  // eligible to join and be counted. Any later row sharing the same
  // voter_token on the same poll (e.g. from vote stuffing) is excluded via
  // the correlated NOT EXISTS lookup below, so counts stay server-authoritative
  // and bounded to "at most one vote per voter per poll".
  const earlierVotes = alias(votes, "earlier_votes");

  const rows = db
    .select({
      id: pollOptions.id,
      text: pollOptions.text,
      position: pollOptions.position,
      voteCount: sql<number>`count(${votes.id})`.mapWith(Number),
    })
    .from(pollOptions)
    .leftJoin(
      votes,
      and(
        eq(votes.optionId, pollOptions.id),
        eq(votes.pollId, pollOptions.pollId),
        notExists(
          db
            .select({ one: sql`1` })
            .from(earlierVotes)
            .where(
              and(
                eq(earlierVotes.pollId, votes.pollId),
                eq(earlierVotes.voterToken, votes.voterToken),
                or(
                  lt(earlierVotes.createdAt, votes.createdAt),
                  and(eq(earlierVotes.createdAt, votes.createdAt), lt(earlierVotes.id, votes.id)),
                ),
              ),
            ),
        ),
      ),
    )
    .where(eq(pollOptions.pollId, pollId))
    .groupBy(pollOptions.id)
    .orderBy(asc(pollOptions.position))
    .all();
  return rows.map((row) => ({
    id: row.id,
    text: row.text,
    position: row.position,
    voteCount: row.voteCount ?? 0,
  }));
}
