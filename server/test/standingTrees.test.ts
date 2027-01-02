import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { GitCommands } from '../src/worktree/git.js';
import { addRoundTree, dropRoundTree, mainFolderOf } from '../src/standing/trees.js';

const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

function repo(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orbital-trees-')));
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 't@example.invalid']);
  git(dir, ['config', 'user.name', 'Test']);
  writeFileSync(join(dir, 'a.txt'), 'a');
  git(dir, ['add', '.']);
  git(dir, ['commit', '-qm', 'init']);
  return dir;
}

function roundWorktree(name: string) {
  const root = repo();
  const tree = join(root, '.trees', name);
  const branch = `agent/x/${name}`;
  git(root, ['worktree', 'add', '-q', '-b', branch, tree, 'main']);
  return { root, tree, branch };
}

const branchExists = (root: string, branch: string) => {
  try { git(root, ['rev-parse', '--verify', '-q', branch]); return true; } catch { return false; }
};

describe('taking a round\'s worktree away', () => {
  it('takes a clean one away, and its branch with it when it holds nothing of its own', async () => {
    const { root, tree, branch } = roundWorktree('clean');
    await dropRoundTree(new GitCommands(), tree, branch);
    expect(existsSync(tree)).toBe(false);
    expect(branchExists(root, branch)).toBe(false);
  });

  it('leaves one with work it did not commit as it is, and commits nothing', async () => {
    const { root, tree, branch } = roundWorktree('dirty');
    const before = git(root, ['rev-parse', branch]);
    writeFileSync(join(tree, 'new.txt'), 'unfinished');
    await expect(dropRoundTree(new GitCommands(), tree, branch)).rejects.toThrow('not committed');
    expect(existsSync(join(tree, 'new.txt'))).toBe(true);
    expect(git(root, ['rev-parse', branch])).toBe(before);
  });

  it('leaves one that is no longer on its branch as it is', async () => {
    const { root, tree, branch } = roundWorktree('detached');
    git(tree, ['checkout', '-q', '--detach']);
    await expect(dropRoundTree(new GitCommands(), tree, branch)).rejects.toThrow('not on');
    expect(existsSync(tree)).toBe(true);
    expect(branchExists(root, branch)).toBe(true);
  });

  it('leaves one as it is when git cannot say what is uncommitted', async () => {
    const { tree, branch } = roundWorktree('unknown');
    const stub = new GitCommands();
    stub.uncommittedFiles = async () => null;
    await expect(dropRoundTree(stub, tree, branch)).rejects.toThrow('could not be read');
    expect(existsSync(tree)).toBe(true);
  });

  it('finds the main checkout from inside a worktree', () => {
    const { root, tree } = roundWorktree('main');
    expect(mainFolderOf(tree)).toBe(root);
    expect(mainFolderOf(root)).toBe(root);
  });
});

describe('making a round\'s worktree', () => {
  it('takes away what it made when its setup fails after git added it', async () => {
    const rollbackInterrupted = vi.fn(async () => {});
    const worktrees = {
      options: async () => ({ git: true, repoRoot: '/repo', defaultBranch: 'main' }),
      fetch: async () => {},
      checkLaunch: async () => ({ ok: true, repoRoot: '/repo', base: 'main' }),
      reserveLaunchDir: () => '/repo/.trees/x',
      addLaunchWorktree: async () => {},
      copyLaunchFiles: async () => { throw new Error('no space left'); },
      launchCwdOf: () => '/repo/.trees/x',
      rollbackInterrupted,
    };
    const stub = new GitCommands();
    stub.resolves = async () => true;
    stub.branchExists = async () => false;
    await expect(addRoundTree(worktrees as never, stub, '/repo', 'agent/x/1', 'sess')).rejects.toThrow('no space left');
    expect(rollbackInterrupted).toHaveBeenCalledWith({ repoRoot: '/repo', path: '/repo/.trees/x', branch: 'agent/x/1', sessionId: 'sess' });
  });
});
