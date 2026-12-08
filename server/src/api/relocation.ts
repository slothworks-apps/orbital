/**
 * The routes of moving a session to another folder (spec
 * 2026-12-08-move-a-session-to-another-folder-design): what a session whose
 * folder is gone can continue in, the choice made, and the move by hand or
 * by the agent's `move_session`.
 *
 * Every move is the same act: the session's process stops, the row's `cwd`
 * takes the new folder, and the next message resumes the conversation
 * there. A session that is working is moved when it stops working.
 */

import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { sessionColumns, sessions } from '../db/schema.js';
import type { OrbitalDb } from '../db/database.js';
import { expandHome } from '../paths.js';
import type { SessionRow } from '../types.js';
import type { Runner } from '../runner/runner.js';
import type { LiveSessions } from '../watcher/registry.js';
import type { WorkingTrees } from '../git/workingTrees.js';
import type { WorktreeService } from '../worktree/service.js';
import { GitCommands } from '../worktree/git.js';
import { regenerateRuleTags } from '../tags/rules.js';
import { relocationOptions, type PendingMoves, type RelocationOptions } from '../relocation/relocation.js';

export interface RelocationDeps {
  db: OrbitalDb;
  runner: Pick<Runner, 'busy' | 'stopAndWait' | 'folderExists'>;
  registry: Pick<LiveSessions, 'get'>;
  trees?: Pick<WorkingTrees, 'transcriptOf' | 'lastBranch'>;
  worktrees: Pick<WorktreeService, 'linkedTreeOf'>;
  pendingMoves: PendingMoves;
  /** Whether the session is a worktree launch not started yet. */
  inSetup: (id: string) => boolean;
  publishRow: (id: string) => void;
  commands?: GitCommands;
  rewindStopTimeoutMs?: number;
}

/** What a move answered: done now, or waiting for the session's turn to end. */
type MoveAnswer = { ok: true; cwd: string; deferred: boolean; message: string };

