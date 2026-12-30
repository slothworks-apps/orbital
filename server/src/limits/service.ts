import { eq } from 'drizzle-orm';
import { LIMITS_TOPIC, isWeeklyAllKind, memberLimitsEntries } from '@orbital/shared/limits';
import { DEFAULT_PROVIDER } from '@orbital/shared/providers';
import type { AccountLimits } from '../providers/types.js';
import type { MachineRef } from '@orbital/shared/remote/device';
import type { SenderSession } from '@orbital/shared/sessionMessages';
import type { OrbitalDb } from '../db/database.js';
import { limitWaits, sessions } from '../db/schema.js';
import type { QueryFn } from '../providers/claude/sdk.js';
import type { ChatMessage } from '../types.js';
import { FOLDER_NOT_CONTINUED, deliverOwnTurn, startedTurn, type DeliveryResult } from '../api/delivery.js';
import { FIRST_CLAUDE_DIR_ID, type ClaudeAccount } from '../claudeDirs/paths.js';
import { estimateRunOut } from './estimate.js';
import { LimitHistory } from './history.js';
import {
  AUTO_CONTINUE_KEY,
  CONTINUE_TEXT_KEY,
  LIMITS_BACKGROUND_TICK_MS,
  LIMITS_REFRESH_INTERVAL_MS,
  RESET_GRACE_MS,
  autoContinueOf,
  backgroundReadDue,
  continueTextOf,
  probeResetFor,
  probeWindowFor,
  readUsageAnswer,
  windowKeyOf,
  waitFromLimitHit,
  turnsBySender,
  whatFiringSends,
  workedRecently,
  type ClaudeDirLimits,
  type EventUsage,
  type ExtraUsage,
  type LimitWait,
  type LimitWindow,
  type LimitsSnapshot,
  type RejectedLimit,
} from './logic.js';
import type { SetupQueuedMessage as QueuedMessage } from '@orbital/shared/worktree';

/** A probe that neither answers nor exits gives up after this long. */
export const LIMITS_PROBE_TIMEOUT_MS = 15_000;

/**
 * The longest a wait timer is armed for. A timer does not count time the Mac
 * spent asleep, so a wait due during sleep is caught by the next check after
 * waking rather than by a timer that still thinks it has hours to go.
 */
export const WAIT_CHECK_INTERVAL_MS = 60_000;

/** How long a directory's account, read off its `.claude.json`, is taken as it was. */
export const ACCOUNT_RECHECK_MS = LIMITS_REFRESH_INTERVAL_MS;

/** What the limits need to know about the Claude directories. */
export interface LimitsClaudeDirs {
  /** The configured directories, in the order the view lists them. */
  list(): { id: number; name: string; provider?: string }[];
  /** The environment a probe of this directory runs under (`claudeDirEnv`). */
  envFor(claudeDirId: number): Record<string, string> | undefined;
  /** The directory whose plan a session uses; null for one of a provider whose plans are not known. */
  dirOf(sessionId: string): number | null;
  /**
   * The account the directory is signed in to (`readAccount`), or null when
   * there is no such directory. Absent, every directory's account is
   * unknown and each is read on its own.
   */
  accountOf?(claudeDirId: number): ClaudeAccount | null;
  /**
   * How the plan of another provider's profile is read, its account first,
   * so that `accountOf` knows whose it is; null for Claude's, which is
   * probed. Such a plan is read with an API key of Claude's too.
   */
  readerOf?(claudeDirId: number): { account(): Promise<unknown>; limits(): Promise<AccountLimits> } | null;
}

const SINGLE_DIR: LimitsClaudeDirs = {
  list: () => [{ id: FIRST_CLAUDE_DIR_ID, name: '' }],
  envFor: () => undefined,
  dirOf: () => FIRST_CLAUDE_DIR_ID,
};

/**
 * One account's last reading of its plan, and the read in flight. Every
 * directory of the account on this device shares it (spec
 * 2026-10-20-limit-suns-design § 1); a directory whose account is unknown
 * has one of its own.
 */
