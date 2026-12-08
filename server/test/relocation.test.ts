import { describe, it, expect, vi } from 'vitest';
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

  it('offers nothing for a folder that exists', async () => {
    const options = await relocationOptions({ cwd: TREE, branch: 'fix/tray', exists: existing(TREE, REPO), branchIn: branchIn('local') });
    expect(options).toEqual({ path: TREE, missing: false, restore: null, repo: null });
  });

  it('offers the worktree back on its branch, and the repository, for a removed worktree', async () => {
    const lookup = branchIn('local');
    const options = await relocationOptions({ cwd: `${TREE}/web`, branch: 'fix/tray', exists: existing(REPO), branchIn: lookup });
    expect(options).toEqual({
      path: `${TREE}/web`, missing: true,
      restore: { path: TREE, repo: REPO, branch: 'fix/tray', fromOrigin: false },
      repo: { path: REPO },
    });
    expect(lookup).toHaveBeenCalledWith(REPO, 'fix/tray');
  });

  it('restores from origin when only the remote has the branch', async () => {
    const options = await relocationOptions({ cwd: TREE, branch: 'fix/tray', exists: existing(REPO), branchIn: branchIn('origin') });
    expect(options.restore?.fromOrigin).toBe(true);
  });

  it('offers no restore when the branch is gone, unknown or detached', async () => {
    for (const [branch, where] of [['fix/tray', null], [null, 'local'], ['HEAD', 'local']] as const) {
      const options = await relocationOptions({ cwd: TREE, branch, exists: existing(REPO), branchIn: branchIn(where) });
      expect(options.restore).toBeNull();
      expect(options.repo).toEqual({ path: REPO });
    }
  });

  it('falls back to the nearest existing folder above the repository when the repository is gone too', async () => {
    const lookup = branchIn('local');
    const options = await relocationOptions({ cwd: TREE, branch: 'fix/tray', exists: existing('/w'), branchIn: lookup });
    expect(options.restore).toBeNull();
    expect(options.repo).toEqual({ path: '/w' });
    expect(lookup).not.toHaveBeenCalled();
  });

  it('offers the nearest existing ancestor for a folder outside any worktree, and nothing when none exists', async () => {
    expect((await relocationOptions({ cwd: '/w/proj/sub', branch: null, exists: existing('/w'), branchIn: branchIn(null) })).repo)
      .toEqual({ path: '/w' });
    expect(await relocationOptions({ cwd: '/gone/sub', branch: null, exists: existing(), branchIn: branchIn(null) }))
      .toEqual({ path: '/gone/sub', missing: true, restore: null, repo: null });
  });
});

describe('PendingMoves', () => {
  it('waits while the session is busy, and moves it at the first edge it is not', async () => {
    let busy = true;
    const moves = new PendingMoves(() => busy);
    const apply = vi.fn(async () => {});
    moves.apply = apply;
    moves.defer('s1', REPO);
    moves.settled('s1');
    expect(apply).not.toHaveBeenCalled();
    expect(moves.pendingOf('s1')).toBe(REPO);
    busy = false;
    moves.settled('s1');
    expect(apply).toHaveBeenCalledWith('s1', REPO);
    expect(moves.pendingOf('s1')).toBeNull();
    // Carried out once: a later edge finds nothing waiting.
    moves.settled('s1');
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('carries out only the latest move, and none that was forgotten', () => {
    const moves = new PendingMoves(() => false);
    const apply = vi.fn(async () => {});
    moves.apply = apply;
    moves.defer('s1', '/a');
    moves.defer('s1', '/b');
    moves.defer('s2', '/c');
    moves.forget('s2');
    moves.settled('s1');
    moves.settled('s2');
    expect(apply.mock.calls).toEqual([['s1', '/b']]);
  });
});
