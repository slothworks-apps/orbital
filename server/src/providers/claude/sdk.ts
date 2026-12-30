import type { PermissionMode } from '../../types.js';

/** The live query's MCP control methods — optional for the same reasons as the rest of `QueryFn`. */
export type McpControl = {
  mcpServerStatus?: () => Promise<unknown[]>;
  reconnectMcpServer?: (serverName: string) => Promise<void>;
  toggleMcpServer?: (serverName: string, enabled: boolean) => Promise<void>;
  reloadPlugins?: () => Promise<unknown>;
  /** In the SDK's bundle, not in `sdk.d.ts` — hence `unknown` (idea mcp-login-from-orbital). */
  mcpAuthenticate?: (serverName: string, redirectUri?: string) => Promise<unknown>;
};

/**
 * The subset of the SDK's `Query` object Orbital uses. `supportedModels`,
 * `supportedCommands`, `setModel`, `setPermissionMode`, `getContextUsage` and
 * the MCP controls are optional because a fake in a test may implement only
 * what that test exercises — and because a CLI too old to answer a control
 * request must degrade to "unknown", never to a crash.
 */
export type QueryFn = (args: {
  prompt: AsyncIterable<unknown>;
  options: Record<string, unknown>;
}) => AsyncGenerator<any> & McpControl & {
  interrupt?: () => Promise<void>;
  setModel?: (model?: string) => Promise<void>;
  setPermissionMode?: (mode: PermissionMode) => Promise<void>;
  supportedModels?: () => Promise<unknown[]>;
  supportedCommands?: () => Promise<unknown[]>;
  getContextUsage?: (opts?: { detail?: 'summary' | 'full' }) => Promise<unknown>;
  /** The `get_usage` control request — the limits probe's one question (spec 2026-10-03-usage-limits-design § 2). */
  usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?: (opts?: { skipBehaviors?: boolean }) => Promise<unknown>;
};

/** The live query as the driver holds it: `QueryFn`'s, with the two controls only a running session needs. */
export type SdkQuery = ReturnType<QueryFn> & {
  stopTask?: (taskId: string) => Promise<void>;
  close?: () => void;
};