interface AccountReading {
  windows: LimitWindow[];
  extraUsage: ExtraUsage | null;
  /** False once the server said plan limits do not apply to this account. */
  serverTracked: boolean;
  readAt: number | null;
  /** When a read last started, good or not: what the background reading paces itself by. */
  attemptedAt: number | null;
  stale: boolean;
  /** `ProbeReading.weeklyStartedAt` of the last good read. */
  weeklyStartedAt: number | null;
  /** `ProbeReading.plan` of the last good read. */
  plan: string | null;
  refreshing: Promise<void> | null;
}

/** Another member's last limits, as `FederationService` keeps them. */
export interface MemberLimits {
  machine: MachineRef;
  /** The member's own directories, as it answered them; unchecked. */
  dirs: unknown[];
}

/** What the limits ask of the other members of the group (`FederationService`). */
export interface LimitsMembers {
  /** Every member's last limits, an offline member's included. */
  limits(): MemberLimits[];
  /** Every live member reads again; settles once each answered or failed. */
  refreshLimits(): Promise<void>;
}

/** One stored wait, as this service holds it. */
interface StoredWait {
  sessionId: string;
  resetsAt: number;
  windowKind: string;
  windowLabel: string;
  cancelled: boolean;
  queued: QueuedMessage[];
}

export interface LimitsServiceDeps {
  db: OrbitalDb;
  hub: { publish(topic: string, payload: Record<string, unknown>): void };
  settings: { get(key: string): string };
  queryFn: QueryFn;
  /**
   * False with an API key: Claude has no plan windows, the probe never runs
   * and no session on Claude ever waits.
   */
  tracked: boolean;
  cwd?: string;
  claudeExecutablePath?: string | null;
  /**
   * The Claude directories, each with its own account and so its own plan
   * (spec 2026-10-04-multiple-claude-directories-design § 5). Absent (tests),
   * one directory, `FIRST_CLAUDE_DIR_ID`, probed in the SDK's default
   * environment.
   */
  claudeDirs?: LimitsClaudeDirs;
  /** Republishes one session's snapshot — `limitWait` rides on it. */
  republish: (sessionId: string) => void;
  /** Records a failure in the error log; never announced. */
  onError?: (err: unknown, during: string, sessionId?: string) => void;
  /**
   * The directories with a session working now, Orbital's or a terminal's.
   * Their plans are read in the background while they work and for
   * `LIMITS_TRAILING_READ_MS` after (spec 2026-10-20-limit-suns-design § 2).
   * Absent, nothing is read in the background.
   */
  workingDirs?: () => Iterable<number>;
  now?: () => number;
}

/**
 * Usage limits, server side (spec 2026-10-03-usage-limits-design): the
 * probe's cached answer and its refresh, and the waits — made when a turn ends
 * on the limit, stored, and fired at the window's reset.
 *
 * `deliver` is assigned by the routes, which own the one path into a
 * session (send if live, revive if not). `start()` is called once it is.
 */
export class LimitsService {
  deliver?: (sessionId: string, text: string, attachments: string[], from?: SenderSession) => Promise<DeliveryResult>;
  /**
   * Whether a session is hidden, its provider being switched off: its wait is
   * held, and fires once it is shown (`shownAgain`). Assigned once that is known.
   */
  isHidden: ((sessionId: string) => boolean) | null = null;
  /** The other members' limits, merged into this device's answer; assigned once the federation exists. */
  members?: LimitsMembers;

  private deps: LimitsServiceDeps;
  private now: () => number;
  private waits = new Map<string, StoredWait>();
  /** Per account (`readingKey`), made on first use. */
  private readings = new Map<string, AccountReading>();
  /** What was last read of a directory that is gone, for the sessions that go on in it hidden. */
  private lastWindows = new Map<number, LimitWindow[]>();
  /** The reads of other providers' profiles, from the account on. */
  private preparing = new Map<number, Promise<void>>();
  /** Each directory's account as last read, and when. */
  private accounts = new Map<number, { account: ClaudeAccount; at: number }>();
  /** When each directory was last seen with a session working. */
  private lastWorking = new Map<number, number>();
  private history: LimitHistory;
  private dirs: LimitsClaudeDirs;
  private watchTimer: ReturnType<typeof setInterval> | null = null;
  private backgroundTimer: ReturnType<typeof setInterval> | null = null;
  private waitTimer: ReturnType<typeof setTimeout> | null = null;
  private firing: Promise<void> | null = null;
  private started = false;
  private disposed = false;
  private seq = 0;

