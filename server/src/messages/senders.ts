import { and, eq } from 'drizzle-orm';
import { providerNameOf } from '@orbital/shared/providers';
import { isSafeId } from '@orbital/shared/remote/segments';
import type { SenderSession, SenderTag } from '@orbital/shared/sessionMessages';
import type { OrbitalDb } from '../db/database.js';
import { messageSenders, sessions, tags } from '../db/schema.js';
import { effectiveTagIds } from '../tags/rules.js';
import type { ChatMessage } from '../types.js';

/** The longest names kept of what another device says of its session. */
const TITLE_MAX_CHARS = 300;
const WORD_MAX_CHARS = 100;

/** The group, as far as who sent a message goes. Absent parts: this device is in no group. */
export interface SendersGroup {
  /** The session as the member that runs it last described it, shown as this device shows it. */
  sessionOf(id: string): { machine: { id: string; name: string }; title: string; provider: string; providerName: string; tagIds: number[] } | null;
  /** The name of a member that runs sessions; null for any other device, a phone included. */
  memberName(id: string): string | null;
}

/**
 * Who sent the messages that came from other sessions (adr
 * a-message-from-another-session-is-known-by-orbitals-own-record). A sender is
 * only ever a session whose own tool call reached Orbital: here by the call's
 * session (`describe`), from another device by the channel it came through
 * (`fromMember`). The agent that gets the message is told nothing.
 */
export class MessageSenders {
  constructor(
    private readonly db: OrbitalDb,
    private readonly group: SendersGroup | null = null,
    private readonly now: () => number = Date.now,
  ) {}

  /** A session of this device as a sender, or null when there is none of that id. */
  describe(id: string): SenderSession | null {
    const row = this.db.select({ title: sessions.title, provider: sessions.provider })
      .from(sessions).where(eq(sessions.id, id)).get();
    if (!row) return null;
    return {
      id, title: row.title ?? '', provider: row.provider, providerName: providerNameOf(row.provider),
      tag: this.tagOf(effectiveTagIds(this.db, id)),
    };
  }

  /**
   * The sender that came with a message from another device. The device is the
   * one its channel belongs to, whatever the message says; a session that is
   * this device's own, or known to run on a third one, is not believed.
   */
  fromMember(deviceId: string, claimed: unknown): SenderSession | null {
    const name = this.group?.memberName(deviceId) ?? null;
    if (name === null || typeof claimed !== 'object' || claimed === null) return null;
    const { id, title, provider, providerName, tag } = claimed as Record<string, unknown>;
    if (typeof id !== 'string' || !isSafeId(id) || typeof provider !== 'string' || provider === '') return null;
    if (this.describe(id) !== null) return null;
    const known = this.group?.sessionOf(id);
    if (known && known.machine.id !== deviceId) return null;
    const word = provider.slice(0, WORD_MAX_CHARS);
    return {
      id, title: typeof title === 'string' ? title.slice(0, TITLE_MAX_CHARS) : '', provider: word,
      providerName: providerNameOf(word, typeof providerName === 'string' ? providerName.slice(0, WORD_MAX_CHARS) : null),
      tag: claimedTag(tag), machine: { id: deviceId, name },
    };
  }

  /** Written before the message goes, so no reader finds it without its sender; `forget` when it did not go. */
  record(sessionId: string, uuid: string, sender: SenderSession): void {
    this.db.insert(messageSenders).values({ sessionId, uuid, sender, at: this.now() }).onConflictDoNothing().run();
  }

  forget(sessionId: string, uuid: string): void {
    this.db.delete(messageSenders).where(byKey(sessionId, uuid)).run();
  }

  /** A fork keeps the conversation's entries, and with them who sent them. */
  copy(from: string, to: string): void {
    for (const row of this.db.select().from(messageSenders).where(eq(messageSenders.sessionId, from)).all()) {
      this.db.insert(messageSenders).values({ ...row, sessionId: to }).onConflictDoNothing().run();
    }
  }

  /**
   * The rows of a conversation with who sent them, and with the titles of the
   * sessions its own calls wrote to. The same array when there is neither.
   */
  attach(sessionId: string, messages: ChatMessage[]): ChatMessage[] {
    const senders = new Map(this.db.select().from(messageSenders).where(eq(messageSenders.sessionId, sessionId)).all()
      .map((row) => [row.uuid, row.sender]));
    const shown = new Map<string, SenderSession>();
    const titles = new Map<string, string | null>();
    let changed = false;
    const rows = messages.map((message) => {
      if (message.role === 'user' && senders.size > 0) {
        const sender = senders.get(message.uuid ?? '') ?? senders.get(message.sentUuid ?? '');
        if (!sender) return message;
        const now = shown.get(sender.id) ?? this.asNow(sender);
        shown.set(sender.id, now);
        changed = true;
        // What was written belongs to this message, not to who the sender is.
        return { ...message, fromSession: sender.crew ? { ...now, crew: sender.crew } : now };
      }
      const { action } = message;
      if (action?.kind !== 'sessionMessage' || action.target === undefined) return message;
      if (!titles.has(action.target)) titles.set(action.target, this.titleOf(action.target));
      const title = titles.get(action.target);
      if (!title) return message;
      changed = true;
      return { ...message, action: { ...action, title } };
    });
    return changed ? rows : messages;
  }

  /** The sender with what is known of its session now; as it was stored for one that is gone. */
  asNow(sender: SenderSession): SenderSession {
    const here = this.describe(sender.id);
    if (here) return { ...here, title: here.title || sender.title };
    const there = this.group?.sessionOf(sender.id);
    if (!there || there.machine.id !== sender.machine?.id) return sender;
    return {
      id: sender.id, title: there.title || sender.title, provider: there.provider, providerName: there.providerName,
      tag: this.tagOf(there.tagIds), machine: { id: there.machine.id, name: there.machine.name },
    };
  }

  private titleOf(id: string): string | null {
    return (this.describe(id) ?? this.group?.sessionOf(id))?.title || null;
  }

  private tagOf(ids: number[]): SenderTag | null {
    return ids.length === 0 ? null
      : this.db.select({ name: tags.name, hue: tags.hue }).from(tags).where(eq(tags.id, ids[0])).get() ?? null;
  }
}

const byKey = (sessionId: string, uuid: string) =>
  and(eq(messageSenders.sessionId, sessionId), eq(messageSenders.uuid, uuid));

function claimedTag(raw: unknown): SenderTag | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { name, hue } = raw as Record<string, unknown>;
  return typeof name === 'string' && typeof hue === 'number' && Number.isFinite(hue)
    ? { name: name.slice(0, WORD_MAX_CHARS), hue } : null;
}