export function registerRelocationRoutes(app: FastifyInstance, deps: RelocationDeps): void {
  const { db, runner, pendingMoves } = deps;
  const cmd = deps.commands ?? new GitCommands();
  const rowOf = (id: string) =>
    db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as SessionRow | undefined;

  const optionsOf = (row: SessionRow): Promise<RelocationOptions> => relocationOptions({
    cwd: row.cwd,
    branch: deps.trees?.lastBranch(row) ?? null,
    exists: runner.folderExists,
    branchIn: (repo, branch) => cmd.branchWhere(repo, branch),
  });

  /**
   * The row's home becomes `to`, and the transcript's length is kept beside
   * it: what was written before the move no longer says where the session
   * works (spec § The home moves). The rule tags follow the folder.
   */
  const writeHome = (id: string, to: string): void => {
    const row = rowOf(id);
    if (!row) return;
    let offset = 0;
    const transcript = deps.trees?.transcriptOf(row);
    if (transcript) {
      try {
        offset = statSync(transcript).size;
      } catch {
        // No transcript yet: nothing in it is older than the move.
      }
    }
    db.update(sessions).set({ cwd: to, relocatedOffset: offset }).where(eq(sessions.id, id)).run();
    regenerateRuleTags(db);
    deps.publishRow(id);
  };

  /** Stops the session's process, if it has one, and moves its home. */
  const applyMove = async (id: string, to: string): Promise<void> => {
    await runner.stopAndWait(id, deps.rewindStopTimeoutMs);
    writeHome(id, to);
  };
  pendingMoves.apply = applyMove;

  /**
   * Moves the session at once when nothing would be cut off, otherwise
   * when its turn ends. A move the session asked for on itself always waits:
   * its process cannot be stopped under the tool call that asked.
   */
  const moveOrDefer = async (id: string, to: string, caller: boolean): Promise<MoveAnswer> => {
    if (caller || runner.busy(id)) {
      pendingMoves.defer(id, to);
      // A session that stopped working between the check and now is moved here.
      if (!caller) pendingMoves.settled(id);
      return {
        ok: true, cwd: to, deferred: true,
        message: `The session moves to ${to} when this turn ends. From the next message on it works there; do not cd into it now.`,
      };
    }
    pendingMoves.forget(id);
    await applyMove(id, to);
    return { ok: true, cwd: to, deferred: false, message: `The session now works in ${to}.` };
  };

  /** What a session whose folder is gone can continue in; `missing: false` when it is not gone. */
  app.get('/api/sessions/:id/relocation', async (req, reply) => {
    const row = rowOf((req.params as { id: string }).id);
    if (!row) return reply.code(404).send({ error: 'not_found' });
    return optionsOf(row);
  });

  /**
   * The choice made where a send found the folder gone: `restore` adds the
   * worktree back at its path, `repo` moves the home to the repository (or
   * the nearest folder that exists). Only what `GET …/relocation` offers.
   */
  app.post('/api/sessions/:id/relocate', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = rowOf(id);
    if (!row) return reply.code(404).send({ error: 'not_found' });
    if (deps.registry.get(id)) return reply.code(409).send({ error: 'terminal' });
    const { to } = (req.body ?? {}) as { to?: unknown };
    if (to !== 'restore' && to !== 'repo') return reply.code(400).send({ error: 'invalid_target' });
    const options = await optionsOf(row);
    if (!options.missing) return reply.code(409).send({ error: 'folder_exists' });
    if (to === 'repo') {
      if (!options.repo) return reply.code(409).send({ error: 'not_offered' });
      return moveOrDefer(id, options.repo.path, false);
    }
    const restore = options.restore;
    if (!restore) return reply.code(409).send({ error: 'not_offered' });
    // A directory removed by hand is still registered with git, which then
    // refuses to add a worktree at its path.
    await cmd.pruneWorktrees(restore.repo);
    const added = await cmd.restoreWorktree(restore.repo, restore.path, restore.branch, restore.fromOrigin);
    if (added.code !== 0) {
      return reply.code(500).send({ error: 'worktree_failed', message: added.stderr.trim() || 'git worktree add failed.' });
    }
    // The home was a folder inside the worktree that its branch no longer
    // has: the session continues at the worktree's root.
    if (!runner.folderExists(row.cwd)) return moveOrDefer(id, restore.path, false);
    return { ok: true, cwd: row.cwd, deferred: false, message: `The worktree is back at ${restore.path}.` };
  });

  /**
   * Moves a session to another folder: `to: 'repo'` is the main checkout of
   * the worktree it works in, anything else an existing absolute directory.
   * `caller` is the session asking for its own move (`move_session` on
   * itself), which waits for the end of its turn.
   */
  app.post('/api/sessions/:id/move', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = rowOf(id);
    if (!row) return reply.code(404).send({ error: 'not_found' });
    if (deps.registry.get(id)) return reply.code(409).send({ error: 'terminal' });
    if (deps.inSetup(id)) return reply.code(409).send({ error: 'in_setup' });
    const { to, caller } = (req.body ?? {}) as { to?: unknown; caller?: unknown };
    let target: string;
    if (to === 'repo') {
      const tree = deps.worktrees.linkedTreeOf(row);
      if (!tree) return reply.code(409).send({ error: 'not_in_worktree' });
      target = await cmd.mainCheckoutOf(tree.dirs.root, tree.dirs.commonDir);
    } else {
      if (typeof to !== 'string' || !to.trim()) return reply.code(400).send({ error: 'invalid_target' });
      const expanded = expandHome(to.trim());
      if (!isAbsolute(expanded)) return reply.code(400).send({ error: 'invalid_target' });
      target = resolve(expanded);
    }
    if (!runner.folderExists(target)) return reply.code(400).send({ error: 'not_a_directory' });
    return moveOrDefer(id, target, caller === true);
  });
}
