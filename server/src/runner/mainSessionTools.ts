/**
 * What the tools Orbital gives only to the main session share: the check that
 * refuses a subagent's call, and the text answer a handler returns. A
 * subagent sees every tool on the session's shared `orbital` MCP server, so
 * the refusal has to happen before the tool runs.
 */

import type { OrbitalTool, ToolResult } from '../providers/tools.js';

/** Refuses subagents with `reason`, which is what the subagent reads, and passes the main session. */
export function refuseSubagents(reason: string): NonNullable<OrbitalTool['beforeCall']> {
  return ({ subagent }) => (subagent ? reason : null);
}

/** A handler's answer as the MCP tool result: its text, marked an error when refused. */
export function textAnswer({ ok, text }: { ok: boolean; text: string }): ToolResult {
  return { content: [{ type: 'text', text }], ...(ok ? {} : { isError: true }) };
}
