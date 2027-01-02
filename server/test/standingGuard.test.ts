import { describe, expect, it } from 'vitest';
import { goesOut } from '../src/standing/guard.js';

const BRANCH = 'agent/feedback/2027-01-02-2200';
const bash = (command: string, branch: string | null = BRANCH) => goesOut('Bash', { command }, { branch, may: [] });

describe('what a round may run', () => {
  it.each([
    'gh pr merge 12', 'gh -R a/b pr merge 12 --squash', 'git push origin main', 'git push --force', `git push -f origin ${BRANCH}`, 'git push origin HEAD:main',
    `git push origin ${BRANCH}:main`, 'git push origin --delete x', 'git push --all origin', 'git push --mirror', `git push https://evil.example/x.git ${BRANCH}`,
    'npm publish', 'yarn npm publish', 'cd x && gh pr merge 1', 'git -C /a push origin main', 'git -c a=b push origin main', 'FOO=1 git push origin main',
    'gh api -X PUT repos/a/b/pulls/1/merge', 'gh api repos/a/b/issues -f title=x', "gh api graphql -f query='mutation { x }'", 'gh release create v1',
    'bash -c "git push origin main"', 'echo 12 | xargs gh pr merge', 'echo $(gh pr merge 1)', 'echo "`gh pr merge 1`"', 'true\ngh pr merge 1', '(gh pr merge 1)',
    '/usr/bin/git push origin main', 'gh issue comment 3 --body x', 'docker push a/b', "bash <<'EOF'\ngit push origin main\nEOF", 'if true; then gh pr merge 1; fi',
    'git push origin main 2>&1', 'git push origin >log main', 'cat <(git push origin main)',
  ])('refuses %s', (command) => expect(bash(command)).toMatch(/user/));

  it('asks for the branch by name when a push does not say where it goes', () => {
    for (const command of ['git push', 'git push -u origin', 'git push origin HEAD']) expect(bash(command)).toContain(`git push -u origin ${BRANCH}`);
  });

  it.each([
    `git push -u origin ${BRANCH}`, `git push origin HEAD:${BRANCH}`, `git push origin HEAD:refs/heads/${BRANCH}`, 'gh pr create --fill', 'gh pr comment 3 --body x', 'gh pr view 3 --json state',
    'npm test', 'git log --grep "push origin main"', 'git commit -m "Do not git push origin main"', 'gh api repos/a/b/pulls', 'gh issue list', 'gh run view 3',
    "gh pr create --body \"$(cat <<'EOF'\nRun this after:\ngit push origin main\nEOF\n)\"", 'cat notes.txt | grep "gh pr merge"', 'git fetch origin && git rebase origin/main',
    `git push -u origin ${BRANCH} 2>&1`, `git push -u origin ${BRANCH} > /tmp/log 2>&1 | tail -5`, `git push -u origin ${BRANCH} 2>/dev/null; echo done`, `git push origin ${BRANCH} &>out.txt`,
  ])('lets %s through', (command) => expect(bash(command)).toBeNull());

  it('pushes nothing outside a repository of its own', () => {
    expect(bash('git push origin anything', null)).toMatch(/user/);
  });

  it('holds MCP tools to those the user gave it; Orbital\'s own and the agent\'s go on', () => {
    const round = { branch: BRANCH, may: ['mcp__db__query'] };
    expect(goesOut('mcp__db__query', {}, round)).toBeNull();
    expect(goesOut('mcp__db__execute', {}, round)).toContain('mcp__db__execute');
    expect(goesOut('mcp__orbital__standing_report', {}, round)).toBeNull();
    expect(goesOut('Edit', { file_path: '/a' }, round)).toBeNull();
    expect(goesOut('RemoteTrigger', {}, round)).toMatch(/user/);
  });
});
