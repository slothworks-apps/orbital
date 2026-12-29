/**
 * The conversations a provider keeps itself: no transcript file, only the
 * driver's history to ask, a page at a time and never at once.
 */

import { eq } from 'drizzle-orm';
import type { OrbitalDb } from '../db/database.js';
import { pendingRewinds, sessions } from '../db/schema.js';
import type { ProviderRegistry } from '../providers/registry.js';
import { profileOf } from '../providers/profiles.js';
import type { ConversationRef, DriverHistory, HistoryPage, RewindPlace } from '../providers/types.js';
import type { KeptConversation } from '../stats/takenTimeline.js';
import type { ChatMessage } from '../types.js';

/** Where one session's conversation is asked for. */
export interface ConversationSource {
  history: DriverHistory;
  /** Null until the provider named the conversation: it has nothing of it yet. */
  providerSessionId: string | null;
  /** The profile it is in; absent, the provider's default. */
  claudeDirId?: number;
  /** Where a rewind that is picked and not sent yet cuts it (`RewindPlace.at`). */
  until?: string;
}

export interface ConversationPage {
  /** Oldest first. */
  messages: ChatMessage[];
  /** When the row after the page was; null on the newest page. Rows of Orbital's own are placed by it. */
  until: string | null;
  /** Whether nothing is older than this page. */
  start: boolean;
  /** The ids of every message read on the way, by which a sent one is known to be in the conversation. */
  uuids: ReadonlySet<string>;
}

/** Where each session's conversation is, by its row; null for one in a file, or that is not there. */
export function conversationSources(
  db: OrbitalDb, providers: Pick<ProviderRegistry, 'historyOf'>,
): (sessionId: string) => ConversationSource | null {
  return (sessionId) => {
    const row = db.select({ provider: sessions.provider, providerSessionId: sessions.providerSessionId, claudeDirId: sessions.claudeDirId })
      .from(sessions).where(eq(sessions.id, sessionId)).get();
    const history = row ? providers.historyOf(row.provider) : null;
    if (!history) return null;
    const cut = db.select({ at: pendingRewinds.forkUuid }).from(pendingRewinds).where(eq(pendingRewinds.sessionId, sessionId)).get();
    return { history, providerSessionId: row!.providerSessionId, ...profileOf(row!), ...(cut ? { until: cut.at } : {}) };
  };
}

/** The conversation as its provider is asked about it; null while it has nothing of it. */
export const refOf = (sessionId: string, source: ConversationSource | null): ConversationRef | null =>
  (source === null || source.providerSessionId === null ? null : {
    sessionId, providerSessionId: source.providerSessionId,
    ...(source.claudeDirId !== undefined ? { claudeDirId: source.claudeDirId } : {}),
  });

const NOTHING: ConversationPage = { messages: [], until: null, start: true, uuids: new Set() };

/** How many turns one question asks for. A turn is many rows, so a page of messages rarely needs a second one. */
const PAGE_TURNS = 20;

/** The same for a whole conversation, where the round trips are what costs. */
const WHOLE_TURNS = 50;

/** How many conversations are held whole. */
const WHOLE_MAX = 8;

/** How long a whole one is believed where nothing here changed it: another program can write into it. */
const WHOLE_FOR_MS = 30_000;

/** How many places in conversations are remembered. */
const PLACES_MAX = 1_000;

interface Whole {
  messages: ChatMessage[];
  /** Of its turns; null where the provider names none. */
  turns: ReadonlySet<string> | null;
  /** The provider has nothing of it (`HistoryPage.gone`). */
  gone: boolean;
  /** Of the conversation, when it was asked for. */
  version: number;
  at: number;
  /** Differs for every reading, for what is built from one. */
  stamp: string;
}

export class ProviderConversations {
  /** The cursor of the provider's page that a row handed out as the oldest is on, by session and row. */
  private readonly places = new Map<string, string>();
  private readonly wholes = new Map<string, Whole>();
  private readonly loading = new Map<string, { version: number; done: Promise<void> }>();
  private readonly versions = new Map<string, number>();
  private readings = 0;

  constructor(
    /** Null for a session whose conversation is in a file, or that is not there. */
    private readonly sourceOf: (sessionId: string) => ConversationSource | null,
    private readonly now: () => number = Date.now,
  ) {}

  /** Whether this is where the session's conversation is read from. */
  keeps(sessionId: string): boolean {
    return this.sourceOf(sessionId) !== null;
  }

  /**
   * The `limit` rows before the row `before`, or the newest ones. A row the
   * conversation does not have is answered with nothing, never with the
   * newest page: what a client holds oldest can be a row only it ever had.
   */
  async page(sessionId: string, opts: { before?: string; limit: number }): Promise<ConversationPage> {
    const place = opts.before === undefined ? undefined : this.places.get(placeKey(sessionId, opts.before));
    if (place !== undefined) {
      // The place is a word of the provider's, and it may not keep it.
      const page = await this.walk(sessionId, opts, place).catch(() => null);
      if (page) return page;
    }
    return await this.walk(sessionId, opts, undefined) ?? NOTHING;
  }

