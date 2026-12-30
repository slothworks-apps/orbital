import { EventEmitter } from 'node:events';
import { DELIVERY_SETTING, type SessionDelivery } from '@orbital/shared/delivery';
import { GitCommands } from '../worktree/git.js';
import { execRunner, lookupPr as realLookupPr, type BranchPr, type PrLookup, type Runner } from './branchStatus.js';
import { trunkOf } from './branchStatusStore.js';
import { defaultBranchOf } from './gitState.js';
import type { GitStore } from './store.js';

/**
 * Quiet time before a reading is taken. A turn often ends only for a moment,
 * and an index write comes with others. Well under `NEEDS_INPUT_SETTLE_MS`,
 * so a notification can usually say what the reading found.
 */
export const DELIVERY_QUIET_MS = 400;
/** The same for an index write, which often comes with many others. */
export const DELIVERY_INDEX_QUIET_MS = 1500;
/** How often every followed session is read again. */
export const DELIVERY_INTERVAL_MS = 5 * 60_000;
/** A focus skips a tree read more recently than this. */
export const DELIVERY_FRESH_MS = 30_000;

/** What the working tree has that the pull request does not. */
export interface TreeDelta {
  uncommittedFiles: number;
  missingCommits: number;
}

/** A working tree with a session in it that finished its turn: one reading, whoever shares it. */
interface Tree {
  /** The followed sessions that work in it. */
  sessions: Set<string>;
  /** The branch `pr` was looked up for. */
  branch: string | null;
  pr: BranchPr | null;
  /** When `pr` was asked for, so an older answer never replaces a newer one. */
  prAskedAt: number;
  delta: TreeDelta | null;
  /** When the tree was last read, with the pull request or without. */
  readAt: number;
  timer: ReturnType<typeof setTimeout> | null;
  /** The held or running read asks for the pull request too. */
  wantsPr: boolean;
  reading: boolean;
  again: boolean;
}

/** A followed session. */
interface Followed {
  /** Null outside a repository, and until it was looked at. */
  root: string | null;
  timer: ReturnType<typeof setTimeout> | null;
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
  /** A reading that threw; it runs on a timer, where nobody else would hear of it. */
  onError?: (err: unknown) => void;
}

