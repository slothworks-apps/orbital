import type { CanUseTool, PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import { toolActionOf } from '@orbital/shared/toolActions';
import { withoutIntentMarker } from '../../transcript/backgroundTasks.js';
import type { DecisionRequest, DecisionResult } from '../types.js';

/**
 * Which surface a tool's ask belongs on. A plan is a permission request as far
 * as the SDK is concerned, but approving it changes the session's permission
 * mode, which no other approval does, so it gets its own kind. Total by
 * design: any tool that is neither a question nor a plan is an ordinary
 * permission prompt, which is the whole point — the CLI can ask about a tool
 * this build has never heard of and still get a surface instead of a
 * synthetic denial.
 */
export function decisionKindFor(toolName: string): DecisionRequest['kind'] {
  const { kind } = toolActionOf(toolName);
  return kind === 'question' || kind === 'plan' ? kind : 'permission';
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
    id: opts.toolUseID, kind: decisionKindFor(toolName), toolName, input, action: toolActionOf(toolName, input),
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
