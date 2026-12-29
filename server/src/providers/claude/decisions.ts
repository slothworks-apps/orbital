import type { CanUseTool, PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import { withoutIntentMarker } from '../../transcript/backgroundTasks.js';
import type { DecisionRequest, DecisionResult } from '../types.js';

/** The tool whose call becomes a question card rather than a permission prompt. */
const QUESTION_TOOL = 'AskUserQuestion';

/**
 * The tool that asks to leave plan mode. It is a permission request as far as
 * the SDK is concerned, but approving it does something no other approval
 * does — it changes the session's permission mode — so it gets its own kind.
 */
const PLAN_TOOL = 'ExitPlanMode';

/**
 * Which surface a tool's ask belongs on. Total by design: any tool that is not
 * one of the two named ones is an ordinary permission prompt, which is the
 * whole point — the CLI can ask about a tool this build has never heard of and
 * still get a surface instead of a synthetic denial.
 */
export function decisionKindFor(toolName: string): DecisionRequest['kind'] {
  if (toolName === QUESTION_TOOL) return 'question';
  if (toolName === PLAN_TOOL) return 'plan';
  return 'permission';
}

/**
 * The SDK's `canUseTool` arguments as the Runner's request. `callOf` answers
 * which `Agent` call dispatched a subagent.
 */
export function decisionRequest(
  toolName: string,
  input: Record<string, unknown>,
  opts: Parameters<CanUseTool>[2],
  callOf: (agentId: string) => string | null,
): DecisionRequest {
  const { agentID } = opts;
  return {
    id: opts.toolUseID, kind: decisionKindFor(toolName), toolName, input,
    agent: typeof agentID === 'string' && agentID !== '' ? { call: () => callOf(agentID) } : null,
    ...(typeof opts.title === 'string' ? { title: opts.title } : {}),
    ...(typeof opts.displayName === 'string' ? { displayName: opts.displayName } : {}),
    // A background shell's `[wait]`/`[keep]` is said to Orbital, not to the user.
    ...(typeof opts.description === 'string' ? { description: withoutIntentMarker(opts.description) } : {}),
    ...(opts.defaultToNo === true ? { defaultToNo: true } : {}),
    signal: opts.signal,
  };
}

/**
 * The Runner's answer as the SDK takes it. `decisionClassification` is
 * telemetry only, but the SDK asks hosts that actually prompt a human to say
 * so rather than let the CLI infer it.
 */
export function permissionResult(result: DecisionResult): PermissionResult {
  if (result.allowed) {
    return {
      behavior: 'allow',
      ...(result.input ? { updatedInput: result.input } : {}),
      ...(result.byUser ? { decisionClassification: 'user_temporary' } : {}),
    };
  }
  return {
    behavior: 'deny',
    message: result.message,
    ...(result.byUser ? { decisionClassification: 'user_reject' } : {}),
  };
}
