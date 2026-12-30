import { EventEmitter } from 'node:events';
import { DELIVERY_SETTING, type SessionDelivery } from '@orbital/shared/delivery';
import { GitCommands } from '../worktree/git.js';
import { lookupPr as realLookupPr, type BranchPr, type PrLookup } from './branchStatus.js';
import { trunkOf } from './branchStatusStore.js';
import { defaultBranchOf } from './gitState.js';
import type { GitStore } from './store.js';

/**
 * Quiet time before a reading is taken. A turn often ends only for a moment,
 * and an index write comes with others. Well under `NEEDS_INPUT_SETTLE_MS`,
 * so a notification can usually say what the reading found.
 */
export const DELIVERY_QUIET_MS = 400;
/** How often every followed session is read again. */
export const DELIVERY_INTERVAL_MS = 5 * 60_000;
/** A focus skips a session looked up more recently than this. */
export const DELIVERY_FRESH_MS = 30_000;

/** What the working tree has that the pull request does not. */
export interface TreeDelta {
  uncommittedFiles: number;
  missingCommits: number;
}

/** One session that finished its turn and waits for the user's next move. */
interface Followed {
  root: string | null;
  /** The branch `pr` was looked up for. */
  branch: string | null;
  pr: BranchPr | null;
  delta: TreeDelta | null;
  /** When the pull request was last asked for. */
  askedAt: number;
  timer: ReturnType<typeof setTimeout> | null;
  /** The held or running read asks for the pull request too. */
  wantsPr: boolean;
  reading: boolean;
  again: boolean;
}

export interface DeliveryStoreOptions {
  git: GitStore;
  settings: { get(key: string): string };
  /** The tree the session works in now. */
  cwdOf: (sessionId: string) => string | undefined;
  /** Injected so no test spawns `git` or `gh`. */
  lookupPr?: (root: string, branch: string) => Promise<PrLookup>;
  readDelta?: (root: string, pr: BranchPr) => Promise<TreeDelta | null>;
  defaultBranch?: (commonDir: string) => string | null;
}

/**
 * What the pull request `pr` lacks of the tree at `root`; null when git gave
 * no answer.
 *
 * An open pull request has what was pushed: its own head as GitHub knows it,
 * or any remote branch, which is newer right after a push. A merged one takes
 * no more commits, so pushed or not, whatever is neither in it nor in its
 * base is missing. A squash merge leaves the branch's commits outside the
 * base, which is why its head is asked about as well.
 */
export async function readDelta(root: string, pr: BranchPr, cmd = new GitCommands()): Promise<TreeDelta | null> {
  const uncommittedFiles = await cmd.uncommittedFiles(root);
  if (uncommittedFiles === null) return null;
  // The head may be a commit this clone never fetched (GitHub's "Update branch").
  const head = pr.head && (await cmd.resolves(root, pr.head)) ? pr.head : null;
  // Then nothing here says what a merged pull request took in: claim nothing.
  if (pr.state === 'merged' && !head) return { uncommittedFiles, missingCommits: 0 };
  const missingCommits = await cmd.commitsBeyond(root, [
    ...(head ? [head] : []),
    pr.state === 'merged' ? `--remotes=*/${pr.base}` : '--remotes',
  ]);
  return missingCommits === null ? null : { uncommittedFiles, missingCommits };
}

/**
 * The pull request beside DONE, per session (spec
 * 2026-12-30-done-says-pull-request-design). `BranchStatusStore` reads only
 * the trees a window has open; this follows every session that finished its
 * turn, and reads each far less often.
 *
 * Emits `change` (sessionId) when what `get` returns moved. Switched off it
 * spawns nothing; it still knows who is DONE, so switching on can start.
 */
