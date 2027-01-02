/** The rows of standing agents (spec 2027-01-02-standing-agents-design). Ids are unique across devices. */

import { randomUUID } from 'node:crypto';
import { and, asc, count, desc, eq, gte, isNotNull, isNull, lt } from 'drizzle-orm';
import {
  STANDING_NOTES_MAX, type RoundEnd, type StandingDraft, type StandingProposal, type StandingResult, type StandingRound,
} from '@orbital/shared/standing';
import type { OrbitalDb } from '../db/database.js';
import { standingAgents, standingProposals, standingResults, standingRounds } from '../db/schema.js';
import { deleteSessions } from '../retention.js';

export interface StoredAgent extends StandingDraft {
  id: string;
  createdAt: number;
  updatedAt: number;
  openedAt: number;
  notes: string;
  pausedAt: number | null;
  /** When the wakings were last set: a daily time counts from here, not from before. */
  scheduledAt: number;
}

export interface StoredProposal extends StandingProposal {
  sessionId: string;
}

const PAGE = 50;

const toAgent = ({ draft, ...row }: typeof standingAgents.$inferSelect): StoredAgent => ({ ...draft, ...row, scheduledAt: row.scheduledAt ?? row.createdAt });
/** With where its worktree is, which stays on this device. */
export interface StoredRound extends StandingRound {
  tree: string | null;
}

function toResult({ agentId: _agent, ...row }: typeof standingResults.$inferSelect): StandingResult {
  return row;
}
function toProposal({ at: _at, answeredAt: _answered, ...row }: typeof standingProposals.$inferSelect): StoredProposal {
  return row;
}

export class StandingStore {
  constructor(private readonly db: OrbitalDb) {}

  agents(): StoredAgent[] {
    return this.db.select().from(standingAgents).orderBy(asc(standingAgents.createdAt)).all().map(toAgent);
  }

  agent(id: string): StoredAgent | null {
    const row = this.db.select().from(standingAgents).where(eq(standingAgents.id, id)).get();
    return row ? toAgent(row) : null;
  }

  create(draft: StandingDraft, now: number): StoredAgent {
    return toAgent(this.db.insert(standingAgents)
      .values({ id: randomUUID(), draft, openedAt: now, createdAt: now, updatedAt: now }).returning().get());
  }

  update(id: string, draft: StandingDraft, now: number): StoredAgent {
    return toAgent(this.db.update(standingAgents).set({ draft, updatedAt: now }).where(eq(standingAgents.id, id)).returning().get());
  }

  setPaused(id: string, paused: boolean, now: number): void {
    this.db.update(standingAgents).set({ pausedAt: paused ? now : null }).where(eq(standingAgents.id, id)).run();
  }

  setScheduled(id: string, now: number): void {
    this.db.update(standingAgents).set({ scheduledAt: now }).where(eq(standingAgents.id, id)).run();
  }

  setNotes(id: string, notes: string): void {
    this.db.update(standingAgents).set({ notes: notes.slice(0, STANDING_NOTES_MAX) }).where(eq(standingAgents.id, id)).run();
  }

  opened(id: string, now: number): void {
    this.db.update(standingAgents).set({ openedAt: now }).where(eq(standingAgents.id, id)).run();
  }

  /** Takes the agent with its record, and the sessions of its rounds. */
  delete(id: string): void {
    const sessionIds = this.db.select({ id: standingRounds.sessionId }).from(standingRounds).where(eq(standingRounds.agentId, id)).all().map((r) => r.id);
    this.db.transaction((tx) => {
      tx.delete(standingResults).where(eq(standingResults.agentId, id)).run();
      tx.delete(standingRounds).where(eq(standingRounds.agentId, id)).run();
      tx.delete(standingAgents).where(eq(standingAgents.id, id)).run();
    });
    deleteSessions(this.db, sessionIds);
  }

  beginRound(agentId: string, sessionId: string, place: string, now: number): StoredRound {
    return this.db.insert(standingRounds).values({ id: randomUUID(), agentId, sessionId, place, startedAt: now }).returning().get();
  }

  setTree(id: string, branch: string, tree: string | null): void {
    this.db.update(standingRounds).set({ branch, tree }).where(eq(standingRounds.id, id)).run();
  }

  /** Adds a line to what a round said about itself, such as what was left behind. */
  appendWords(id: string, line: string): void {
    const row = this.db.select({ words: standingRounds.words }).from(standingRounds).where(eq(standingRounds.id, id)).get();
    if (row) this.db.update(standingRounds).set({ words: `${row.words} ${line}`.trim().slice(0, 600) }).where(eq(standingRounds.id, id)).run();
  }