  constructor(deps: LimitsServiceDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.dirs = deps.claudeDirs ?? SINGLE_DIR;
    this.history = new LimitHistory(deps.db);
  }

  // ---- Lifecycle --------------------------------------------------------

  /** Reads the stored waits. */
  load(): void {
    this.waits.clear();
    for (const row of this.deps.db.select().from(limitWaits).all()) {
      this.waits.set(row.sessionId, {
        sessionId: row.sessionId,
        resetsAt: row.resetsAt,
        windowKind: row.windowKind,
        windowLabel: row.windowLabel,
        cancelled: row.cancelled === 1,
        queued: Array.isArray(row.queued) ? row.queued : [],
      });
    }
  }

  /** Arms the wait timer, where an overdue wait fires at once, and the background reading. */
  start(): void {
    this.started = true;
    this.schedule();
    this.dirsChanged();
  }

  /** The directories, or what reads them, changed: the background reading runs while there is a plan to read. */
  dirsChanged(): void {
    if (!this.started || this.disposed || !this.deps.workingDirs) return;
    const needed = this.deps.tracked || this.dirs.list().some(({ id }) => this.readerOf(id) !== null);
    if (!needed) this.stopBackground();
    else if (!this.backgroundTimer) {
      this.backgroundTimer = setInterval(() => {
        try {
          this.backgroundTick();
        } catch (err) {
          this.deps.onError?.(err, 'reading the plan limits in the background');
        }
      }, LIMITS_BACKGROUND_TICK_MS);
      (this.backgroundTimer as unknown as { unref?: () => void }).unref?.();
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.waitTimer) clearTimeout(this.waitTimer);
    this.waitTimer = null;
    this.stopBackground();
    this.unwatch();
  }

  private stopBackground(): void {
    if (this.backgroundTimer) clearInterval(this.backgroundTimer);
    this.backgroundTimer = null;
  }

  // ---- The limits view --------------------------------------------------

  /**
   * Every configured directory's reading, each with the waits of its own
   * sessions, and after them every other member's directories, tagged with
   * their `machine`. `own` leaves the members out: the answer to a request
   * that came over a channel is this device's alone.
   */
  snapshot(own = false): LimitsSnapshot {
    const dirs = this.dirs.list().map((dir) => this.dirSnapshot(dir.id, dir.name, dir.provider ?? DEFAULT_PROVIDER));
    if (own || !this.members) return { dirs };
    return { dirs: [...dirs, ...this.members.limits().flatMap(memberDirs)] };
  }

  /** Whether the directory's account can have plan windows at all. */
  private isTracked(claudeDirId: number): boolean {
    return this.deps.tracked || this.readerOf(claudeDirId) !== null;
  }

  private readerOf(claudeDirId: number) {
    return this.dirs.readerOf?.(claudeDirId) ?? null;
  }

  private dirSnapshot(id: number, name: string, provider: string): ClaudeDirLimits {
    const key = this.readingKey(id);
    const r = this.reading(key);
    const tracked = this.isTracked(id) && r.serverTracked;
    const account = this.accountOf(id);
    return {
      id,
      name,
      provider,
      account: account.email,
      accountId: account.id,
      plan: r.plan,
      tracked,
      readAt: r.readAt === null ? null : new Date(r.readAt).toISOString(),
      stale: r.stale,
      windows: tracked ? r.windows.map((w) => this.withEstimate(key, r, w)) : [],
      extraUsage: tracked ? r.extraUsage : null,
      waits: [...this.waits.values()]
        .filter((w) => this.dirs.dirOf(w.sessionId) === id)
        .sort((a, b) => a.resetsAt - b.resetsAt)
        .map((w) => ({
          sessionId: w.sessionId,
          title: this.titleOf(w.sessionId),
          resetsAt: new Date(w.resetsAt).toISOString(),
          windowLabel: w.windowLabel,
          willContinue: this.willContinue(w),
        })),
    };
  }

