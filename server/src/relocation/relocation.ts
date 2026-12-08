/**
 * Moving a session to another folder (spec
 * 2026-12-08-move-a-session-to-another-folder-design): the check that the
 * folder a session is about to be started in still exists, what is offered
 * when it does not, and the moves that wait for a session's turn to end.
 *
 * A move stops the session's process and lets the next message resume the
 * same conversation in the new folder: the CLI keeps appending to the same
 * transcript, so nothing but the row's `cwd` changes.
 */

import { statSync } from 'node:fs';
import { dirname, sep } from 'node:path';
import { WORKTREES_DIR, repoOfWorktreeDir } from '@orbital/shared/worktree';

/**
 * What a revive answers when the folder is gone, and what the phone's
 * existing error line shows of it.
 */
export const FOLDER_MISSING_MESSAGE = 'The session\'s folder is gone — open it on the Mac to choose where to continue.';

/**
 * A session was about to be started in a folder that does not exist. Node's
 * `spawn` reports a missing `cwd` as `ENOENT`, and the SDK reads that as its
 * binary failing to launch; this says what actually happened.
 */
export class FolderMissingError extends Error {
  readonly code = 'folder_missing';
  /** Fastify answers a thrown error with this status. */
  readonly statusCode = 409;

  constructor(readonly path: string) {
    super(`The session's folder no longer exists: ${path}`);
    this.name = 'FolderMissingError';
  }
}

/** Whether `path` is an existing directory. */
export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The nearest existing directory at or above `path`, or null when only the
 * filesystem root is left: a session is never offered `/` to continue in.
 */
export function nearestExistingDir(path: string, exists: (p: string) => boolean = isDirectory): string | null {
  let at = path;
  while (true) {
    if (at === sep || at === '' || dirname(at) === at) return null;
    if (exists(at)) return at;
    at = dirname(at);
  }
}

/** The worktree root `<repo>/.claude/worktrees/<name>` a path is or is inside, or null. */
export function worktreeRootOf(path: string): string | null {
  const repo = repoOfWorktreeDir(path);
  if (repo === path) return null;
  const leaf = path.slice(repo.length + WORKTREES_DIR.length + 2).split('/')[0];
  return `${repo}/${WORKTREES_DIR}/${leaf}`;
}

/** *Restore the worktree*: `git worktree add` at the same path, on the session's branch. */
export interface RestoreOption {
  /** The worktree root to add again. */
  path: string;
  repo: string;
  branch: string;
  /** Only `origin` has the branch: it is checked out tracking `origin/<branch>`. */
  fromOrigin: boolean;
}

/** What `GET /api/sessions/:id/relocation` answers. */
export interface RelocationOptions {
  /** The folder the session would be started in. */
  path: string;
  /** Whether that folder is gone; when it is not, nothing is offered. */
  missing: boolean;
  restore: RestoreOption | null;
  /** *Continue in the repository*: the folder the session's home moves to. */
  repo: { path: string } | null;
}

export interface RelocationInput {
  /** The session's home, the folder a revive starts it in. */
  cwd: string;
  /** The last `gitBranch` the session's transcript recorded. */
  branch: string | null;
  exists?: (path: string) => boolean;
  /** Where the branch exists in the repository, or null when nowhere. */
  branchIn: (repo: string, branch: string) => Promise<'local' | 'origin' | null>;
}

/**
 * The places a session whose folder is gone can continue in (spec § What is
 * offered when the folder is gone). The worktree is offered back when the
 * folder was in one, its repository is still there and the branch still
 * exists; the repository — or the nearest folder above the missing one that
 * exists — whenever there is one.
 */
export async function relocationOptions(input: RelocationInput): Promise<RelocationOptions> {
  const exists = input.exists ?? isDirectory;
  const path = input.cwd;
  if (exists(path)) return { path, missing: false, restore: null, repo: null };
  const root = worktreeRootOf(path);
  const repoRoot = root ? repoOfWorktreeDir(root) : null;
  let restore: RestoreOption | null = null;
  const branch = input.branch && input.branch !== 'HEAD' ? input.branch : null;
  if (root && repoRoot && branch && exists(repoRoot)) {
    const where = await input.branchIn(repoRoot, branch);
    if (where) restore = { path: root, repo: repoRoot, branch, fromOrigin: where === 'origin' };
  }
  const target = nearestExistingDir(repoRoot ?? path, exists);
  return { path, missing: true, restore, repo: target ? { path: target } : null };
}

/**
 * Moves that wait for their session's turn to end (spec § Moving a session
 * by hand): a working session is moved once it stops working, and a move the
 * session asked for on itself always waits for the end of the turn that asked.
 * Kept in memory: a restart stops every process anyway, and the next message
 * would then start the session where its row says.
 */
export class PendingMoves {
  private pending = new Map<string, string>();
  private applying = new Set<string>();
  /** Carries a move out; assigned by the routes, which own the session rows. */
  apply?: (sessionId: string, to: string) => Promise<void>;

  constructor(private readonly busy: (sessionId: string) => boolean) {}

  /** Records the move; a later one replaces an earlier one. */
  defer(sessionId: string, to: string): void {
    this.pending.set(sessionId, to);
  }

  /** Where the session moves once its turn ends, or null. */
  pendingOf(sessionId: string): string | null {
    return this.pending.get(sessionId) ?? null;
  }

  forget(sessionId: string): void {
    this.pending.delete(sessionId);
  }

  /**
   * Told at every edge of the session's status: a move waiting on a session
   * no longer busy is carried out now. Errors are the applier's to record.
   */
  settled(sessionId: string): void {
    const to = this.pending.get(sessionId);
    if (to === undefined || !this.apply || this.applying.has(sessionId) || this.busy(sessionId)) return;
    this.pending.delete(sessionId);
    this.applying.add(sessionId);
    void this.apply(sessionId, to)
      .catch((err: unknown) => console.warn(`orbital: could not move session ${sessionId}:`, err))
      .finally(() => this.applying.delete(sessionId));
  }
}
