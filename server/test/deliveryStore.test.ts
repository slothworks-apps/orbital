import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DELIVERY_SETTING } from '@orbital/shared/delivery';
import type { BranchPr, PrLookup } from '../src/git/branchStatus.js';
import { DELIVERY_FRESH_MS, DELIVERY_INDEX_QUIET_MS, DELIVERY_INTERVAL_MS, DELIVERY_QUIET_MS, DeliveryStore, readDelta, type TreeDelta } from '../src/git/deliveryStore.js';
import { GitStore } from '../src/git/store.js';
import { makeTmpDir } from './tmp.js';

const pr = (over: Partial<BranchPr> = {}): BranchPr => ({
  number: 7, url: 'https://github.com/o/r/pull/7', state: 'open', review: null, checks: null, base: 'main', ...over,
});

describe('readDelta', () => {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  const commit = (repo: string, file: string): string => {
    writeFileSync(join(repo, file), `${file}\n`);
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', file);
    return git(repo, 'rev-parse', 'HEAD');
  };

  /** A repository on `feature`, one commit past `main`, both pushed. */
  function repo(): { dir: string; head: string } {
    const origin = realpathSync(makeTmpDir('delivery-origin'));
    git(origin, 'init', '-q', '--bare', '-b', 'main');
    const dir = realpathSync(makeTmpDir('delivery-repo'));
    git(dir, 'init', '-q', '-b', 'main');
    commit(dir, 'first');
    git(dir, 'remote', 'add', 'origin', origin);
    git(dir, 'push', '-q', '-u', 'origin', 'main');
    git(dir, 'switch', '-q', '-c', 'feature');
    const head = commit(dir, 'work');
    git(dir, 'push', '-q', '-u', 'origin', 'feature');
    return { dir, head };
  }

  it('counts untracked files and commits not pushed, and nothing once they are', async () => {
    const { dir, head } = repo();
    expect(await readDelta(dir, pr({ head }))).toEqual({ uncommittedFiles: 0, missingCommits: 0 });
    commit(dir, 'more');
    writeFileSync(join(dir, 'new'), 'x');
    expect(await readDelta(dir, pr({ head }))).toEqual({ uncommittedFiles: 1, missingCommits: 1 });
    // GitHub's answer is from before the push; the remote branch is not.
    git(dir, 'push', '-q');
    expect(await readDelta(dir, pr({ head }))).toEqual({ uncommittedFiles: 1, missingCommits: 0 });
  });

  it('reads a squash-merged branch as handed over, its remote branch deleted', async () => {
    const { dir, head } = repo();
    git(dir, 'push', '-q', 'origin', '--delete', 'feature');
    expect(await readDelta(dir, pr({ state: 'merged', head }))).toEqual({ uncommittedFiles: 0, missingCommits: 0 });
    // Work after the merge is in no pull request, pushed or not.
    commit(dir, 'late');
    git(dir, 'push', '-q', 'origin', 'feature');
    expect(await readDelta(dir, pr({ state: 'merged', head }))).toEqual({ uncommittedFiles: 0, missingCommits: 1 });
  });

  it('claims nothing about a merged head this clone never fetched', async () => {
    const { dir } = repo();
    expect(await readDelta(dir, pr({ state: 'merged', head: 'b'.repeat(40) }))).toEqual({ uncommittedFiles: 0, missingCommits: 0 });
  });
});