  /** The window with its run-out estimate, from the account's readings of it. */
  private withEstimate(key: string, r: AccountReading, w: LimitWindow): LimitWindow {
    const resetsAt = w.resetsAt === null ? null : Date.parse(w.resetsAt);
    const estimate = r.readAt === null ? null : estimateRunOut({
      kind: w.kind,
      percent: w.percent,
      resetsAt: resetsAt !== null && Number.isFinite(resetsAt) ? resetsAt : null,
      readAt: r.readAt,
      startedAt: isWeeklyAllKind(w.kind) ? r.weeklyStartedAt : null,
      stale: r.stale,
      now: this.now(),
    }, this.history.readings(key, windowKeyOf(w)));
    return { ...w, estimate };
  }

  /** The cached answer at once; a read behind it for each account whose answer is older than the interval. */
  get(own = false): LimitsSnapshot {
    for (const { id } of this.dirs.list()) {
      const { readAt } = this.reading(this.readingKey(id));
      if (readAt === null || this.now() - readAt >= LIMITS_REFRESH_INTERVAL_MS) void this.refresh(id);
    }
    return this.snapshot(own);
  }

  /** Reads again here and, unless `own`, on every live member; settles once all are read or failed. */
  async refreshAll(own = false): Promise<void> {
    await Promise.all([this.refresh(), own ? undefined : this.members?.refreshLimits()]);
  }

  /**
   * Reads the probe again — one directory's account, or every account's
   * when none is named. Concurrent callers share one read per account, under
   * the login of the directory that asked first. Never rejects: most
   * callers do not wait on it, so whatever fails is recorded instead.
   */
  refresh(claudeDirId?: number): Promise<void> {
    try {
      if (claudeDirId === undefined) {
        return Promise.all(this.dirs.list().map(({ id }) => this.refresh(id))).then(() => undefined);
      }
      if (!this.isTracked(claudeDirId)) return Promise.resolve();
      return this.read(claudeDirId);
    } catch (err) {
      this.deps.onError?.(err, 'reading the plan limits');
      return Promise.resolve();
    }
  }

  /** `refresh` of one directory; may throw before its read starts. */
  private read(claudeDirId: number): Promise<void> {
    const other = this.readerOf(claudeDirId);
    if (!other) return this.readInto(claudeDirId, async () => readUsageAnswer(await this.probe(claudeDirId)));
    // Whose reading it is has to be known before there is one to put it in.
    const under = this.preparing.get(claudeDirId);
    if (under) return under;
    const read = other.account()
      .then(() => this.readInto(claudeDirId, async () => ({ ...await other.limits(), extraUsage: null, weeklyStartedAt: null })))
      .catch((err) => this.deps.onError?.(err, 'reading the plan limits'))
      .finally(() => this.preparing.delete(claudeDirId));
    this.preparing.set(claudeDirId, read);
    return read;
  }

  private readInto(claudeDirId: number, ask: () => Promise<ReturnType<typeof readUsageAnswer>>): Promise<void> {
    const key = this.readingKey(claudeDirId, true);
    const r = this.reading(key);
    if (r.refreshing) return r.refreshing;
    const wasStale = r.stale;
    r.attemptedAt = this.now();
    r.refreshing = ask()
      .then((reading) => {
        const at = this.now();
        r.serverTracked = reading.tracked;
        r.windows = reading.windows;
        r.extraUsage = reading.extraUsage;
        r.weeklyStartedAt = reading.weeklyStartedAt;
        r.plan = reading.plan;
        r.readAt = at;
        r.stale = false;
        this.recordWindows(key, reading.windows, at);
      })
      .catch((err) => {
        r.stale = true;
        // One line per outage, not one per read; none for a directory that went away meanwhile (`forgetDir`), and what was asked with it.
        if (!wasStale && this.readings.get(key) === r) this.deps.onError?.(err, 'reading the plan limits');
      })
      .finally(() => {
        r.refreshing = null;
        this.publishLimits();
      })
      // Only the error log itself failing gets here: there is nowhere left to tell.
      .catch(() => {});
    return r.refreshing;
  }

  /** A directory was removed, or its provider switched off: its reading goes with it, unless another directory of its account still reads it. */
  forgetDir(claudeDirId: number): void {
    const key = this.readingKey(claudeDirId);
    this.lastWindows.set(claudeDirId, this.reading(key).windows);
    this.accounts.delete(claudeDirId);
    this.lastWorking.delete(claudeDirId);
    if (!this.dirs.list().some(({ id }) => id !== claudeDirId && this.readingKey(id) === key)) this.readings.delete(key);
    this.publishLimits();
  }

