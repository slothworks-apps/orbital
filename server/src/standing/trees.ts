/** A round's own worktree (spec 2027-01-02-standing-agents-design § A round): made from the default branch, gone with the round. */

import { existsSync } from 'node:fs';
import { resolveGitDirs } from '../git/gitState.js';
import type { GitCommands } from '../worktree/git.js';
import type { WorktreeService } from '../worktree/service.js';

type Worktrees = Pick<WorktreeService, 'options' | 'fetch' | 'checkLaunch' | 'reserveLaunchDir' | 'addLaunchWorktree' | 'copyLaunchFiles' | 'launchCwdOf'>;

/** Null outside a repository, and in one without a commit, where there is nothing to branch from. */
export async function addRoundTree(
  worktrees: Worktrees, git: GitCommands, cwd: string, wanted: string,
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
  await worktrees.addLaunchWorktree(check, tree, branch);
  await worktrees.copyLaunchFiles(check, tree);
  return { tree, branch, cwd: worktrees.launchCwdOf(check, cwd, tree) };
}

/**
 * Takes the worktree away. What the round had not committed is committed on
 * its branch first, so nothing it did is lost; the branch goes only when it
 * holds no commit another branch or `origin` does not have.
 */
export async function dropRoundTree(git: GitCommands, tree: string, branch: string): Promise<void> {
  const dirs = existsSync(tree) ? resolveGitDirs(tree) : null;
  if (!dirs) return;
  const root = await git.mainCheckoutOf(dirs.root, dirs.commonDir);
  if ((await git.uncommittedFiles(tree)) ?? 0) {
    await git.git(tree, ['add', '-A']);
    await git.git(tree, ['-c', 'core.hooksPath=/dev/null', 'commit', '--no-gpg-sign', '-qm', 'Unfinished work of a round']);
    // No name to commit under, or a lock: the worktree stays rather than the work going.
    if ((await git.uncommittedFiles(tree)) ?? 1) throw new Error(`The unfinished work in ${tree} could not be committed, so the worktree was left there.`);
  }
  const removed = await git.removeWorktree(root, tree, true);
  if (removed.code !== 0) throw new Error(removed.stderr.trim() || `The worktree ${tree} could not be removed.`);
  const own = await git.git(root, ['rev-list', '--count', branch, '--not', `--exclude=${branch}`, '--branches', '--remotes']);
  if (own.code === 0 && own.stdout.trim() === '0') await git.deleteBranch(root, branch);
}
