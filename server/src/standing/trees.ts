/**
 * A round's own worktree (spec 2027-01-02-standing-agents-design § A round):
 * made from the default branch, taken away with the round. What a round left
 * behind is never committed by Orbital: a worktree with unfinished work, or one
 * no longer on its branch, stays where it is, and the round's record says so.
 */

import { existsSync } from 'node:fs';
import { checkoutOfCommonDir, resolveGitDirs } from '../git/gitState.js';
import type { GitCommands } from '../worktree/git.js';
import type { WorktreeService } from '../worktree/service.js';

type Worktrees = Pick<WorktreeService, 'options' | 'fetch' | 'checkLaunch' | 'reserveLaunchDir' | 'addLaunchWorktree' | 'copyLaunchFiles' | 'launchCwdOf' | 'rollbackInterrupted'>;

/** Null outside a repository, and in one without a commit, where there is nothing to branch from. */
export async function addRoundTree(
  worktrees: Worktrees, git: GitCommands, cwd: string, wanted: string, sessionId: string,
): Promise<{ tree: string; branch: string; cwd: string } | null> {
  const options = await worktrees.options(cwd);
  if (!options.git) return null;
  // Offline it starts from what is here.
  await worktrees.fetch(cwd);
  const remote = `origin/${options.defaultBranch}`;
  const base = await git.resolves(options.repoRoot, remote) ? remote : options.defaultBranch;
  if (!(await git.resolves(options.repoRoot, base))) return null;
  // Two rounds of one minute would want the same name.
  let branch = wanted;
  for (let n = 2; await git.branchExists(options.repoRoot, branch); n++) branch = `${wanted}-${n}`;
  const check = await worktrees.checkLaunch({ cwd, base, branch });
  if (!check.ok) throw new Error(check.message);
  const tree = worktrees.reserveLaunchDir(check, branch);
  try {
    await worktrees.addLaunchWorktree(check, tree, branch);
    await worktrees.copyLaunchFiles(check, tree);
  } catch (err) {
    // Whatever was made of it, as far as git registered it, is taken away again.
    await worktrees.rollbackInterrupted({ repoRoot: options.repoRoot, path: tree, branch, sessionId });
    throw err;
  }
  return { tree, branch, cwd: worktrees.launchCwdOf(check, cwd, tree) };
}

/**
 * Takes the worktree away, and its branch when it holds no commit another
 * branch or `origin` does not have. Throws, and leaves the worktree as it is,
 * when it has changes that are not committed, when it is not on `branch`, or
 * when git cannot say which of those holds.
 */
export async function dropRoundTree(git: GitCommands, tree: string, branch: string): Promise<void> {
  const dirs = existsSync(tree) ? resolveGitDirs(tree) : null;
  if (!dirs) return;
  const root = await git.mainCheckoutOf(dirs.root, dirs.commonDir);
  const changed = await git.uncommittedFiles(tree);
  if (changed === null) throw new Error(`The state of ${tree} could not be read, so it was left there.`);
  if (changed > 0) throw new Error(`${changed} change${changed === 1 ? '' : 's'} in ${tree} ${changed === 1 ? 'is' : 'are'} not committed, so the worktree was left there.`);
  const head = await git.git(tree, ['symbolic-ref', '-q', '--short', 'HEAD']);
  if (head.code !== 0 || head.stdout.trim() !== branch) throw new Error(`${tree} is not on ${branch}, so it was left there.`);
  const removed = await git.removeWorktree(root, tree, false);
  if (removed.code !== 0) throw new Error(removed.stderr.trim() || `The worktree ${tree} could not be removed.`);
  const own = await git.git(root, ['rev-list', '--count', branch, '--not', `--exclude=${branch}`, '--branches', '--remotes']);
  if (own.code === 0 && own.stdout.trim() === '0') await git.deleteBranch(root, branch);
}

/** The main checkout a folder belongs to: its own folder, unless it is a worktree of another. */
export function mainFolderOf(cwd: string): string {
  const dirs = resolveGitDirs(cwd);
  return (dirs && checkoutOfCommonDir(dirs.commonDir)) || cwd;
}