  endRound(id: string, end: RoundEnd, words: string, now: number): void {
    this.db.update(standingRounds).set({ end, words, endedAt: now }).where(eq(standingRounds.id, id)).run();
  }

  addResult(round: string, { title, text, url }: { title: string; text: string; url: string | null }, now: number): StandingResult {
    const { agentId } = this.db.select({ agentId: standingRounds.agentId }).from(standingRounds).where(eq(standingRounds.id, round)).get()!;
    return toResult(this.db.insert(standingResults)
      .values({ id: randomUUID(), agentId, roundId: round, at: now, title, text, url }).returning().get());
  }

  /** Newest first; `before` is the start of the last one read. */
  rounds(agentId: string, { before, limit = PAGE }: { before?: number; limit?: number } = {}): StoredRound[] {
    return this.db.select().from(standingRounds)
      .where(and(eq(standingRounds.agentId, agentId), before === undefined ? undefined : lt(standingRounds.startedAt, before)))
      .orderBy(desc(standingRounds.startedAt)).limit(limit).all();
  }

  /** Newest first. */
  results(agentId: string, { open = false }: { open?: boolean } = {}): StandingResult[] {
    return this.db.select().from(standingResults)
      .where(and(eq(standingResults.agentId, agentId), open ? isNull(standingResults.seenAt) : undefined))
      .orderBy(desc(standingResults.at)).all().map(toResult);
  }

  resultsOf(roundId: string): StandingResult[] {
    return this.db.select().from(standingResults).where(eq(standingResults.roundId, roundId)).orderBy(asc(standingResults.at)).all().map(toResult);
  }

  /** Marks a result dealt with, and answers whose it is; null when there is none. */
  seen(resultId: string, now: number): string | null {
    const row = this.db.update(standingResults).set({ seenAt: now }).where(eq(standingResults.id, resultId)).returning().get();
    return row?.agentId ?? null;
  }

  /** How many rounds started and how many results came since `since`. */
  countSince(agentId: string, since: number): { rounds: number; results: number } {
    const of = (table: typeof standingRounds | typeof standingResults, at: typeof standingRounds.startedAt | typeof standingResults.at) =>
      this.db.select({ n: count() }).from(table).where(and(eq(table.agentId, agentId), gte(at, since))).get()!.n;
    return { rounds: of(standingRounds, standingRounds.startedAt), results: of(standingResults, standingResults.at) };
  }

  /** Rounds that still have a worktree, open or not: one whose cleanup failed. */
  withTrees(): StoredRound[] {
    return this.db.select().from(standingRounds).where(isNotNull(standingRounds.tree)).all();
  }

  openRounds(): StoredRound[] {
    return this.db.select().from(standingRounds).where(isNull(standingRounds.endedAt)).orderBy(asc(standingRounds.startedAt)).all();
  }

  /** The sessions of all rounds. */
  roundSessions(): string[] {
    return this.db.select({ id: standingRounds.sessionId }).from(standingRounds).all().map((r) => r.id);
  }

  roundOf(sessionId: string): StoredRound | null {
    return this.db.select().from(standingRounds).where(eq(standingRounds.sessionId, sessionId)).get() ?? null;
  }

  /** Takes the place of an open one of the same session about the same agent; a new agent is known by its name. */
  addProposal(p: Omit<StandingProposal, 'id' | 'state'> & { sessionId: string }, now: number): StoredProposal {
    return this.db.transaction((tx) => {
      const open = tx.select().from(standingProposals)
        .where(and(eq(standingProposals.sessionId, p.sessionId), eq(standingProposals.state, 'pending'))).all();
      for (const { id, agentId, draft } of open) {
        if (agentId !== p.agentId || (agentId === null && draft.name !== p.draft.name)) continue;
        tx.update(standingProposals).set({ state: 'superseded', answeredAt: now }).where(eq(standingProposals.id, id)).run();
      }
      return toProposal(tx.insert(standingProposals).values({ ...p, id: randomUUID(), state: 'pending', at: now }).returning().get());
    });
  }

  proposal(id: string): StoredProposal | null {
    const row = this.db.select().from(standingProposals).where(eq(standingProposals.id, id)).get();
    return row ? toProposal(row) : null;
  }

  answerProposal(id: string, state: 'approved' | 'declined', draft: StandingDraft, now: number): void {
    this.db.update(standingProposals).set({ state, draft, answeredAt: now }).where(eq(standingProposals.id, id)).run();
  }
}
