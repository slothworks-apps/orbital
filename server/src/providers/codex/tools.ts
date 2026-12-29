import { orbitalTools } from '../../runner/orbitalTools.js';
import { ORBITAL_MCP_SERVER } from '../../runner/spawnTool.js';
import type { IssuedToolServer, ToolServerCall } from '../toolServer.js';
import type { DriverStart } from '../types.js';

/** A session's tools as its Codex reaches them, for as long as the process lives. */
export interface SessionToolServer extends IssuedToolServer {
  name: string;
  /** Whether a tool is one Orbital runs without asking the user, as in every other session. */
  needsNoCard(tool: string): boolean;
}

/** Longer than anyone leaves a view waiting for them: a tool's answer can be the user's. */
const TOOL_TIMEOUT_SEC = 7 * 24 * 60 * 60;

/**
 * Has the session's tools served, or null when it was given none. `callId`
 * finds the row of a call, which Codex does not name to the server.
 */
export function serveTools(
  { sessionId, tools, issueToolServer }: DriverStart, callId: (call: ToolServerCall) => Promise<string | undefined>,
): SessionToolServer | null {
  const given = orbitalTools(sessionId, tools);
  if (!issueToolServer || given.tools.length === 0) return null;
  const quiet = new Set(given.tools.filter(({ asks }) => !asks).map(({ name }) => name));
  const issued = issueToolServer(given, { callId });
  return {
    name: ORBITAL_MCP_SERVER, url: issued.url, token: issued.token,
    revoke: () => issued.revoke(), needsNoCard: (tool) => quiet.has(tool),
  };
}

/**
 * The server as Codex's configuration of one thread. Sent over stdio with the
 * thread, so the token is in no file, on no command line, and not in the
 * environment, which every command Codex runs would see (spec
 * 2026-12-29-codex-a-working-session-design § Orbital's tools).
 */
export function toolServerConfig({ name, url, token }: SessionToolServer): Record<string, unknown> {
  return {
    [`mcp_servers.${name}`]: { url, http_headers: { Authorization: `Bearer ${token}` }, tool_timeout_sec: TOOL_TIMEOUT_SEC },
  };
}
