import { createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk';
import { HARNESS_START_TOOL } from '@orbital/shared/harness';
import { VIEW_TOOL_NAME } from '@orbital/shared/views';
import { ORBITAL_MCP_SERVER } from '../../runner/spawnTool.js';
import type { ClaudeSessionTools } from './sessionTools.js';

/** The session's `orbital` server, in this process: the SDK hands the CLI's calls straight to the tools. */
export function orbitalMcpServer({ tools, instructions }: ClaudeSessionTools) {
  const server = createSdkMcpServer({
    name: ORBITAL_MCP_SERVER,
    ...(instructions ? { instructions } : {}),
    tools,
  });
  // A call that waits on the user, a generated view or the offer of a
  // harness, may wait for hours, and the user's `MCP_TOOL_TIMEOUT` is for
  // their own servers, so it must not cut it short. Only a session given
  // such a tool lifts it; every other keeps the CLI's timeout as before.
  const waitsOnUser = tools.some((t) => t.name === VIEW_TOOL_NAME || t.name === HARNESS_START_TOOL);
  return waitsOnUser ? { ...server, timeout: ORBITAL_TOOL_TIMEOUT_MS } : server;
}

/**
 * The tool-call timeout of Orbital's own MCP server: the most the CLI takes
 * (a timer's limit, about 24 days), in place of `MCP_TOOL_TIMEOUT` or the
 * CLI's default.
 */
export const ORBITAL_TOOL_TIMEOUT_MS = 2_147_483_647;
