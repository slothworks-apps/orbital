import { EventEmitter } from 'node:events';
import type { TerminalSession, TerminalSessions } from '../providers/types.js';
import type { LiveSession, Registry } from './registry.js';

/**
 * How often the sessions that are open are looked at again. A program that was
 * killed lets go of its session without a word, and the session would stay
 * locked here.
 */
export const RECHECK_OPEN_MS = 20_000;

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
  private stopWatch: (() => void) | null = null;
  private recheck: NodeJS.Timeout | null = null;
  /** One question at a time, in order: an older answer never lands on a newer one. */
  private queue: Promise<void> = Promise.resolve();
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
      void this.look(this.complete ? ids : undefined, true);
    });
    this.recheck = setInterval(() => { if (this.theirs.size > 0) this.scan(); }, RECHECK_OPEN_MS);
    this.recheck.unref();
  }

  /** Whether a program has the session open now, asked anew. */
  async refresh(sessionId: string): Promise<void> {
    const id = this.theirs.get(sessionId);
    if (id !== undefined) await this.look([id]);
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

  /** `heard`: something was written to them, so there is news even where they stand as before. */
  private look(ids?: string[], heard = false): Promise<void> {
    this.queue = this.queue.then(async () => {
      if (this.closed || ids?.length === 0) return;
      try {
        const found = await this.deps.sessions.list({ claudeDirId: this.deps.claudeDirId, ...(ids ? { ids } : {}) });
        if (this.closed) return;
        this.take(found, ids, heard);
        if (!ids) {
          this.complete = true;
          this.deps.onComplete?.();
        }
      } catch (err) {
        if (!this.closed) this.deps.onError(err);
      }
    });
    return this.queue;
  }

  /** `asked`: the ids the answer is about; absent, it is about all there are. */
  private take(found: TerminalSession[], asked: string[] | undefined, heard: boolean): void {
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
        sessionId: id, pid: null, cwd, name: name ?? '', status: state === 'working' ? 'working' : 'idle', kind: 'terminal',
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
      this.emit('remove', id);
    }
    // One of Orbital's own that no other program had is told of by the Runner.
    const news = [...known].filter(([theirs, id]) => (heard && (id === theirs || before.has(id) || next.has(id))) || before.get(id)?.status !== next.get(id)?.status);
    if (asked && news.length > 0) this.deps.changed(news.map(([, id]) => id));
  }
}

/** Alike but for when it was last written to, which a working one changes all the time. */
const standsAs = (a: LiveSession | undefined, b: LiveSession): boolean =>
  a !== undefined && a.status === b.status && a.cwd === b.cwd && a.name === b.name;