  /** From `cursor` back until the page is full; null where `before` was not come across. */
  private async walk(
    sessionId: string, { before, limit }: { before?: string; limit: number }, cursor: string | undefined,
  ): Promise<ConversationPage | null> {
    const uuids = new Set<string>();
    const rows: { row: ChatMessage; cursor: string | undefined }[] = [];
    let found = before === undefined;
    let until: string | null = null;
    let reachedStart = true;
    for await (const page of this.pagesOf(sessionId, PAGE_TURNS, cursor)) {
      for (const { uuid } of page.rows) if (uuid) uuids.add(uuid);
      let older = page.rows;
      if (!found) {
        const at = page.rows.findIndex(({ id }) => id === before);
        if (at === -1) continue;
        found = true;
        until = page.rows[at].timestamp ?? null;
        older = page.rows.slice(0, at);
      }
      rows.unshift(...older.map((row) => ({ row, cursor: page.asked })));
      if (rows.length >= limit) {
        reachedStart = page.before === null;
        break;
      }
    }
    if (!found) return null;
    const left = Math.max(0, rows.length - limit);
    const taken = rows.slice(left);
    if (taken[0]?.cursor !== undefined) this.remember(placeKey(sessionId, taken[0].row.id), taken[0].cursor);
    return { messages: taken.map(({ row }) => row), until, start: reachedStart && left === 0, uuids };
  }

  /** The provider's pages, newest first, each with the cursor it was asked with. */
  private async* pagesOf(sessionId: string, turns: number, from?: string, source = this.sourceOf(sessionId)):
    AsyncGenerator<HistoryPage & { asked: string | undefined }> {
    const of = refOf(sessionId, source);
    if (!source || !of) return;
    let asked = from;
    for (;;) {
      const page = await source.history.page(of, {
        ...(asked !== undefined ? { before: asked } : source.until !== undefined ? { until: source.until } : {}), turns,
      });
      yield { ...page, asked };
      if (page.before === null) return;
      if (page.before === asked) throw new Error('The same page of the conversation came again');
      asked = page.before;
    }
  }

  private remember(key: string, cursor: string): void {
    this.places.delete(key);
    this.places.set(key, cursor);
    if (this.places.size > PLACES_MAX) this.places.delete(this.places.keys().next().value as string);
  }

  /**
   * Reads the whole conversation where what is held is not the newest, so
   * that `whole` answers. Nothing for a session whose conversation is in a file.
   */
  async load(sessionId: string): Promise<void> {
    if (!this.keeps(sessionId)) return;
    const version = this.versions.get(sessionId) ?? 0;
    const held = this.wholes.get(sessionId);
    if (held && held.version === version && this.now() - held.at < WHOLE_FOR_MS) return;
    const under = this.loading.get(sessionId);
    if (under?.version === version) return under.done;
    const done = (async () => {
      const at = this.now();
      const read = await this.readWhole(sessionId);
      if ((this.wholes.get(sessionId)?.version ?? 0) > version) return;
      this.wholes.delete(sessionId);
      this.wholes.set(sessionId, { ...read, version, at, stamp: String(++this.readings) });
      if (this.wholes.size > WHOLE_MAX) this.wholes.delete(this.wholes.keys().next().value as string);
    })();
    const mine = { version, done };
    this.loading.set(sessionId, mine);
    try {
      await done;
    } finally {
      if (this.loading.get(sessionId) === mine) this.loading.delete(sessionId);
    }
  }

  private async readWhole(sessionId: string, source = this.sourceOf(sessionId)): Promise<Pick<Whole, 'messages' | 'turns' | 'gone'>> {
    const pages: HistoryPage[] = [];
    for await (const page of this.pagesOf(sessionId, WHOLE_TURNS, undefined, source)) pages.unshift(page);
    const named = pages.every(({ turns }) => turns !== undefined);
    return { messages: pages.flatMap(({ rows }) => rows), turns: named ? new Set(pages.flatMap(({ turns }) => turns!)) : null, gone: pages[0]?.gone === true };
  }

  /** The conversation as `load` last read it; empty where it never did. */
  whole(sessionId: string): Pick<Whole, 'messages' | 'turns' | 'gone' | 'stamp'> {
    return this.wholes.get(sessionId) ?? { messages: [], turns: null, gone: false, stamp: '-' };
  }

  /**
   * The conversation as it is now and what its answers took; null where no
   * provider keeps it. `uncut`: with what a rewind that is not sent yet would
   * take away.
   */
  async kept(sessionId: string, { uncut = false } = {}): Promise<KeptConversation | null> {
    const source = this.sourceOf(sessionId);
    const of = refOf(sessionId, source);
    if (!source) return null;
    const past = uncut && source.until !== undefined;
    if (!past) await this.load(sessionId);
    const { messages: rows, turns, gone } = past ? await this.readWhole(sessionId, { ...source, until: undefined }) : this.whole(sessionId);
    return { rows, turns, gone, responses: of && await source.history.usage?.(of) || null };
  }

  /** Where a rewind to the user's message `uuid` cuts it; null for one that cannot be picked. */
  async rewindPlace(sessionId: string, uuid: string): Promise<RewindPlace | null> {
    const source = this.sourceOf(sessionId);
    const of = refOf(sessionId, source);
    return of && await source!.history.rewindPlace?.(of, uuid) || null;
  }

  /** The conversation went on, or was cut: what is held whole is read again before it is used. */
  changed(sessionId: string): void {
    this.versions.set(sessionId, (this.versions.get(sessionId) ?? 0) + 1);
  }
}

const placeKey = (sessionId: string, rowId: string): string => `${sessionId} ${rowId}`;