/** A clone without every object would fetch a missing one mid-read; a reading stays off the network. */
const localRunner: Runner = (file, args, opts) =>
  execRunner(file, args, { ...opts, env: { ...opts.env, GIT_NO_LAZY_FETCH: '1' } });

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
export async function readDelta(root: string, pr: BranchPr, cmd = new GitCommands(localRunner)): Promise<TreeDelta | null> {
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
 * turn, and reads each far less often. Sessions in one tree share its reading.
 *
 * Emits `change` (sessionId) when what `get` returns moved. Switched off it
 * spawns nothing; it still knows who is DONE, so switching on can start.
 */
export class DeliveryStore extends EventEmitter {
  private followed = new Map<string, Followed>();
  private trees = new Map<string, Tree>();
  private readonly git: GitStore;
  private readonly opts: DeliveryStoreOptions;
  private readonly lookupPr: NonNullable<DeliveryStoreOptions['lookupPr']>;
  private readonly readDelta: NonNullable<DeliveryStoreOptions['readDelta']>;
  private readonly defaultBranch: NonNullable<DeliveryStoreOptions['defaultBranch']>;
  private interval: ReturnType<typeof setInterval> | null = null;
  private sweeping = false;
  private closed = false;
  private onHead = (root: string) => this.headMoved(root);
  private onIndex = (root: string) => {
    const tree = this.trees.get(root);
    // One already held reads the index as it is by then.
    if (tree?.pr && !tree.timer) this.schedule(root, tree, false, DELIVERY_INDEX_QUIET_MS);
  };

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
    const root = this.followed.get(sessionId)?.root;
    const tree = root ? this.trees.get(root) : undefined;
    return tree && this.enabled() ? shown(tree) : undefined;
  }

  /** The session finished its turn: read what it handed over. */
  follow(sessionId: string): void {
    if (this.closed || this.followed.has(sessionId)) return;
    const f: Followed = { root: null, timer: null };
    this.followed.set(sessionId, f);
    this.arm();
    this.place(sessionId, f);
  }

  /** The session works again, asks something, sleeps or is gone: the reading goes with it. */
  unfollow(sessionId: string): void {
    const f = this.followed.get(sessionId);
    if (!f) return;
    const had = this.get(sessionId) !== undefined;
    if (f.timer) clearTimeout(f.timer);
    this.leave(sessionId, f);
    this.followed.delete(sessionId);
    this.arm();
    if (had) this.emit('change', sessionId);
  }

  /** The app regained focus: look again, at what was not looked at just now. */
  refreshAll(): void {
    this.background(this.sweep(DELIVERY_FRESH_MS));
  }

  /**
   * The header looked up the pull request of an open session on its own, more
   * often: take its answer, so the two never disagree. `askedAt` is when it
   * asked; null means there is no pull request.
   */
  headerRead(root: string, branch: string, pr: BranchPr | null, askedAt: number): void {
    const tree = this.trees.get(root);
    if (!tree || tree.branch !== branch || !this.enabled()) return;
    if (this.answer(tree, pr, askedAt)) this.schedule(root, tree, false);
  }

  settingsChanged(): void {
    this.arm();
    const on = this.enabled();
    if (!on) {
      for (const held of [...this.followed.values(), ...this.trees.values()]) {
        if (held.timer) clearTimeout(held.timer);
        held.timer = null;
      }
    }
    for (const [id, f] of this.followed) {
      if (on) this.place(id, f);
      this.emit('change', id);
    }
  }

  close(): void {
    this.closed = true;
    this.git.off('change', this.onHead);
    this.git.off('index', this.onIndex);
    for (const held of [...this.followed.values(), ...this.trees.values()]) if (held.timer) clearTimeout(held.timer);
    this.followed.clear();
    this.trees.clear();
    this.arm();
  }

  private enabled(): boolean {
    return this.opts.settings.get(DELIVERY_SETTING) === 'true';
  }

  /** The interval runs only while there is someone to read and the switch is on. */
  private arm(): void {
    const wanted = !this.closed && this.enabled() && this.followed.size > 0;
    if (wanted && !this.interval) {
      this.interval = setInterval(() => this.background(this.sweep(0)), DELIVERY_INTERVAL_MS);
      this.interval.unref();
    } else if (!wanted && this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
  }

  /** Nobody awaits a reading, and an unheard rejection would end the server. */
  private background(work: Promise<void>): void {
    work.catch((err: unknown) => this.opts.onError?.(err));
  }

  /** After the quiet time, finds the session's tree and reads it, the pull request included. */
  private place(id: string, f: Followed): void {
    if (this.closed || !this.enabled()) return;
    if (f.timer) clearTimeout(f.timer);
    f.timer = setTimeout(() => {
      f.timer = null;
      this.background((async () => {
        const root = this.join(id, f);
        const tree = root === null ? undefined : this.trees.get(root);
        if (root === null || !tree) return;
        tree.wantsPr = true;
        // This read covers whatever a held one was for.
        if (tree.timer) clearTimeout(tree.timer);
        tree.timer = null;
        await this.read(root, tree);
      })());
    }, DELIVERY_QUIET_MS);
  }

  /** Puts the session under the tree it works in now, which may have changed. */
  private join(id: string, f: Followed): string | null {
    const cwd = this.opts.cwdOf(id);
    const root = cwd === undefined ? null : this.git.rootOf(cwd);
    if (root === f.root) return root;
    const before = JSON.stringify(this.get(id));
    this.leave(id, f);
    f.root = root;
    if (root !== null) {
      let tree = this.trees.get(root);
      if (!tree) {
        tree = {
          sessions: new Set(), branch: null, pr: null, prAskedAt: 0, delta: null, readAt: 0,
          timer: null, wantsPr: true, reading: false, again: false,
        };
        this.trees.set(root, tree);
      }
      tree.sessions.add(id);
    }
    if (JSON.stringify(this.get(id)) !== before) this.emit('change', id);
    return root;
  }

  private leave(id: string, f: Followed): void {
    const tree = f.root === null ? undefined : this.trees.get(f.root);
    if (!tree) return;
    tree.sessions.delete(id);
    if (tree.sessions.size > 0) return;
    if (tree.timer) clearTimeout(tree.timer);
    this.trees.delete(f.root!);
  }

  private headMoved(root: string): void {
    const tree = this.trees.get(root);
    if (!tree || this.git.treeOf(root)?.location?.ref === tree.branch) return;
    // The old branch's pull request says nothing about the new one.
    this.forget(tree);
    this.schedule(root, tree, true);
  }

  /** The branch a pull request can be looked up for: none on the default branch or a detached HEAD. */
  private branchOf(root: string): string | null {
    const trunk = trunkOf(this.git, root, this.defaultBranch);
    return !trunk || trunk.onTrunk ? null : trunk.ref;
  }

  private schedule(root: string, tree: Tree, wantsPr: boolean, quietMs = DELIVERY_QUIET_MS): void {
    if (this.closed || !this.enabled()) return;
    tree.wantsPr ||= wantsPr;
    if (tree.timer) clearTimeout(tree.timer);
    tree.timer = setTimeout(() => {
      tree.timer = null;
      this.background(this.read(root, tree));
    }, quietMs);
  }

  /** One tree after another, so many finished sessions never start as many `gh` at once. */
  private async sweep(freshMs: number): Promise<void> {
    if (this.sweeping || !this.enabled()) return;
    this.sweeping = true;
    try {
      // One still held is about to be placed anyway.
      for (const [id, f] of this.followed) if (!f.timer) this.join(id, f);
      for (const [root, tree] of [...this.trees]) {
        if (this.closed || !this.enabled()) return;
        if (tree.timer || Date.now() - tree.readAt < freshMs) continue;
        // A merged pull request stays merged; only the tree can still change.
        tree.wantsPr ||= tree.pr?.state !== 'merged';
        await this.read(root, tree);
      }
    } finally {
      this.sweeping = false;
    }
  }

  private current(root: string, tree: Tree): boolean {
    return !this.closed && this.trees.get(root) === tree && this.enabled();
  }

  /** One read in flight per tree; one asked for meanwhile runs after it. */
  private async read(root: string, tree: Tree): Promise<void> {
    if (!this.current(root, tree)) return;
    if (tree.reading) {
      tree.again = true;
      return;
    }
    tree.reading = true;
    try {
      await this.readOnce(root, tree);
    } finally {
      tree.reading = false;
      if (tree.again) {
        tree.again = false;
        this.background(this.read(root, tree));
      }
    }
  }

  private async readOnce(root: string, tree: Tree): Promise<void> {
    const branch = this.branchOf(root);
    const moved = branch !== tree.branch;
    const asksPr = tree.wantsPr || moved;
    tree.wantsPr = false;
    tree.readAt = Date.now();
    if (moved) this.forget(tree);
    tree.branch = branch;
    if (branch === null) return;
    /** Whether the answer is still for the branch that is checked out. */
    const holds = () => this.current(root, tree) && this.git.treeOf(root)?.location?.ref === branch;

    if (asksPr) {
      const askedAt = Date.now();
      const found = await this.lookupPr(root, branch);
      if (!holds()) return;
      // A failed lookup is no answer: the last one stays.
      if (found.kind !== 'failed') this.answer(tree, found.kind === 'pr' ? found.pr : null, askedAt);
    }
    const pr = tree.pr;
    if (!pr || pr.state === 'closed') return;
    const delta = await this.readDelta(root, pr);
    // Counted against a pull request the header has replaced since: its own read follows.
    // Without a count of the tree the last one stands.
    if (!holds() || tree.pr !== pr || !delta) return;
    this.apply(tree, () => { tree.delta = delta; });
  }

  /** Takes an answer about the pull request unless a later one is held; whether it said anything new. */
  private answer(tree: Tree, pr: BranchPr | null, askedAt: number): boolean {
    if (askedAt < tree.prAskedAt) return false;
    tree.prAskedAt = askedAt;
    if (tree.pr?.number === pr?.number && tree.pr?.state === pr?.state && tree.pr?.head === pr?.head) return false;
    this.apply(tree, () => {
      if (tree.pr?.number !== pr?.number) tree.delta = null;
      tree.pr = pr;
    });
    return true;
  }

  private forget(tree: Tree): void {
    this.apply(tree, () => { tree.pr = null; tree.delta = null; });
  }

  private apply(tree: Tree, change: () => void): void {
    const before = JSON.stringify(shown(tree));
    change();
    if (JSON.stringify(shown(tree)) !== before) for (const id of [...tree.sessions]) this.emit('change', id);
  }
}

/** What a tree's reading says, or undefined when it says nothing. */
function shown({ pr, delta }: Tree): SessionDelivery | undefined {
  return !pr || !delta || pr.state === 'closed' ? undefined : { pr: pr.state, number: pr.number, ...delta };
}
