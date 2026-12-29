import { mcpLoginUrl } from '../../mcp/login.js';
import { shapeMcpServers } from '../../mcp/rows.js';
import { McpStatusTimeoutError, type McpControls } from '../types.js';
import type { McpControl, SdkQuery } from './sdk.js';

/** The live query's MCP control `name`, or an error when this CLI has none — never a silent no-op. */
function control<K extends keyof McpControl>(query: SdkQuery, name: K): NonNullable<McpControl[K]> {
  const method = query[name];
  if (typeof method !== 'function') throw new Error(`this session's CLI cannot ${name}`);
  return (method as (...args: never[]) => unknown).bind(query) as NonNullable<McpControl[K]>;
}

/**
 * The MCP controls of one live query. `snapshot` is the server list
 * `system/init` carried — the last known one, null before it came.
 */
export function mcpControls(query: SdkQuery, snapshot: () => unknown[] | null): McpControls {
  return {
    /**
     * Asked live; the snapshot answers only when the CLI has no
     * `mcpServerStatus` at all. A call that throws or outlasts `timeoutMs` is
     * an error — the snapshot would show a session that stopped answering as
     * fine.
     */
    async servers(config, timeoutMs) {
      if (!query.mcpServerStatus) {
        const known = snapshot();
        if (!known) throw new Error("this session's CLI cannot list its MCP servers yet");
        return shapeMcpServers(known, config);
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new McpStatusTimeoutError(`the session did not answer within ${timeoutMs / 1000} s`)),
          timeoutMs,
        );
      });
      try {
        const raw = await Promise.race([query.mcpServerStatus(), timeout]);
        return shapeMcpServers(raw, config);
      } finally {
        clearTimeout(timer);
      }
    },
    async reconnect(name) {
      await control(query, 'reconnectMcpServer')(name);
    },
    async toggle(name, enabled) {
      await control(query, 'toggleMcpServer')(name, enabled);
    },
    async login(name) {
      const answer = await control(query, 'mcpAuthenticate')(name);
      return { authUrl: mcpLoginUrl(answer) };
    },
    async reload() {
      await control(query, 'reloadPlugins')();
    },
  };
}
