/**
 * What the tools Orbital gives only to the main session share: the
 * `PreToolUse` hook that refuses a subagent's call, and the text answer a
 * handler returns. A subagent sees every tool on the session's shared
 * `orbital` MCP server, so the refusal has to happen in the hook, before the
 * tool runs.
 */

import type { HookInput, HookJSONOutput } from '@anthropic-ai/claude-agent-sdk';

/**
 * The refusal for a subagent's call, or null for the main session's (and for
 * any other hook event). `reason` is what the subagent reads.
 */
export function subagentDenial(input: HookInput, reason: string): HookJSONOutput | null {
  if (input.hook_event_name !== 'PreToolUse' || !input.agent_id) return null;
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
}

/** A `PreToolUse` hook that refuses subagents with `reason` and passes (`{}`) the main session. */
export function refuseSubagents(reason: string): (input: HookInput) => Promise<HookJSONOutput> {
  return (input) => Promise.resolve(subagentDenial(input, reason) ?? {});
}

/** A handler's answer as the MCP tool result: its text, marked an error when refused. */
export function textAnswer({ ok, text }: { ok: boolean; text: string }) {
  return { content: [{ type: 'text' as const, text }], ...(ok ? {} : { isError: true }) };
}
