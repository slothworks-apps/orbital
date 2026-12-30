import { EventEmitter } from 'node:events';
import type { TerminalSession, TerminalSessions } from '../providers/types.js';
import type { LiveSession, Registry } from './registry.js';

/**
 * How often the sessions that are open are looked at again. A program that was
 * killed lets go of its session without a word, and the session would stay
 * locked here. And macOS tells of what is written to a file only once it is
 * closed, which a program does when it is done with the session.
 */
export const RECHECK_OPEN_MS = 20_000;

/** What is to be looked at next: everything, or these ids. */
interface Look {
  all: boolean;
  ids: Set<string>;
  /** Those the watch named, so there is news even where they stand as before. */
  heard: Set<string>;
  done: Promise<void>;
}

export interface ProviderTerminalsDeps {
  /** Asked with ids for what changed, and without for everything there is. */
  sessions: TerminalSessions;
  claudeDirId: number;
  /**
   * Writes what was found into the index, and answers with the session of
   * Orbital's each one is, by the provider's id. One that is left out is not
   * shown.
   */
  index(found: TerminalSession[]): Map<string, string>;
  /** The conversations of these sessions went on, or were closed. */
  changed(sessionIds: string[]): void;
  /** All there is was read, and `index` had it. */
  onComplete?(): void;
  onError(err: unknown): void;
}

/**
 * The sessions people have in another provider's programs, in one profile:
 * found through its driver, indexed, and those a program has open listed as
 * live, as `SessionRegistry` does for Claude Code
 * (spec 2026-12-29-codex-history-and-account-design § Terminal sessions).
 */
export class ProviderTerminals extends EventEmitter implements Registry {
  /** By the id of the session here. */
  private live = new Map<string, LiveSession>();
  /** The provider's id of each session that is live. */
  private readonly theirs = new Map<string, string>();
  /**
   * How far each session that is live was written when `changed` last told of
   * it, or when it was first listed. Not how far it was last read: a look
   * whose answer failed, or that was about something else, tells nobody.
   */
  private readonly told = new Map<string, number>();
  private stopWatch: (() => void) | null = null;
  private recheck: NodeJS.Timeout | null = null;
  /** One question at a time, in order: an older answer never lands on a newer one. */
  private queue: Promise<void> = Promise.resolve();
  /** The look that has not begun: what comes meanwhile is looked at with it. */
  private next: Look | null = null;
  /** Everything was asked for and answered once. */
  private complete = false;
  private closed = false;

  constructor(private readonly deps: ProviderTerminalsDeps) {
    super();
  }

  /** Looks at everything there is, or, once that was done, at what is open. */
  scan(): void {
    void this.look(this.complete ? [...this.theirs.values()] : undefined);
  }

  watch(): void {
    this.stopWatch = this.deps.sessions.watch(this.deps.claudeDirId, (ids) => {
      // Until everything was read once, the change is one of many.
      void this.look(this.complete ? ids : undefined, this.complete);
    });
    this.recheck = setInterval(() => { if (this.theirs.size > 0) void this.lookAtOpen(); }, RECHECK_OPEN_MS);
    this.recheck.unref();
  }

  /** Whether a program has the session open now, asked anew. */
  async refresh(sessionId: string): Promise<void> {
    const id = this.theirs.get(sessionId);
    if (id === undefined) return;
    // A listing trusts the last known holder of the lock; this looks at the lock itself.
    await this.deps.sessions.stillOpen({ claudeDirId: this.deps.claudeDirId, ids: [id] });
    await this.look([id]);
  }

  get(sessionId: string): LiveSession | undefined {
    return this.live.get(sessionId);
  }

  all(): LiveSession[] {
    return [...this.live.values()];
  }

  /** Nothing of the provider's is deleted from here. */
  drop(): void {}

  close(): void {
    this.closed = true;
    this.stopWatch?.();
    if (this.recheck) clearInterval(this.recheck);
  }

