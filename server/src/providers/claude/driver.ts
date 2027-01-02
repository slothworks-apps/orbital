import { query } from '@anthropic-ai/claude-agent-sdk';
import { DEFAULT_PROVIDER, type Capabilities } from '@orbital/shared/providers';
import { CLAUDE_CONFIG_DIR, cliDefaultDir } from '../../claudeDirs/paths.js';
import type { McpjsonFingerprints } from '../../mcp/mcpjson.js';
import type { DriverHost, DriverSession, DriverStart, ProviderDriver } from '../types.js';
import { CLAUDE_MODES } from './modes.js';
import type { QueryFn } from './sdk.js';
import { ClaudeSession } from './session.js';

/** What the driver takes from the server. The Runner's deps of the same names say what each is. */
export interface ClaudeDriverDeps {
  /** The SDK's `query`, or a test's stand-in for it. */
  queryFn?: QueryFn;
  claudeExecutablePath?: string | null;
  envFor?: (claudeDirId: number) => Record<string, string> | undefined;
  claudeDirPath?: (claudeDirId: number) => string | undefined;
  mcpjsonFingerprints?: McpjsonFingerprints;
  autoCompactSetting?: () => string | null | undefined;
  compactAtMost?: (sessionId: string) => number | null;
  hookNoticeAfterMs?: number;
}

/** Runs sessions on the Claude Code CLI, through the Claude Agent SDK. */
export class ClaudeDriver implements ProviderDriver {
  readonly id = DEFAULT_PROVIDER;
  readonly name = 'Claude';
  readonly capabilities: Capabilities = {
    setModel: true, setMode: true, commands: true, contextReport: true, stopTask: true, mcp: true,
    rewind: true, fork: true, forkElsewhere: true, compact: true, helperQueries: true, mcpConfig: true, endsTerminal: true, progressList: true, crew: true, crewMember: true,
  };
  readonly modes = CLAUDE_MODES;

  constructor(private deps: ClaudeDriverDeps) {}

  start(start: DriverStart, host: DriverHost): DriverSession {
    const { claudeDirId } = start;
    const { queryFn, envFor, claudeDirPath, mcpjsonFingerprints, autoCompactSetting, compactAtMost, claudeExecutablePath, hookNoticeAfterMs } = this.deps;
    return new ClaudeSession(start, host, {
      queryFn: queryFn ?? (query as unknown as QueryFn),
      claudeDir: (claudeDirId !== undefined ? claudeDirPath?.(claudeDirId) : undefined)
        ?? process.env[CLAUDE_CONFIG_DIR] ?? cliDefaultDir(),
      dirEnv: claudeDirId !== undefined ? envFor?.(claudeDirId) : undefined,
      mcpjsonFingerprints,
      autoCompactSetting,
      compactAtMost: compactAtMost?.(start.sessionId) ?? null,
      executablePath: claudeExecutablePath,
      hookNoticeAfterMs,
    });
  }
}
