/**
 * What the indexer writes on a session's row from its transcript file,
 * written from the live rows for a session whose provider keeps the
 * conversation: when it last did something, how many messages it has, and a
 * title where it started without a first message.
 */

import { eq } from 'drizzle-orm';
import type { Hub } from '../api/hub.js';
import type { OrbitalDb } from '../db/database.js';
import { sessions } from '../db/schema.js';
import { SENT_TURN_PREFIX } from '../runner/runner.js';
import { derivedTitle } from '../transcript/parser.js';
import type { ChatMessage } from '../types.js';

/** How often a session that keeps talking has its row written. */
const WRITE_EVERY_MS = 1_000;

/** How many of the messages just sent are known by their ids: one is published again within the moment. */
const SENT_KEPT = 200;

export interface BookkeepingDeps {
  db: OrbitalDb;
  hub: Hub;
  /** Whether the session's conversation is its provider's to keep. */
  keeps(sessionId: string): boolean;
  /** The conversation went on. */
  onChange(sessionId: string): void;
  /** Its rows as they come, for who follows what the agent says. */
  onRows(sessionId: string, rows: ChatMessage[]): void;
  /** The row was written with something the map shows. */
  republish(sessionId: string): void;
}

interface Unwritten {
  messages: number;
  lastAt: number;
  timer: NodeJS.Timeout;
}

/** Follows every such session; the answer stops it, with nothing left unwritten. */
export function keepBooks(deps: BookkeepingDeps): () => void {
  const { db, hub } = deps;
  const unwritten = new Map<string, Unwritten>();
  const sent = new Set<string>();

  const write = (sessionId: string): void => {
    const due = unwritten.get(sessionId);
    if (!due) return;
    clearTimeout(due.timer);
    unwritten.delete(sessionId);
    const row = db.select({ count: sessions.messageCount }).from(sessions).where(eq(sessions.id, sessionId)).get();
    if (!row) return;
    db.update(sessions).set({ messageCount: row.count + due.messages, lastAt: due.lastAt }).where(eq(sessions.id, sessionId)).run();
    deps.republish(sessionId);
  };

  const nameFrom = (sessionId: string, text: string): void => {
    const row = db.select({ title: sessions.title }).from(sessions).where(eq(sessions.id, sessionId)).get();
    const title = row?.title === '' ? derivedTitle(text) : '';
    if (title) db.update(sessions).set({ title }).where(eq(sessions.id, sessionId)).run();
  };

  const stop = hub.onPublish((topic, payload) => {
    if (!topic.startsWith(TOPIC) || (payload.event !== 'message' && payload.event !== 'turn_result')) return;
    const sessionId = topic.slice(TOPIC.length);
    if (!deps.keeps(sessionId)) return;
    deps.onChange(sessionId);
    if (payload.event === 'turn_result') return write(sessionId);
    const message = payload.message as ChatMessage;
    // The user's own words are published as they are sent, and by more than
    // one who had a part in it; the agent does not say them again.
    if (message.id.startsWith(SENT_TURN_PREFIX)) {
      if (sent.has(message.id)) return;
      sent.add(message.id);
      if (sent.size > SENT_KEPT) sent.delete(sent.values().next().value as string);
    }
    deps.onRows(sessionId, [message]);
    if (message.role === 'user' && message.text) nameFrom(sessionId, message.text);
    const counted = message.role === 'user' || message.role === 'assistant' ? 1 : 0;
    const due = unwritten.get(sessionId);
    if (due) {
      due.messages += counted;
      due.lastAt = Date.now();
      return;
    }
    const timer = setTimeout(() => write(sessionId), WRITE_EVERY_MS);
    timer.unref();
    unwritten.set(sessionId, { messages: counted, lastAt: Date.now(), timer });
  });

  return () => {
    stop();
    for (const sessionId of [...unwritten.keys()]) write(sessionId);
  };
}

const TOPIC = 'session:';
