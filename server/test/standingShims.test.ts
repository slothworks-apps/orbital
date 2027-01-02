import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterAll, describe, expect, it } from 'vitest';
import { makeShims, removeShims, shimPathHook } from '../src/standing/shims.js';

const BRANCH = 'agent/feedback/2027-01-02-2200';
const root = mkdtempSync(join(tmpdir(), 'orbital-shims-'));
const dir = makeShims(root, 'round-1', { branch: BRANCH, may: [], orbital: { port: 4242, tokenPath: '/data/api-token' } });
afterAll(() => { removeShims(dir); rmSync(root, { recursive: true, force: true }); });

const run = (command: string) => spawnSync('/bin/sh', ['-c', command], {
  env: { PATH: `${dir}:/usr/bin:/bin`, HOME: root }, encoding: 'utf8',
});

describe('the shims a round\'s PATH finds first', () => {
  it('refuse a push to main when it is called by its name', () => {
    const res = run('git push origin main');
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/user's/);
  });

  it.each([
    ['through sh -c', "sh -c 'git push origin main'"],
    ['through xargs', 'echo main | xargs -I % git push origin %'],
    ['through env', 'env -u FOO git push origin main'],
    ['through a pipe into a shell', 'echo "git push origin main" | sh'],
  ])('refuse the same push %s', (_how, command) => {
    const res = run(command);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/user's/);
  });

  it('let what is allowed through to the real program, which is not a shim', () => {
    const res = run('git --version');
    expect(res.status).toBe(0);
    expect(res.stdout).toMatch(/^git version/);
  });

  it('refuse an Orbital-only call the same way whichever program makes it', () => {
    const res = run('curl -s http://127.0.0.1:4242/api/sessions');
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/user's/);
  });

  it('comes first even when the shell sets its own PATH again, which its snapshot does before each command', () => {
    const hook = shimPathHook(dir, async () => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { command: 'git push origin main', timeout: 5 } } }) as never);
    return hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git push origin main' } } as never, undefined, {} as never).then((out) => {
      const { command, timeout } = (out as unknown as { hookSpecificOutput: { updatedInput: { command: string; timeout: number } } }).hookSpecificOutput.updatedInput;
      expect(timeout).toBe(5);
      const res = spawnSync('/bin/sh', ['-c', `PATH=/usr/bin:/bin; ${command}`], { env: { PATH: '/usr/bin:/bin', HOME: root }, encoding: 'utf8' });
      expect(res.status).toBe(1);
      expect(res.stderr).toMatch(/user's/);
    });
  });

  it('leaves a refusal of the hooks as it is, and a call that is not Bash', async () => {
    const deny = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'no' } };
    const refused = shimPathHook(dir, async () => deny as never);
    expect(await refused({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'x' } } as never, undefined, {} as never)).toEqual(deny);
    const other = shimPathHook(dir, async () => ({}));
    expect(await other({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: '/a' } } as never, undefined, {} as never)).toEqual({});
  });
});
