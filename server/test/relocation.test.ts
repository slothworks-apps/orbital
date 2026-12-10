import { describe, it, expect, vi } from 'vitest';
import { sessions } from '../src/db/schema.js';
import { openTmpDb } from './tmp.js';
import {
  PendingMoves, nearestExistingDir, relocationOptions, worktreeRootOf,
} from '../src/relocation/relocation.js';

/**
 * What a session whose folder is gone is offered, and the moves that wait
 * for a turn to end (spec 2026-12-08-move-a-session-to-another-folder-design).
 */

const REPO = '/w/repo';
const TREE = '/w/repo/.claude/worktrees/fix-tray';

const existing = (...dirs: string[]) => (path: string) => dirs.includes(path);

describe('worktreeRootOf', () => {
  it('names the worktree root of the root itself and of a folder inside it', () => {
    expect(worktreeRootOf(TREE)).toBe(TREE);
    expect(worktreeRootOf(`${TREE}/web/src`)).toBe(TREE);
  });

  it('is null outside a worktree', () => {
    expect(worktreeRootOf(REPO)).toBeNull();
    expect(worktreeRootOf('/w/repo/.claude/worktrees')).toBeNull();
    expect(worktreeRootOf('/w/other')).toBeNull();
  });
});

describe('nearestExistingDir', () => {
  it('walks up to the first folder that exists, and never offers the filesystem root', () => {
    expect(nearestExistingDir('/w/repo/a/b', existing('/w/repo', '/w'))).toBe('/w/repo');
    expect(nearestExistingDir('/w/repo', existing('/w/repo'))).toBe('/w/repo');
    expect(nearestExistingDir('/gone/deeper', existing('/'))).toBeNull();
  });
});

describe('relocationOptions', () => {
  const branchIn = (where: 'local' | 'origin' | null) => vi.fn(async () => where);
  /** Git knows `/w/repo` and nothing else. */
  const gitRoot = (dir: string) => (dir === REPO || dir.startsWith(`${REPO}/`) ? REPO : null);

  it('offers nothing for a folder that exists', async () => {
    const options = await relocationOptions({ cwd: TREE, branch: 'fix/tray', exists: existing(TREE, REPO), gitRoot, branchIn: branchIn('local') });
    expect(options).toEqual({ path: TREE, missing: false, restore: null, repo: null });
  });

  it('offers the worktree back on its branch, and the repository, for a removed worktree', async () => {
    const lookup = branchIn('local');
    const options = await relocationOptions({ cwd: `${TREE}/web`, branch: 'fix/tray', exists: existing(REPO), gitRoot, branchIn: lookup });
    expect(options).toEqual({
      path: `${TREE}/web`, missing: true,
      restore: { path: TREE, repo: REPO, branch: 'fix/tray', fromOrigin: false },
      repo: { path: REPO },
    });
    expect(lookup).toHaveBeenCalledWith(REPO, 'fix/tray');
  });

  it('restores from origin when only the remote has the branch', async () => {
    const options = await relocationOptions({ cwd: TREE, branch: 'fix/tray', exists: existing(REPO), gitRoot, branchIn: branchIn('origin') });
    expect(options.restore?.fromOrigin).toBe(true);
  });

  it('offers no restore when the branch is gone, unknown or detached', async () => {
    for (const [branch, where] of [['fix/tray', null], [null, 'local'], ['HEAD', 'local']] as const) {
      const options = await relocationOptions({ cwd: TREE, branch, exists: existing(REPO), gitRoot, branchIn: branchIn(where) });
      expect(options.restore).toBeNull();
      expect(options.repo).toEqual({ path: REPO });
    }
  });

  it('offers the repository a missing folder was inside, at its root', async () => {
    const options = await relocationOptions({ cwd: `${REPO}/web/gone`, branch: null, exists: existing(REPO, `${REPO}/web`), gitRoot, branchIn: branchIn(null) });
    expect(options).toEqual({ path: `${REPO}/web/gone`, missing: true, restore: null, repo: { path: REPO } });
  });

  it('offers no folder that is not a repository: not the one above a gone repository, nor ~/Projects', async () => {
    const lookup = branchIn('local');
    const goneRepo = await relocationOptions({ cwd: TREE, branch: 'fix/tray', exists: existing('/w'), gitRoot, branchIn: lookup });
    expect(goneRepo).toEqual({ path: TREE, missing: true, restore: null, repo: null });
    expect(lookup).not.toHaveBeenCalled();
    expect((await relocationOptions({ cwd: '/w/proj/sub', branch: null, exists: existing('/w'), gitRoot, branchIn: branchIn(null) })).repo)
      .toBeNull();
    expect(await relocationOptions({ cwd: '/gone/sub', branch: null, exists: existing(), gitRoot, branchIn: branchIn(null) }))
      .toEqual({ path: '/gone/sub', missing: true, restore: null, repo: null });
  });
});

describe('PendingMoves', () => {
  /** A database with one session row per id, and a move under test over it. */
  function movesOver(ids: string[], busy: () => boolean) {
    const db = openTmpDb('moves');
    for (const id of ids) db.insert(sessions).values({ id, projectDir: 'p', cwd: TREE }).run();
    const moves = new PendingMoves({ db, busy });
    const apply = vi.fn(async () => {});
    moves.apply = apply;
    return { db, moves, apply };
  }

  it('waits while the session is busy, and moves it once at the first edge it is not', () => {
    let busy = true;
    const { moves, apply } = movesOver(['s1'], () => busy);
    moves.defer('s1', REPO);
    moves.settled('s1');
    expect(apply).not.toHaveBeenCalled();
    busy = false;
    moves.settled('s1');
    moves.settled('s1');
    expect(apply.mock.calls).toEqual([['s1', REPO]]);
  });

  it('carries out only the latest move, and none that was forgotten', () => {
    const { moves, apply } = movesOver(['s1', 's2'], () => false);
    moves.defer('s1', '/a');
    moves.defer('s1', '/b');
    moves.defer('s2', '/c');
    moves.forget('s2');
    moves.settled('s1');
    moves.settled('s2');
    expect(apply.mock.calls).toEqual([['s1', '/b']]);
  });

  it('keeps a waiting move on the row, so the next server carries it out', () => {
    const first = movesOver(['s1', 's2'], () => true);
    first.moves.defer('s1', REPO);
    const next = new PendingMoves({ db: first.db, busy: () => false });
    const apply = vi.fn(async () => {});
    next.apply = apply;
    next.recover();
    expect(apply.mock.calls).toEqual([['s1', REPO]]);
  });
});
