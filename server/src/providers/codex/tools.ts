import { orbitalTools } from '../../runner/orbitalTools.js';
import { ORBITAL_MCP_SERVER } from '../../runner/spawnTool.js';
import type { IssuedToolServer, ToolServerOptions } from '../toolServer.js';
import type { OrbitalTool } from '../tools.js';
import type { DriverStart } from '../types.js';
import { CODEX_TOOL_SERVER } from './items.js';

/** A session's tools as its Codex reaches them, for as long as the process lives. */
export interface SessionToolServer extends IssuedToolServer {
  name: string;
  /** Whether a tool is one Orbital runs without asking the user, as in every other session. */
  needsNoCard(tool: string): boolean;
}

/** Longer than anyone leaves a view waiting for them: a tool's answer can be the user's. */
const TOOL_TIMEOUT_SEC = 7 * 24 * 60 * 60;

/** Orbital's texts name its tools as Claude's CLI does; Codex has them under its own server's name. */
export function namedForCodex(text: string): string {
  return text.replaceAll(`mcp__${ORBITAL_MCP_SERVER}__`, `mcp__${CODEX_TOOL_SERVER}__`);
}

/** Has the session's tools served, and the driver's `own` with them, or null where Orbital serves none. `threadId` is its main loop's. */
export function serveTools(
  { sessionId, tools, issueToolServer }: DriverStart, threadId: () => string | null, own: OrbitalTool[],
): SessionToolServer | null {
  const all = orbitalTools(sessionId, tools);
  const given = {
    ...all,
    tools: [...all.tools, ...own].map((tool) => ({ ...tool, description: namedForCodex(tool.description) })),
    ...(all.instructions !== undefined ? { instructions: namedForCodex(all.instructions) } : {}),
  };
  if (!issueToolServer) return null;
  const quiet = new Set(given.tools.filter(({ asks }) => !asks).map(({ name }) => name));
  const issued = issueToolServer(given, { identify: originOf(threadId) });
  return {
    name: CODEX_TOOL_SERVER, url: issued.url, token: issued.token,
    revoke: () => issued.revoke(), needsNoCard: (tool) => quiet.has(tool),
  };
}

/** Codex says with each call which thread makes it, a subagent having one of its own, and by which item. */
const originOf = (main: () => string | null): ToolServerOptions['identify'] => ({ meta }) => {
  const { threadId, callId } = meta ?? {};
  if (typeof threadId !== 'string') return undefined;
  return { subagent: threadId !== main(), ...(typeof callId === 'string' ? { id: callId } : {}) };
};

/**
 * The server as Codex's configuration of one thread. Sent over stdio with the
 * thread, so the token is in no file, on no command line, and not in the
 * environment, which every command Codex runs would see (spec
 * 2026-12-29-codex-a-working-session-design § Orbital's tools).
 */
export function toolServerConfig({ name, url, token }: SessionToolServer): Record<string, unknown> {
  return {
    [`mcp_servers.${name}`]: { url, http_headers: { Authorization: `Bearer ${token}` }, tool_timeout_sec: TOOL_TIMEOUT_SEC },
    // Given to the model as they are. Through `exec`, which has every other
    // tool, a call that waits for the user has the model ask twice a minute
    // whether it is done (adr codex-asks-through-a-tool-of-orbitals).
    'features.code_mode.direct_only_tool_namespaces': [`mcp__${name}`],
  };
}
