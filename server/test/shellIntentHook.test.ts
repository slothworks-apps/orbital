import { describe, it, expect } from 'vitest';
import type { HookInput } from '@anthropic-ai/claude-agent-sdk';
import {
  FOREGROUND_MAX_TIMEOUT_MS, KEPT_SHELL_TIMEOUT_MS, SHELL_INTENT_DENIAL, WAIT_SHELL_DEFAULT_TIMEOUT_MS,
  WAIT_SHELL_MAX_TIMEOUT_MS, sessionEnv, shellIntentHooks,
} from '../src/runner/shellIntentHook.js';

// Spec 2026-10-08-kept-shells-design § Behaviour 2.
async function decide(toolName: string, toolInput: Record<string, unknown>, ownsTimeoutCap = true) {
  const [matcher] = shellIntentHooks({ ownsTimeoutCap }).PreToolUse!;
  const input = {
    hook_event_name: 'PreToolUse', session_id: 's', transcript_path: '/t', cwd: '/w',
    tool_name: toolName, tool_input: toolInput, tool_use_id: 'tu1',
  } as HookInput;
  expect(matcher.matcher).toBe('Bash');
  return matcher.hooks[0](input, 'tu1', { signal: new AbortController().signal });
}

describe('the background shell intent hook', () => {
  it('denies a background Bash without a marker, telling the agent how to repeat it', async () => {
    expect(await decide('Bash', { command: 'npm run dev', description: 'Start the dev server', run_in_background: true }))
      .toEqual({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: SHELL_INTENT_DENIAL,
        },
      });
    expect((await decide('Bash', { command: 'npm run dev', run_in_background: true })))
      .toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
    // A marker elsewhere in the description is not the marker.
    expect((await decide('Bash', { command: 'make', description: 'Build [wait]', run_in_background: true })))
      .toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
  });

  it('lets a call whose timeout needs no change and any other tool through without a decision', async () => {
    // No `permissionDecision` at all: an `allow` here would skip Orbital's
    // own permission flow (`canUseTool`).
    for (const [tool, input] of [
      ['Bash', { command: 'npm test', description: '[wait] Run the tests', run_in_background: true, timeout: WAIT_SHELL_MAX_TIMEOUT_MS }],
      ['Bash', { command: 'npm run dev', description: '[keep] Start the dev server', run_in_background: true, timeout: 60_000 }],
      ['Bash', { command: 'ls', description: 'List files' }],
      ['Bash', { command: 'make', run_in_background: false, timeout: FOREGROUND_MAX_TIMEOUT_MS }],
      ['Monitor', { command: 'tail -f log', run_in_background: true }],
    ] as const) {
      expect(await decide(tool, input)).toEqual({});
    }
  });

  // Spec 2026-12-03-kept-shells-run-until-stopped.
  const updated = (call: Record<string, unknown>, timeout: number) =>
    ({ hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { ...call, timeout } } });

  it('gives a kept shell without a timeout of its own the longest one', async () => {
    for (const timeout of [undefined, 0, -5, '600000']) {
      const call = { command: 'npm run dev', description: '[KEEP] Start the dev server', run_in_background: true, timeout };
      expect(await decide('Bash', call)).toEqual(updated(call, KEPT_SHELL_TIMEOUT_MS));
    }
  });

  it('gives a waited-on shell the default timeout, and cuts a longer one than allowed', async () => {
    const plain = { command: 'npm test', description: '[wait] Run the tests', run_in_background: true };
    expect(await decide('Bash', plain)).toEqual(updated(plain, WAIT_SHELL_DEFAULT_TIMEOUT_MS));
    const long = { ...plain, timeout: WAIT_SHELL_MAX_TIMEOUT_MS + 1 };
    expect(await decide('Bash', long)).toEqual(updated(long, WAIT_SHELL_MAX_TIMEOUT_MS));
  });

  it('holds a foreground call to the CLI`s default cap only while Orbital raised it', async () => {
    const call = { command: 'make', description: 'Build', timeout: FOREGROUND_MAX_TIMEOUT_MS + 1 };
    expect(await decide('Bash', call)).toEqual(updated(call, FOREGROUND_MAX_TIMEOUT_MS));
    expect(await decide('Bash', call, false)).toEqual({});
  });
});

describe('a session`s environment', () => {
  it('adds Orbital`s variables and raises the timeout cap', () => {
    expect(sessionEnv({ PATH: '/bin' })).toEqual({
      env: {
        PATH: '/bin',
        CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1',
        CLAUDE_CODE_ARTIFACT: '1',
        BASH_MAX_TIMEOUT_MS: String(KEPT_SHELL_TIMEOUT_MS),
      },
      ownsTimeoutCap: true,
    });
  });

  it('keeps a timeout cap the user set', () => {
    const { env, ownsTimeoutCap } = sessionEnv({ BASH_MAX_TIMEOUT_MS: '3600000' });
    expect(env.BASH_MAX_TIMEOUT_MS).toBe('3600000');
    expect(ownsTimeoutCap).toBe(false);
  });
});