  /** The other members' limits changed: the snapshot goes out again. */
  membersChanged(): void {
    this.publishLimits();
  }

  private reading(key: string): AccountReading {
    let r = this.readings.get(key);
    if (!r) {
      r = {
        windows: [], extraUsage: null, serverTracked: true, readAt: null, attemptedAt: null, stale: false, plan: null,
        weeklyStartedAt: null, refreshing: null,
      };
      this.readings.set(key, r);
    }
    return r;
  }

  /**
   * The directory's account, read again once `ACCOUNT_RECHECK_MS` old — or
   * at once with `fresh`, before a probe, so a directory signed in to
   * another account is read as that one.
   */
  private accountOf(claudeDirId: number, fresh = false): ClaudeAccount {
    if (!this.dirs.accountOf) return { email: null, id: null };
    // Another provider's is held where it was read (`readerOf`).
    const held = this.readerOf(claudeDirId) ? undefined : this.accounts.get(claudeDirId);
    if (held && !fresh && this.now() - held.at < ACCOUNT_RECHECK_MS) return held.account;
    const read = this.dirs.accountOf(claudeDirId);
    const account = { email: read?.email?.trim().toLowerCase() || null, id: read?.id?.trim() || null };
    this.accounts.set(claudeDirId, { account, at: this.now() });
    return account;
  }

  /**
   * What an account's reading and history are kept under: the account and
   * its organization, else the e-mail (an account whose ids are not read),
   * else the directory's own.
   */
  private readingKey(claudeDirId: number, fresh = false): string {
    const account = this.accountOf(claudeDirId, fresh);
    // An account of another provider always has an id where its e-mail is known.
    return account.id ?? account.email ?? `dir:${claudeDirId}`;
  }

  /** Every window with a reset goes into the history. */
  private recordWindows(key: string, windows: LimitWindow[], at: number): void {
    for (const w of windows) {
      const resetsAt = w.resetsAt === null ? NaN : Date.parse(w.resetsAt);
      if (Number.isFinite(resetsAt)) this.recordReading(key, windowKeyOf(w), w.percent, resetsAt, at);
    }
  }

  private recordReading(key: string, window: string, percent: number, resetsAt: number, at: number): void {
    try {
      this.history.record(key, window, percent, resetsAt, at);
    } catch (err) {
      this.deps.onError?.(err, 'keeping a plan limits reading');
    }
  }

  /**
   * The background reading (spec 2026-10-20-limit-suns-design § 2): each
   * account of a directory with a session working, or one that stopped less
   * than `LIMITS_TRAILING_READ_MS` ago, is read once its last read is
   * `LIMITS_REFRESH_INTERVAL_MS` old.
   */
  backgroundTick(): void {
    if (this.disposed) return;
    const now = this.now();
    for (const id of this.deps.workingDirs?.() ?? []) this.lastWorking.set(id, now);
    for (const { id } of this.dirs.list()) {
      const lastWorking = this.lastWorking.get(id) ?? null;
      // First what costs nothing: an idle tick reads no `.claude.json`.
      if (!workedRecently(lastWorking, now) || !this.isTracked(id)) continue;
      const r = this.reading(this.readingKey(id));
      if (r.refreshing || !backgroundReadDue(lastWorking, r.attemptedAt, now)) continue;
      void this.refresh(id);
    }
  }

  /** Someone opened the view: read now and every interval until `unwatch`. */
  watch(): void {
    if (this.watchTimer || !(this.deps.tracked || this.dirs.readerOf)) return;
    void this.refresh();
    this.watchTimer = setInterval(() => void this.refresh(), LIMITS_REFRESH_INTERVAL_MS);
    (this.watchTimer as unknown as { unref?: () => void }).unref?.();
  }

  unwatch(): void {
    if (this.watchTimer) clearInterval(this.watchTimer);
    this.watchTimer = null;
  }