export class DeliveryStore extends EventEmitter {
  private followed = new Map<string, Followed>();
  private readonly git: GitStore;
  private readonly opts: DeliveryStoreOptions;
  private readonly lookupPr: NonNullable<DeliveryStoreOptions['lookupPr']>;
  private readonly readDelta: NonNullable<DeliveryStoreOptions['readDelta']>;
  private readonly defaultBranch: NonNullable<DeliveryStoreOptions['defaultBranch']>;
  private interval: ReturnType<typeof setInterval> | null = null;
  private sweeping = false;
  private closed = false;
  private onHead = (root: string) => this.each(root, (id, f) => this.headMoved(id, f));
  private onIndex = (root: string) => this.each(root, (id, f) => { if (f.pr) this.schedule(id, f, false); });

  constructor(opts: DeliveryStoreOptions) {
    super();
    this.opts = opts;
    this.git = opts.git;
    this.lookupPr = opts.lookupPr ?? ((root, branch) => realLookupPr(root, branch));
    this.readDelta = opts.readDelta ?? ((root, pr) => readDelta(root, pr));
    this.defaultBranch = opts.defaultBranch ?? defaultBranchOf;
    this.git.on('change', this.onHead);
    this.git.on('index', this.onIndex);
  }

  /** What the session payload carries, or undefined. */
  get(sessionId: string): SessionDelivery | undefined {
    const f = this.followed.get(sessionId);
    if (!f?.pr || !f.delta || !this.enabled()) return undefined;
    const { state, number } = f.pr;
    return state === 'closed' ? undefined : { pr: state, number, ...f.delta };
  }

  /** The session finished its turn: read what it handed over. */
  follow(sessionId: string): void {
    if (this.closed || this.followed.has(sessionId)) return;
    const f: Followed = {
      root: null, branch: null, pr: null, delta: null, askedAt: 0,
      timer: null, wantsPr: false, reading: false, again: false,
    };
    this.followed.set(sessionId, f);
    this.arm();
    this.schedule(sessionId, f, true);
  }

  /** The session works again, asks something, sleeps or is gone: the reading goes with it. */
  unfollow(sessionId: string): void {
    const f = this.followed.get(sessionId);
    if (!f) return;
    const shown = this.get(sessionId) !== undefined;
    if (f.timer) clearTimeout(f.timer);
    this.followed.delete(sessionId);
    this.arm();
    if (shown) this.emit('change', sessionId);
  }

  /** The app regained focus: look again, at what was not looked at just now. */
  refreshAll(): void {
    void this.sweep(DELIVERY_FRESH_MS);
  }

  /**
   * The header looked the open session's pull request up on its own, more
   * often: take its answer, so the two never disagree.
   */
  headerRead(root: string, pr: BranchPr | undefined): void {
    if (!pr) return;
    this.each(root, (id, f) => {
      if (f.pr?.number === pr.number && f.pr.state === pr.state && f.pr.head === pr.head) return;
      const branch = this.branchOf(root);
      if (branch === null) return;
      this.apply(id, f, () => {
        if (f.pr?.number !== pr.number) f.delta = null;
        f.pr = pr;
        f.branch = branch;
      });
      this.schedule(id, f, false);
    });
  }

  settingsChanged(): void {
    this.arm();
    for (const [id, f] of this.followed) {
      if (this.enabled()) this.schedule(id, f, true);
      else if (f.timer) {
        clearTimeout(f.timer);
        f.timer = null;
      }
      this.emit('change', id);
    }
  }

  close(): void {
    this.closed = true;
    this.git.off('change', this.onHead);
    this.git.off('index', this.onIndex);
    for (const f of this.followed.values()) if (f.timer) clearTimeout(f.timer);
    this.followed.clear();
    this.arm();
  }

  private enabled(): boolean {
    return this.opts.settings.get(DELIVERY_SETTING) === 'true';
  }

