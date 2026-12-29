import { createSdkMcpServer, type SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk';
import { VIEW_TOOL_NAME } from '@orbital/shared/views';
import { controlTools, type ControlCall } from '../../runner/controlTools.js';
import { archiveSessionTool, listSessionsTool, type SessionKeeper } from '../../runner/sessionsTools.js';
import { MENTIONS_INSTRUCTIONS, ORBITAL_MCP_SERVER, spawnSessionTool, type Spawner } from '../../runner/spawnTool.js';

/**
 * The session's `orbital` server: `spawn_session` when the Runner can spawn,
 * `list_sessions` and `archive_session` when it can look after sessions,
 * `orbital_operations`, `orbital_read` and `orbital_act` when it can call
 * Orbital's own routes, and whatever else Orbital adds (the harness's tools, spec
 * 2026-09-30-session-harness-design § The agent's tools).
 */
export function orbitalMcpServer(
  parentId: string,
  backs: { spawn?: Spawner; keeper?: SessionKeeper; control?: ControlCall },
  extra?: {
    tools?: SdkMcpToolDefinition<any>[]; instructions?: string; getDeviceName?: (id: string) => string | null;
    /** Whether a Labs switch is on, read at each call: an operation of one that is off is not offered. */
    labsOn?: (key: string) => boolean;
  },
) {
  const { spawn, keeper, control } = backs;
  const instructions = [spawn || control ? MENTIONS_INSTRUCTIONS : '', extra?.instructions ?? '']
    .filter((part) => part !== '').join('\n');
  const server = createSdkMcpServer({
    name: ORBITAL_MCP_SERVER,
    ...(instructions ? { instructions } : {}),
    tools: [
      ...(spawn ? [spawnSessionTool(parentId, spawn)] : []),
      ...(keeper ? [listSessionsTool(parentId, keeper), archiveSessionTool(parentId, keeper)] : []),
      ...(control ? controlTools(parentId, control, extra?.getDeviceName, extra?.labsOn) : []),
      ...(extra?.tools ?? []),
    ],
  });
  // A generated view that waits on the user may wait for hours, and the
  // user's `MCP_TOOL_TIMEOUT` is for their own servers, so it must not cut
  // it short. Only a session given `show_view` lifts it; every other keeps
  // the CLI's timeout as before.
  const waitsOnUser = extra?.tools?.some((t) => t.name === VIEW_TOOL_NAME) === true;
  return waitsOnUser ? { ...server, timeout: ORBITAL_TOOL_TIMEOUT_MS } : server;
}

/**
 * The tool-call timeout of Orbital's own MCP server: the most the CLI takes
 * (a timer's limit, about 24 days), in place of `MCP_TOOL_TIMEOUT` or the
 * CLI's default.
 */
export const ORBITAL_TOOL_TIMEOUT_MS = 2_147_483_647;