describe('DeliveryStore', () => {
  let git: GitStore;
  let on: string;
  let store: DeliveryStore;
  let answer: PrLookup;
  let delta: TreeDelta | null;
  let changes: string[];
  const lookupPr = vi.fn(async (_root: string, _branch: string) => answer);
  const readTree = vi.fn(async (_root: string, _pr: BranchPr) => delta);

  function checkout(branch: string): string {
    const dir = makeTmpDir('delivery');
    mkdirSync(join(dir, '.git', 'refs', 'heads'), { recursive: true });
    writeFileSync(join(dir, '.git', 'HEAD'), `ref: refs/heads/${branch}\n`);
    writeFileSync(join(dir, '.git', 'refs/heads/main'), `${'a'.repeat(40)}\n`);
    return dir;
  }
  function start(dir: string): void {
    store = new DeliveryStore({
      git, settings: { get: (key) => (key === DELIVERY_SETTING ? on : '') }, cwdOf: () => dir,
      lookupPr, readDelta: readTree, defaultBranch: () => 'main',
    });
    store.on('change', (id: string) => changes.push(id));
  }
  const settle = () => vi.advanceTimersByTimeAsync(DELIVERY_QUIET_MS);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    git = new GitStore({ watch: false });
    on = 'true';
    answer = { kind: 'pr', pr: pr() };
    delta = { uncommittedFiles: 0, missingCommits: 0 };
    changes = [];
  });
  afterEach(() => {
    store.close();
    git.close();
    vi.useRealTimers();
  });

  it('spawns nothing and keeps no timer while switched off, and starts once switched on', async () => {
    on = 'false';
    start(checkout('feature'));
    store.follow('s1');
    store.refreshAll();
    await vi.advanceTimersByTimeAsync(DELIVERY_INTERVAL_MS);
    expect(lookupPr).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    on = 'true';
    store.settingsChanged();
    await settle();
    expect(store.get('s1')).toEqual({ pr: 'open', number: 7, uncommittedFiles: 0, missingCommits: 0 });
  });

  it('asks for no pull request on the default branch', async () => {
    start(checkout('main'));
    store.follow('s1');
    await settle();
    expect(lookupPr).not.toHaveBeenCalled();
    expect(store.get('s1')).toBeUndefined();
  });

  it('shows nothing for a closed pull request', async () => {
    answer = { kind: 'pr', pr: pr({ state: 'closed' }) };
    start(checkout('feature'));
    store.follow('s1');
    await settle();
    expect(store.get('s1')).toBeUndefined();
    expect(changes).toEqual([]);
  });

  it('spawns nothing for a turn that ended only for a moment', async () => {
    start(checkout('feature'));
    store.follow('s1');
    store.unfollow('s1');
    await settle();
    expect(lookupPr).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('drops an answer that arrives after the session went back to work', async () => {
    let release = (_: PrLookup) => {};
    lookupPr.mockImplementationOnce(() => new Promise<PrLookup>((resolve) => { release = resolve; }));
    start(checkout('feature'));
    store.follow('s1');
    await settle();
    store.unfollow('s1');
    release(answer);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.get('s1')).toBeUndefined();
    expect(changes).toEqual([]);
  });

  it('keeps the last answer when a lookup fails, and takes the pull request away when it is gone', async () => {
    start(checkout('feature'));
    store.follow('s1');
    await settle();
    answer = { kind: 'failed' };
    await vi.advanceTimersByTimeAsync(DELIVERY_INTERVAL_MS);
    expect(lookupPr).toHaveBeenCalledTimes(2);
    expect(store.get('s1')?.pr).toBe('open');
    answer = { kind: 'none' };
    await vi.advanceTimersByTimeAsync(DELIVERY_INTERVAL_MS);
    expect(store.get('s1')).toBeUndefined();
    expect(changes).toEqual(['s1', 's1']);
  });

  it('stops asking about a merged pull request but still looks at the tree', async () => {
    answer = { kind: 'pr', pr: pr({ state: 'merged' }) };
    start(checkout('feature'));
    store.follow('s1');
    await settle();
    delta = { uncommittedFiles: 2, missingCommits: 0 };
    await vi.advanceTimersByTimeAsync(DELIVERY_INTERVAL_MS);
    expect(lookupPr).toHaveBeenCalledTimes(1);
    expect(store.get('s1')).toEqual({ pr: 'merged', number: 7, uncommittedFiles: 2, missingCommits: 0 });
  });

  it('counts the tree alone on an index write, and drops the pull request on a branch switch', async () => {
    const dir = checkout('feature');
    start(dir);
    store.follow('s1');
    await settle();
    git.applyIndexEvent(dir);
    git.applyIndexEvent(dir);
    await vi.advanceTimersByTimeAsync(DELIVERY_INDEX_QUIET_MS);
    expect(readTree).toHaveBeenCalledTimes(2);
    expect(lookupPr).toHaveBeenCalledTimes(1);
    writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/other\n');
    git.applyHeadEvent(dir, 'change');
    expect(store.get('s1')).toBeUndefined();
    await settle();
    expect(lookupPr).toHaveBeenLastCalledWith(dir, 'other');
  });

  it('skips on focus what was looked up just now', async () => {
    start(checkout('feature'));
    store.follow('s1');
    await settle();
    store.refreshAll();
    await vi.advanceTimersByTimeAsync(DELIVERY_FRESH_MS);
    expect(lookupPr).toHaveBeenCalledTimes(1);
    store.refreshAll();
    await vi.advanceTimersByTimeAsync(0);
    expect(lookupPr).toHaveBeenCalledTimes(2);
  });

  it('takes the state the header read', async () => {
    const dir = checkout('feature');
    start(dir);
    store.follow('s1');
    await settle();
    store.headerRead(dir, 'feature', pr({ state: 'merged' }), Date.now());
    expect(store.get('s1')?.pr).toBe('merged');
    expect(changes).toEqual(['s1', 's1']);
  });

  it('ignores a header answer asked for before its own', async () => {
    const dir = checkout('feature');
    answer = { kind: 'pr', pr: pr({ state: 'merged' }) };
    start(dir);
    const before = Date.now();
    store.follow('s1');
    await settle();
    store.headerRead(dir, 'feature', pr(), before);
    expect(store.get('s1')?.pr).toBe('merged');
  });

  it('keeps a header answer that lands while an older lookup is out', async () => {
    let release = (_: PrLookup) => {};
    lookupPr.mockImplementationOnce(() => new Promise<PrLookup>((resolve) => { release = resolve; }));
    const dir = checkout('feature');
    start(dir);
    store.follow('s1');
    await settle();
    store.headerRead(dir, 'feature', pr({ state: 'merged' }), Date.now() + 1);
    release({ kind: 'pr', pr: pr() });
    await settle();
    expect(store.get('s1')?.pr).toBe('merged');
  });

  it('reads a tree once for the sessions that share it', async () => {
    start(checkout('feature'));
    store.follow('s1');
    store.follow('s2');
    await settle();
    // Each finished turn may have opened the pull request, so each asks; the interval asks once.
    lookupPr.mockClear();
    await vi.advanceTimersByTimeAsync(DELIVERY_INTERVAL_MS);
    expect(lookupPr).toHaveBeenCalledTimes(1);
    expect(changes).toEqual(['s1', 's2']);
    store.unfollow('s1');
    expect(store.get('s1')).toBeUndefined();
    expect(store.get('s2')?.pr).toBe('open');
  });

  it('reports a reading that throws and goes on', async () => {
    const dir = checkout('feature');
    const onError = vi.fn();
    let broken = true;
    store = new DeliveryStore({
      git, settings: { get: () => on }, lookupPr, readDelta: readTree, defaultBranch: () => 'main', onError,
      cwdOf: () => { if (broken) throw new Error('busy'); return dir; },
    });
    store.follow('s1');
    await settle();
    expect(onError).toHaveBeenCalledTimes(1);
    broken = false;
    await vi.advanceTimersByTimeAsync(DELIVERY_INTERVAL_MS);
    expect(store.get('s1')?.pr).toBe('open');
  });
});