  /**
   * A running session's agent reported its limits: its own directory's plan
   * is read again, and a use the report carries is a reading of its window
   * at no cost.
   */
  rateLimitEvent(sessionId: string, usage: EventUsage | null = null): void {
    const dir = this.dirs.dirOf(sessionId);
    if (dir === null || this.isHidden?.(sessionId) || !this.isTracked(dir)) return;
    if (usage) {
      const key = this.readingKey(dir);
      const w = probeWindowFor(usage.rateLimitType, this.reading(key).windows);
      const probed = w?.resetsAt ? Date.parse(w.resetsAt) : NaN;
      const resetsAt = usage.resetsAt ?? (Number.isFinite(probed) ? probed : null);
      if (w && resetsAt !== null) this.recordReading(key, windowKeyOf(w), usage.percent, resetsAt, this.now());
    }
    void this.refresh(dir);
  }

  // ---- Waits ------------------------------------------------------------

  waitFor(sessionId: string): LimitWait | null {
    const w = this.waits.get(sessionId);
    if (!w) return null;
    return {
      resetsAt: new Date(w.resetsAt).toISOString(),
      windowKind: w.windowKind,
      windowLabel: w.windowLabel,
      cancelled: w.cancelled,
      willContinue: this.willContinue(w),
      queued: w.queued.map((q) => q.text),
      autoContinue: autoContinueOf(this.deps.settings.get(AUTO_CONTINUE_KEY)),
      continueText: continueTextOf(this.deps.settings.get(CONTINUE_TEXT_KEY)),
    };
  }

  isWaiting(sessionId: string): boolean {
    return this.waits.has(sessionId);
  }

  /**
   * A main turn ended after a rejected event. Makes the wait when the turn
   * ended on the limit error and a reset time is known — from the event, else
   * from a fresh read of the plan. A wait already standing keeps what the user
   * queued on it. True when a wait was made.
   *
   * A hidden session's provider is asked nothing: its last reading has the
   * reset, and without one the wait is over once the session is shown. If the
   * limit still holds then, the session runs into it again and is told until when.
   */
  async limitHit(sessionId: string, rejected: RejectedLimit, turnError: string | null): Promise<boolean> {
    if (turnError !== 'rate_limit') return false;
    // The session's own account's windows: a work session waits for the
    // work plan's reset, not the personal one's.
    const dir = this.dirs.dirOf(sessionId);
    const hidden = this.isHidden?.(sessionId) === true;
    if (dir === null ? !this.deps.tracked : !hidden && !this.isTracked(dir)) return false;
    if (rejected.resetsAt === null && dir !== null && !hidden) await this.refresh(dir);
    const made = waitFromLimitHit(rejected, turnError, (type) =>
      dir === null ? null
        : hidden ? probeResetFor(type, this.lastWindows.get(dir) ?? []) ?? this.now()
          : probeResetFor(type, this.reading(this.readingKey(dir)).windows));
    if (!made) return false;
    const prior = this.waits.get(sessionId);
    this.store({
      sessionId,
      resetsAt: made.resetsAt,
      windowKind: made.windowKind,
      windowLabel: made.windowLabel,
      cancelled: false,
      queued: prior?.queued ?? [],
    }, prior === undefined);
    this.changed(sessionId);
    this.schedule();
    return true;
  }

  /** A message written to a waiting session: kept for the reset. False when there is no wait. */
  queue(sessionId: string, text: string, attachments?: string[], from?: SenderSession): boolean {
    const w = this.waits.get(sessionId);
    if (!w) return false;
    w.queued = [...w.queued, { text, ...(attachments?.length ? { attachments } : {}), ...(from ? { from } : {}) }];
    this.deps.db.update(limitWaits).set({ queued: w.queued }).where(eq(limitWaits.sessionId, sessionId)).run();
    this.changed(sessionId);
    return true;
  }

  /** Cancel (true) or Undo (false) auto-continue for this wait. False when there is no wait. */
  setCancelled(sessionId: string, cancelled: boolean): boolean {
    const w = this.waits.get(sessionId);
    if (!w) return false;
    if (w.cancelled !== cancelled) {
      w.cancelled = cancelled;
      this.deps.db.update(limitWaits).set({ cancelled: cancelled ? 1 : 0 })
        .where(eq(limitWaits.sessionId, sessionId)).run();
      this.changed(sessionId);
    }
    return true;
  }