  /**
   * Asks about those that stand otherwise than they are listed, or had a whole
   * turn since. One that is still at work only has more to read.
   */
  private async lookAtOpen(): Promise<void> {
    const listed = [...this.theirs];
    try {
      const open = await this.deps.sessions.stillOpen({ claudeDirId: this.deps.claudeDirId, ids: listed.map(([, theirs]) => theirs) });
      if (this.closed) return;
      const ask: string[] = [];
      const read: string[] = [];
      for (const [id, theirs] of listed) {
        const now = open.get(theirs);
        const status = now && statusOf(now.state);
        const same = status === this.live.get(id)?.status;
        if (same && !this.wroteOn(id, now?.written)) continue;
        if (same && status === 'working') {
          read.push(id);
          this.told.set(id, now!.written!);
        } else ask.push(theirs);
      }
      if (read.length > 0) this.deps.changed(read);
      await this.look(ask);
    } catch (err) {
      if (!this.closed) this.deps.onError(err);
    }
  }

  /** Whether more is written of a live session than was told of. */
  private wroteOn(id: string, written: number | null | undefined): boolean {
    const told = this.told.get(id);
    return told !== undefined && written != null && written !== told;
  }

  /** Without `ids`, at everything. `heard`: the watch named them. */
  private look(ids?: string[], heard = false): Promise<void> {
    if (this.closed || ids?.length === 0) return Promise.resolve();
    if (!this.next) {
      const next: Look = { all: false, ids: new Set(), heard: new Set(), done: Promise.resolve() };
      this.next = next;
      this.queue = this.queue.then(() => {
        this.next = null;
        return this.ask(next);
      });
      next.done = this.queue;
    }
    if (!ids) this.next.all = true;
    for (const id of ids ?? []) {
      this.next.ids.add(id);
      if (heard) this.next.heard.add(id);
    }
    return this.next.done;
  }

  private async ask({ all, ids, heard }: Look): Promise<void> {
    if (this.closed) return;
    const asked = all ? undefined : [...ids];
    try {
      const found = await this.deps.sessions.list({ claudeDirId: this.deps.claudeDirId, ...(asked ? { ids: asked } : {}) });
      if (this.closed) return;
      this.take(found, asked, heard);
      if (!asked) {
        this.complete = true;
        this.deps.onComplete?.();
      }
    } catch (err) {
      if (!this.closed) this.deps.onError(err);
    }
  }

  /** `asked`: the ids the answer is about; absent, it is about all there are. */
  private take(found: TerminalSession[], asked: string[] | undefined, heard: ReadonlySet<string>): void {
    const known = this.deps.index(found);
    const next = new Map(this.live);
    const open = new Map(found.flatMap((session): [string, TerminalSession][] => {
      const id = known.get(session.providerSessionId);
      // Nobody sits at a script's: it is history once it is over, and nothing to go to before.
      return id === undefined || session.state === 'closed' || session.headless ? [] : [[id, session]];
    }));
    for (const [id, theirs] of this.theirs) if (!open.has(id) && (!asked || asked.includes(theirs))) next.delete(id);
    for (const [id, { providerSessionId, cwd, name, state, createdAt, updatedAt }] of open) {
      next.set(id, {
        sessionId: id, pid: null, cwd, name: name ?? '', status: statusOf(state), kind: 'terminal',
        startedAt: Date.parse(createdAt), updatedAt: Date.parse(updatedAt),
      });
      this.theirs.set(id, providerSessionId);
    }
    // Told in the order `SessionRegistry` does, for the reasons it gives.
    const before = this.live;
    for (const [id, session] of next) if (!standsAs(before.get(id), session)) this.emit('upsert', session);
    this.live = next;
    for (const id of before.keys()) {
      if (next.has(id)) continue;
      this.theirs.delete(id);
      this.told.delete(id);
      this.emit('remove', id);
    }
    const news = [...known].filter(([theirs, id]) => this.wroteOn(id, open.get(id)?.written)
      // What everything there is was asked for is no news of each.
      || (asked && ((heard.has(theirs)
        // One of Orbital's own that no other program had is told of by the Runner.
        && (id === theirs || before.has(id) || next.has(id))) || before.get(id)?.status !== next.get(id)?.status))).map(([, id]) => id);
    for (const [id, { written }] of open) if (written !== null && (news.includes(id) || !this.told.has(id))) this.told.set(id, written);
    if (news.length > 0) this.deps.changed(news);
  }
}

const statusOf = (state: TerminalSession['state']) => (state === 'working' ? 'working' : 'idle');

/** Alike but for when it was last written to, which a working one changes all the time. */
const standsAs = (a: LiveSession | undefined, b: LiveSession): boolean =>
  a !== undefined && a.status === b.status && a.cwd === b.cwd && a.name === b.name;
