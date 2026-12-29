import { ORBITAL_MCP_SERVER } from '../../runner/spawnTool.js';
import type { McpServerRow } from '../../types.js';
import { loginPage } from '../../mcp/login.js';
import { McpStatusTimeoutError, type McpControls } from '../types.js';
import { CODEX_TOOL_SERVER } from './items.js';
import { everyPage, record, type Notification } from './protocol.js';
import type { RpcClient } from './rpc.js';

/** Codex's words for how a server is, as the rows have them. */
const STATUS: Record<string, string> = {
  connected: 'connected', failed: 'failed', cancelled: 'failed', authenticationRequired: 'needs-auth', disabled: 'disabled',
};

function rowOf(value: unknown): McpServerRow | null {
  const it = record(value);
  if (!it || typeof it.name !== 'string') return null;
  const status = STATUS[String(it.runtimeStatus)] ?? 'pending';
  const plugin = typeof it.pluginId === 'string' ? it.pluginId : undefined;
  const own = it.name === CODEX_TOOL_SERVER;
  return {
    name: own ? ORBITAL_MCP_SERVER : it.name, status, editable: false,
    // One a plugin brought is switched with the plugin.
    toggleable: !own && plugin === undefined,
    ...(own ? { origin: 'built-in' } : {}), ...(plugin !== undefined ? { plugin } : {}),
    ...(status === 'connected' ? { toolCount: Object.keys(record(it.tools) ?? {}).length } : {}),
    ...(status === 'failed' && typeof it.toolsError === 'string' ? { error: it.toolsError } : {}),
  };
}

/** A name as one part of a path into Codex's configuration, whatever is in it. */
const quoted = (name: string): string => JSON.stringify(name);

/**
 * The MCP servers of one session. They are the profile's: one that is
 * switched off is so in Codex's own settings, for every session and terminal
 * from then on, as `codex mcp` would do it.
 */
export class McpServers implements McpControls {
  /** Why each one did not start, which Codex says in a sentence when it happens. */
  private readonly failures = new Map<string, string>();

  /** `ready` resolves with the session's thread once there is one to ask about. */
  constructor(private readonly ready: () => Promise<{ rpc: RpcClient; threadId: string }>) {}

  heard({ name, error }: Extract<Notification, { method: 'mcpServer/startupStatus/updated' }>): void {
    if (error !== null) this.failures.set(name, error);
    else this.failures.delete(name);
  }

  async servers(_config: unknown, timeoutMs: number): Promise<McpServerRow[]> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new McpStatusTimeoutError(`the session did not answer within ${timeoutMs / 1000} s`)), timeoutMs);
    });
    const rows = this.ready().then(({ rpc, threadId }) =>
      everyPage(rpc, 'mcpServerStatus/list', rowOf, { threadId, detail: 'toolsAndAuthOnly' }));
    try {
      return (await Promise.race([rows, late])).map((row) =>
        (row.status === 'failed' && this.failures.has(row.name) ? { ...row, error: this.failures.get(row.name) } : row));
    } finally {
      clearTimeout(timer);
      rows.catch(() => {});
    }
  }

  /** Codex connects anew with all of them or none. */
  async reconnect(name: string): Promise<void> {
    if (!(await this.servers(undefined, RECONNECT_LOOK_MS)).some((row) => row.name === name)) throw new Error(`Codex has no MCP server ${name}`);
    await this.reload();
  }

  async toggle(name: string, enabled: boolean): Promise<void> {
    const { rpc } = await this.ready();
    await rpc.call('config/value/write', { keyPath: `mcp_servers.${quoted(name)}.enabled`, value: enabled, mergeStrategy: 'upsert' });
    await this.reload();
  }

  /** Codex waits for the browser itself, and connects the server once the login is done. */
  async login(name: string): Promise<{ authUrl: string }> {
    const { rpc, threadId } = await this.ready();
    const answer = record(await rpc.call('mcpServer/oauth/login', { name, threadId }));
    const authUrl = loginPage(answer?.authorizationUrl);
    if (authUrl === null) throw new Error('Codex answered with no page to log in at.');
    return { authUrl };
  }

  async reload(): Promise<void> {
    const { rpc } = await this.ready();
    await rpc.call('config/mcpServer/reload', undefined);
  }
}

const RECONNECT_LOOK_MS = 10_000;