  /**
   * The auto-continue switch or the continuation text changed. Both apply to
   * sessions already waiting, so each one is republished with its new
   * `willContinue`, `autoContinue` and `continueText`.
   */
  settingsChanged(): void {
    for (const sessionId of this.waits.keys()) this.deps.republish(sessionId);
    this.publishLimits();
  }

  /** The session ended: its wait goes, unfired. */
  drop(sessionId: string): void {
    if (!this.remove(sessionId)) return;
    this.changed(sessionId);
    this.schedule();
  }

  /** Fires every wait that is due. Concurrent calls share one pass. */
  fireDue(): Promise<void> {
    if (this.firing) return this.firing;
    this.firing = (async () => {
      const now = this.now();
      const due = [...this.waits.values()].filter((w) => w.resetsAt + RESET_GRACE_MS <= now);
      // Asked as each one's turn comes: the switch can go off while another is delivered.
      for (const w of due) if (!this.isHidden?.(w.sessionId)) await this.fire(w);
    })().finally(() => {
      this.firing = null;
      this.schedule();
    });
    return this.firing;
  }

  /** Sessions that were hidden are shown: what came due meanwhile fires now. */
  shownAgain(): void {
    this.schedule();
  }

  // ---- Internals --------------------------------------------------------

  private willContinue(w: StoredWait): boolean {
    return autoContinueOf(this.deps.settings.get(AUTO_CONTINUE_KEY)) && !w.cancelled;
  }

  private titleOf(sessionId: string): string {
    return this.deps.db.select({ title: sessions.title }).from(sessions)
      .where(eq(sessions.id, sessionId)).get()?.title ?? '';
  }

  private store(w: StoredWait, isNew: boolean): void {
    this.waits.set(w.sessionId, w);
    const values = {
      resetsAt: w.resetsAt, windowKind: w.windowKind, windowLabel: w.windowLabel,
      cancelled: w.cancelled ? 1 : 0, queued: w.queued,
    };
    this.deps.db.insert(limitWaits)
      .values({ sessionId: w.sessionId, createdAt: this.now(), ...values })
      .onConflictDoUpdate({ target: limitWaits.sessionId, set: isNew ? { ...values, createdAt: this.now() } : values })
      .run();
  }

  private remove(sessionId: string): boolean {
    const had = this.waits.delete(sessionId);
    this.deps.db.delete(limitWaits).where(eq(limitWaits.sessionId, sessionId)).run();
    return had;
  }

  private changed(sessionId: string): void {
    this.deps.republish(sessionId);
    this.publishLimits();
  }

  /** The snapshot goes out; a snapshot that cannot be made is recorded, never thrown at the change that asked. */
  private publishLimits(): void {
    if (this.disposed) return;
    try {
      this.deps.hub.publish(LIMITS_TOPIC, { event: 'limits', limits: this.snapshot() });
    } catch (err) {
      this.deps.onError?.(err, 'publishing the plan limits');
    }
  }

  private schedule(): void {
    if (this.waitTimer) clearTimeout(this.waitTimer);
    this.waitTimer = null;
    if (!this.started || this.disposed) return;
    let earliest = Infinity;
    for (const w of this.waits.values()) if (!this.isHidden?.(w.sessionId)) earliest = Math.min(earliest, w.resetsAt + RESET_GRACE_MS);
    if (earliest === Infinity) return;
    const delay = Math.max(0, Math.min(earliest - this.now(), WAIT_CHECK_INTERVAL_MS));
    this.waitTimer = setTimeout(() => {
      this.waitTimer = null;
      void this.fireDue();
    }, delay);
    (this.waitTimer as unknown as { unref?: () => void }).unref?.();
  }

