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

import { dirname, sep } from 'node:path';
import { eq, isNotNull } from 'drizzle-orm';
import { WORKTREES_DIR, repoOfWorktreeDir } from '@orbital/shared/worktree';
import type { RelocationOptions, RestoreOption } from '@orbital/shared/relocation';
import { sessions } from '../db/schema.js';
import type { OrbitalDb } from '../db/database.js';
import { resolveGitDirs } from '../git/gitState.js';
import { isExistingDirectory } from '../paths.js';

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

/**
 * The nearest existing directory at or above `path`, or null when only the
 * filesystem root is left: a session is never offered `/` to continue in.
 */
export function nearestExistingDir(path: string, exists: (p: string) => boolean = isExistingDirectory): string | null {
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

/** The root of the git working tree a directory is in, or null outside one. */
export function gitRootOf(dir: string): string | null {
  return resolveGitDirs(dir)?.root ?? null;
}

export interface RelocationInput {
  /** The session's home, the folder a revive starts it in. */
  cwd: string;
  /** The last `gitBranch` the session's transcript recorded. */
  branch: string | null;
  exists?: (path: string) => boolean;
  /** The git working tree a directory is in, or null; `gitRootOf` by default. */
  gitRoot?: (dir: string) => string | null;
  /** Where the branch exists in the repository, or null when nowhere. */
  branchIn: (repo: string, branch: string) => Promise<'local' | 'origin' | null>;
}

/**
 * The places a session whose folder is gone can continue in (spec § What is
 * offered when the folder is gone). The worktree is offered back when the
 * folder was in one, its repository is still there and the branch still
 * exists. The repository is offered when one is found: the worktree's own,
 * or the git repository the nearest existing folder above the missing one is
 * in. A folder that is no repository (`~/Projects`, the home) is never
 * offered: nothing says the session belongs there.
 */
export async function relocationOptions(input: RelocationInput): Promise<RelocationOptions> {
  const exists = input.exists ?? isExistingDirectory;
  const gitRoot = input.gitRoot ?? gitRootOf;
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
  const above = nearestExistingDir(repoRoot ?? path, exists);
  const repo = above ? gitRoot(above) : null;
  return { path, missing: true, restore, repo: repo ? { path: repo } : null };
}

/**
 * Moves that wait for their session's turn to end (spec § Moving a session
 * by hand): a working session is moved once nothing would be cut off — no
 * turn running, no decision waiting, no message sent and still to come — and
 * a move the session asked for on itself always waits for the end of the
 * turn that asked. The target is kept on the session's row (`pending_move`),
 * so a restart carries the move out (`recover`) instead of forgetting it.
 */
export class PendingMoves {
  private applying = new Set<string>();
  /**
   * Carries a move out; assigned by the routes, which own the session rows.
   * It records its own failures: a rejection here is only logged.
   */
  apply?: (sessionId: string, to: string) => Promise<void>;

  constructor(private readonly deps: {
    db: OrbitalDb;
    /** Whether stopping the session's process now would cut something off. */
    busy: (sessionId: string) => boolean;
  }) {}

  /** Whether a move asked for now has to wait. */
  waits(sessionId: string): boolean {
    return this.deps.busy(sessionId);
  }

  /** Records the move; a later one replaces an earlier one. */
  defer(sessionId: string, to: string): void {
    this.deps.db.update(sessions).set({ pendingMove: to }).where(eq(sessions.id, sessionId)).run();
  }

  forget(sessionId: string): void {
    this.deps.db.update(sessions).set({ pendingMove: null }).where(eq(sessions.id, sessionId)).run();
  }

  /**
   * Told at every edge of the session's status: a move waiting on a session
   * that nothing holds any more is carried out now.
   */
  settled(sessionId: string): void {
    if (!this.apply || this.applying.has(sessionId)) return;
    const to = this.deps.db.select({ to: sessions.pendingMove }).from(sessions).where(eq(sessions.id, sessionId)).get()?.to;
    if (!to || this.deps.busy(sessionId)) return;
    this.forget(sessionId);
    this.applying.add(sessionId);
    void this.apply(sessionId, to)
      .catch((err: unknown) => console.warn(`orbital: could not move session ${sessionId}:`, err))
      .finally(() => this.applying.delete(sessionId));
  }

  /** At boot: the moves a stopped server left waiting. No process runs yet, so each is carried out now. */
  recover(): void {
    const waiting = this.deps.db.select({ id: sessions.id }).from(sessions).where(isNotNull(sessions.pendingMove)).all();
    for (const { id } of waiting) this.settled(id);
  }
}