  /** The interval runs only while there is someone to read and the switch is on. */
  private arm(): void {
    const wanted = !this.closed && this.enabled() && this.followed.size > 0;
    if (wanted && !this.interval) {
      this.interval = setInterval(() => void this.sweep(0), DELIVERY_INTERVAL_MS);
      this.interval.unref();
    } else if (!wanted && this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
  }

  private each(root: string, fn: (id: string, f: Followed) => void): void {
    for (const [id, f] of this.followed) if (f.root === root) fn(id, f);
  }

  private headMoved(id: string, f: Followed): void {
    if (this.git.treeOf(f.root!)?.location?.ref === f.branch) return;
    // The old branch's pull request says nothing about the new one.
    this.apply(id, f, () => { f.pr = null; f.delta = null; });
    this.schedule(id, f, true);
  }

  /** The branch a pull request can be looked up for: none on the default branch or a detached HEAD. */
  private branchOf(root: string): string | null {
    const trunk = trunkOf(this.git, root, this.defaultBranch);
    return !trunk || trunk.onTrunk ? null : trunk.ref;
  }

  private schedule(id: string, f: Followed, wantsPr: boolean): void {
    if (this.closed || !this.enabled()) return;
    f.wantsPr ||= wantsPr;
    if (f.timer) clearTimeout(f.timer);
    f.timer = setTimeout(() => {
      f.timer = null;
      void this.read(id, f);
    }, DELIVERY_QUIET_MS);
  }

  /** One session after another, so many finished ones never start as many `gh` at once. */
  private async sweep(freshMs: number): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      for (const [id, f] of [...this.followed]) {
        if (this.closed || !this.enabled()) return;
        if (f.timer || Date.now() - f.askedAt < freshMs) continue;
        // A merged pull request stays merged; only the tree can still change.
        f.wantsPr ||= f.pr?.state !== 'merged';
        await this.read(id, f);
      }
    } finally {
      this.sweeping = false;
    }
  }

  private current(id: string, f: Followed): boolean {
    return !this.closed && this.followed.get(id) === f && this.enabled();
  }

  /** One read in flight per session; one asked for meanwhile runs after it. */
  private async read(id: string, f: Followed): Promise<void> {
    if (!this.current(id, f)) return;
    if (f.reading) {
      f.again = true;
      return;
    }
    f.reading = true;
    try {
      await this.readOnce(id, f);
    } finally {
      f.reading = false;
      if (f.again) {
        f.again = false;
        void this.read(id, f);
      }
    }
  }

  private async readOnce(id: string, f: Followed): Promise<void> {
    const cwd = this.opts.cwdOf(id);
    const root = cwd === undefined ? null : this.git.rootOf(cwd);
    const branch = root === null ? null : this.branchOf(root);
    const moved = root !== f.root || branch !== f.branch;
    const asksPr = f.wantsPr || moved;
    f.wantsPr = false;
    f.root = root;
    f.branch = branch;
    if (moved) this.apply(id, f, () => { f.pr = null; f.delta = null; });
    if (root === null || branch === null) return;
    /** Whether the answer is still for the branch that is checked out. */
    const holds = () => this.current(id, f) && this.git.treeOf(root)?.location?.ref === branch;

    let pr = f.pr;
    if (asksPr) {
      f.askedAt = Date.now();
      const found = await this.lookupPr(root, branch);
      if (!holds()) return;
      // A failed lookup is no answer: the last one stays.
      if (found.kind !== 'failed') pr = found.kind === 'pr' ? found.pr : null;
    }
    const delta = pr && pr.state !== 'closed' ? await this.readDelta(root, pr) : null;
    if (!holds()) return;
    this.apply(id, f, () => {
      // Without a count of the tree the last one stands, but only for the same pull request.
      f.delta = delta ?? (pr && f.pr?.number === pr.number ? f.delta : null);
      f.pr = pr;
    });
  }

  private apply(id: string, f: Followed, change: () => void): void {
    const before = JSON.stringify(this.get(id));
    change();
    if (this.followed.get(id) === f && JSON.stringify(this.get(id)) !== before) this.emit('change', id);
  }
}