  /**
   * One wait firing (spec § Firing): it ends first — so a send that hits the
   * limit again can make a new one — then sends what `whatFiringSends` says,
   * and leaves the divider on the session's topic.
   */
  private async fire(w: StoredWait): Promise<void> {
    this.remove(w.sessionId);
    const row = this.deps.db.select({ endedAt: sessions.endedAt }).from(sessions)
      .where(eq(sessions.id, w.sessionId)).get();
    if (!row || row.endedAt !== null) {
      this.changed(w.sessionId);
      return;
    }
    const settings = {
      autoContinue: autoContinueOf(this.deps.settings.get(AUTO_CONTINUE_KEY)),
      continueText: continueTextOf(this.deps.settings.get(CONTINUE_TEXT_KEY)),
    };
    const turns = w.queued.length > 0 ? turnsBySender(w.queued) : [[]];
    const sends = turns.flatMap((queued) => {
      const send = whatFiringSends({ cancelled: w.cancelled, queued }, settings);
      return send ? [{ ...send, from: queued[0]?.from }] : [];
    });
    const topic = `session:${w.sessionId}`;
    const resetsAt = new Date(w.resetsAt).toISOString();
    const seq = ++this.seq;
    // Dated before the delivery and published ahead of the sent turn, but
    // made after it: "· continued" is said only of a turn that started (a
    // session whose folder is gone starts none).
    const noticeAt = new Date(this.now()).toISOString();
    const sent: string[] = [];
    const sentTurns: Record<string, unknown>[] = [];
    const { deliver } = this;
    for (const [i, send] of deliver ? sends.entries() : []) {
      try {
        const delivery = await deliverOwnTurn(
          (id, text) => deliver!(id, text, send.attachments, ...(send.from ? [send.from] : [])),
          (_id, payload) => { sentTurns.push(payload); },
          { sessionId: w.sessionId, text: send.text, id: `${w.sessionId}:limit-sent:${seq}${i > 0 ? `:${i}` : ''}`, from: send.from },
          this.now,
        );
        if (startedTurn(delivery.outcome)) sent.push(send.text);
        if (delivery.outcome === 'folder_missing') {
          this.deps.onError?.(new Error(FOLDER_NOT_CONTINUED), 'continuing after a usage limit reset', w.sessionId);
        }
      } catch (err) {
        this.deps.onError?.(err, 'continuing after a usage limit reset', w.sessionId);
      }
    }
    const continued = sent.length > 0;
    const notice: ChatMessage = {
      id: `${w.sessionId}:limit-reset:${seq}`,
      role: 'notice',
      timestamp: noticeAt,
      text: continued ? 'Limit reset · continued' : 'Limit reset',
      notice: {
        level: 'info',
        kind: 'limit_reset',
        limitReset: { resetsAt, windowLabel: w.windowLabel, continued, sent: continued ? sent.join('\n\n') : null },
      },
    };
    this.deps.hub.publish(topic, { event: 'message', message: notice });
    for (const turn of sentTurns) this.deps.hub.publish(topic, turn);
    this.changed(w.sessionId);
  }

  private async probe(claudeDirId: number): Promise<unknown> {
    // Never yields, so the CLI parks on stdin and no turn is ever billed —
    // the model catalogue's probe (adr models-come-from-the-sdk).
    async function* silent(): AsyncGenerator<never> {
      await new Promise<never>(() => {});
    }
    const options: Record<string, unknown> = {
      cwd: this.deps.cwd ?? process.cwd(),
      permissionMode: 'plan',
      persistSession: false,
    };
    if (this.deps.claudeExecutablePath) options.pathToClaudeCodeExecutable = this.deps.claudeExecutablePath;
    const env = this.dirs.envFor(claudeDirId);
    if (env) options.env = env;
    const q = this.deps.queryFn({ prompt: silent(), options });
    try {
      const ask = q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
      if (!ask) throw new Error('this Claude Code cannot report usage');
      return await withTimeout(ask.call(q, { skipBehaviors: true }), LIMITS_PROBE_TIMEOUT_MS);
    } finally {
      try {
        await q.return?.(undefined);
      } catch {
        // The probe process is done with either way.
      }
    }
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`limits probe timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, expiry]).finally(() => clearTimeout(timer));
}

/**
 * A member's directories as this device's answer carries them
 * (`memberLimitsEntries`): tagged with the member's `machine`, and stale and
 * with no estimate while the member is offline.
 */
export function memberDirs({ machine, dirs }: MemberLimits): ClaudeDirLimits[] {
  return memberLimitsEntries<ClaudeDirLimits, MachineRef>(dirs, machine, { offline: !machine.online });
}
