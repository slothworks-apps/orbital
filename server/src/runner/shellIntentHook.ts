import type { HookCallbackMatcher, HookEvent, HookInput, HookJSONOutput } from '@anthropic-ai/claude-agent-sdk';
import { shellIntentOf } from '../transcript/backgroundTasks.js';

/**
 * Every background shell an Orbital session starts says what it is for
 * (spec 2026-10-08-kept-shells-design § 2): a `PreToolUse` hook on `Bash`,
 * passed to `query()` through the SDK's programmatic `hooks` option. It lives
 * in Orbital's process, applies only to the sessions Orbital runs — their
 * subagents' calls included, as they run in the same query — and writes
 * nothing to any settings file.
 */

/** What the agent reads when a background `Bash` comes without a marker. */
export const SHELL_INTENT_DENIAL =
  'Orbital needs every background shell to say what it is for. Repeat this Bash call with its ' +
  'description starting with [wait] if you will wait for the command to finish (a test suite, a build), ' +
  'or with [keep] if you are leaving it running (a dev server, a watcher, anything that does not end on ' +
  'its own). A [wait] shell keeps the session shown as working; a [keep] shell does not.';

/**
 * How long a kept shell may run: the longest timer Node and Bun can arm
 * (2^31 - 1 ms, about 24.8 days), so in practice until it is stopped or its
 * session ends. The CLI stops every background shell at a deadline, its
 * `timeout`, and caps that at `BASH_MAX_TIMEOUT_MS`; Orbital raises that cap
 * to this in a session's environment (`sessionEnv`) and gives a `[keep]`
 * shell without a `timeout` of its own this one (spec
 * 2026-12-03-kept-shells-run-until-stopped).
 */
export const KEPT_SHELL_TIMEOUT_MS = 2 ** 31 - 1;

/** How long a `[wait]` shell runs when the agent gives it no `timeout`. */
export const WAIT_SHELL_DEFAULT_TIMEOUT_MS = 10 * 60_000;

/** The longest `timeout` a `[wait]` shell may ask for; a longer one is cut to it. */
export const WAIT_SHELL_MAX_TIMEOUT_MS = 30 * 60_000;

/**
 * The CLI's own cap on a foreground `Bash` call's `timeout` when
 * `BASH_MAX_TIMEOUT_MS` is not set. Raising that variable for kept shells
 * raises this cap too, so the hook holds foreground calls to it.
 */
export const FOREGROUND_MAX_TIMEOUT_MS = 10 * 60_000;

const minutes = (ms: number) => `${ms / 60_000} minutes`;

/** The same rule, up front, in the session instructions — so a denial is the exception. */
export const SHELL_INTENT_INSTRUCTION =
  'Start the description of every Bash call you run in the background with [wait] when you will wait ' +
  'for it to finish, or [keep] when you leave it running (a dev server, a watcher). Orbital shows the ' +
  'session as working while a [wait] shell runs, and not for a [keep] one; a background call with ' +
  `neither is refused. A [wait] shell is stopped after ${minutes(WAIT_SHELL_DEFAULT_TIMEOUT_MS)} unless ` +
  `you pass a longer timeout, up to ${minutes(WAIT_SHELL_MAX_TIMEOUT_MS)}, for a task you expect to take ` +
  'longer; a [keep] shell runs until it is stopped.';

function positive(timeout: unknown): timeout is number {
  return typeof timeout === 'number' && timeout > 0;
}

/** The call with its `timeout` replaced, passed on without a permission decision. */
function withTimeout(toolInput: Record<string, unknown>, timeout: number): HookJSONOutput {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { ...toolInput, timeout } } };
}

/**
 * The `timeout` a `Bash` call runs with, or undefined to leave the call as it
 * came. `foregroundCapMs` is set only when Orbital raised
 * `BASH_MAX_TIMEOUT_MS`; under the user's own value the CLI's cap is theirs.
 */
function timeoutFor(
  toolInput: Record<string, unknown>,
  intent: 'wait' | 'keep' | undefined,
  foregroundCapMs: number | undefined,
): number | undefined {
  const asked = toolInput.timeout;
  if (toolInput.run_in_background !== true) {
    return foregroundCapMs !== undefined && positive(asked) && asked > foregroundCapMs ? foregroundCapMs : undefined;
  }
  if (intent === 'keep') return positive(asked) ? undefined : KEPT_SHELL_TIMEOUT_MS;
  if (!positive(asked)) return WAIT_SHELL_DEFAULT_TIMEOUT_MS;
  return asked > WAIT_SHELL_MAX_TIMEOUT_MS ? WAIT_SHELL_MAX_TIMEOUT_MS : undefined;
}

/**
 * The hook. A pass is `{}` or an `updatedInput`, never an `allow`: an allow
 * from a hook would skip `canUseTool`, and with it Orbital's permission
 * cards. With `updatedInput` and no decision the CLI asks `canUseTool` about
 * the updated call as it would about the original.
 */
function checkShell(input: HookInput, foregroundCapMs: number | undefined): Promise<HookJSONOutput> {
  if (input.hook_event_name !== 'PreToolUse' || input.tool_name !== 'Bash') return Promise.resolve({});
  const toolInput = input.tool_input && typeof input.tool_input === 'object' ? (input.tool_input as Record<string, unknown>) : {};
  const intent = shellIntentOf(toolInput.description);
  if (toolInput.run_in_background === true && intent === undefined) {
    return Promise.resolve({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: SHELL_INTENT_DENIAL,
      },
    });
  }
  const timeout = timeoutFor(toolInput, intent, foregroundCapMs);
  return Promise.resolve(timeout === undefined ? {} : withTimeout(toolInput, timeout));
}

/**
 * Orbital's hooks for `Options.hooks`. `ownsTimeoutCap`: Orbital set
 * `BASH_MAX_TIMEOUT_MS` for this session (`sessionEnv`), so foreground calls
 * are held to the CLI's default cap.
 */
export function shellIntentHooks(
  { ownsTimeoutCap = false }: { ownsTimeoutCap?: boolean } = {},
): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
  const foregroundCapMs = ownsTimeoutCap ? FOREGROUND_MAX_TIMEOUT_MS : undefined;
  return { PreToolUse: [{ matcher: 'Bash', hooks: [(input) => checkShell(input, foregroundCapMs)] }] };
}

/**
 * What Orbital adds to a session's environment `base` — the server's own,
 * or a Claude directory's (`envFor`), which replaces it:
 * - `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS`: `session_state_changed` is sent
 *   only when asked for (`cliState`).
 * - `CLAUDE_CODE_ARTIFACT` gives the session the Artifact tool, which reads
 *   the account's private claude.ai artifacts (adr
 *   orbital-sessions-get-the-artifact-tool).
 * - `BASH_MAX_TIMEOUT_MS`, raised to `KEPT_SHELL_TIMEOUT_MS` so a `[keep]`
 *   shell is not stopped at the CLI's cap — unless `base` already sets it,
 *   which is the user's choice and stays (`ownsTimeoutCap` false).
 */
export function sessionEnv(base: Record<string, string | undefined>): {
  env: Record<string, string | undefined>;
  ownsTimeoutCap: boolean;
} {
  const ownsTimeoutCap = !base.BASH_MAX_TIMEOUT_MS;
  return {
    env: {
      ...base,
      CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1',
      CLAUDE_CODE_ARTIFACT: '1',
      ...(ownsTimeoutCap ? { BASH_MAX_TIMEOUT_MS: String(KEPT_SHELL_TIMEOUT_MS) } : {}),
    },
    ownsTimeoutCap,
  };
}
