import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk';
import { undecidedServers, type McpjsonFingerprints } from '../../mcp/mcpjson.js';
import { orbitalTools } from '../../runner/orbitalTools.js';
import { sessionEnv, shellIntentHooks } from '../../runner/shellIntentHook.js';
import { ORBITAL_MCP_SERVER } from '../../runner/spawnTool.js';
import { shimPathHook } from '../../standing/shims.js';
import type { DriverStart } from '../types.js';
import { autoCompactWindowFor } from './autoCompact.js';
import { claudeSessionTools } from './sessionTools.js';
import { orbitalMcpServer } from './toolServer.js';

/**
 * Always the `claude_code` preset — replacing it would drop the CLI's own
 * instructions and its CLAUDE.md loading — with the appendix as `append`
 * when there is one. Bare (no `append` key at all) otherwise, so a
 * database that has never seen the Instructions rows sends exactly what it
 * sent before them.
 */
function systemPromptOption(append: string | null) {
  return append
    ? { type: 'preset', preset: 'claude_code', append }
    : { type: 'preset', preset: 'claude_code' };
}

/** What the options are built from beside the start itself. */
export interface OptionsContext {
  /** The Claude directory the session runs under. */
  claudeDir: string;
  /** Its environment, or undefined for the server's own. */
  dirEnv: Record<string, string> | undefined;
  mcpjsonFingerprints?: McpjsonFingerprints;
  executablePath?: string | null;
  /** The `auto_compact_window` setting, read as each session starts. Absent, the window is the CLI's to decide. */
  autoCompactSetting?: () => string | null | undefined;
  canUseTool: CanUseTool;
}

/** The SDK options one session's query starts with. */
export function queryOptions(start: DriverStart, ctx: OptionsContext): Record<string, unknown> {
  // The directory reaches the CLI only through its environment: it reads
  // `CLAUDE_CONFIG_DIR` at start-up and nowhere else. Orbital's own
  // variables go over whichever environment the session runs under.
  const session = sessionEnv(ctx.dirEnv ?? process.env);
  const options: Record<string, unknown> = {
    cwd: start.cwd,
    permissionMode: start.permissionMode,
    // Without it the CLI refuses a later switch INTO `bypassPermissions`
    // unless the session was launched in it. It grants nothing by itself:
    // the mode stays whatever the user picked until they pick another.
    allowDangerouslySkipPermissions: true,
    systemPrompt: systemPromptOption(start.appendix),
    settingSources: ['user', 'project', 'local'],
    // The subagent panel's whole feed: without this only tool_use/tool_result
    // blocks cross from a subagent to the stream, and prose/thinking never
    // arrive at all. An older CLI that does not know the option ignores it
    // silently — the panel degrades to tool rows with no prose, which is
    // accepted, not an error (spec
    // `2026-09-22-subagent-transcript-panel-design.md` § 1).
    forwardSubagentText: true,
    // The streamed answer: `stream_event` frames as each block is written,
    // ahead of the complete message that still follows
    // (spec: 2026-09-24-streaming-output-design § 3).
    includePartialMessages: true,
    // Orbital stops background tasks one at a time (the task list's ■, the
    // subagent list's ■), so the composer's Stop may abort only the turn.
    // Undeclared, the CLI fails closed and an interrupt kills running
    // background agents and workflows with it (adr
    // the-composers-stop-spares-background-work).
    perTaskStopAffordance: true,
    // `hook_started`/`hook_response` for every hook event: the live row
    // names whichever holds the session, and the main loop's `Stop` hooks
    // can be cancelled (`SessionHooks`). An older CLI ignores it, and a
    // message then waits behind the hook as it always did.
    includeHookEvents: true,
    // A whole environment, not an addition: `env` replaces the child's.
    env: start.tools.extra?.shimDir ? { ...session.env, PATH: `${start.tools.extra.shimDir}:${session.env.PATH ?? ''}` } : session.env,
    // Without this the SDK treats every "ask" decision as terminal and
    // auto-denies it, which is what used to push `AskUserQuestion` into
    // plain prose (spec 2026-09-20-interactive-decisions-design).
    canUseTool: ctx.canUseTool,
  };
  // `sessionId` and `resume` are mutually exclusive in the SDK; resuming
  // already fixes the id, so it is only pinned for a fresh session.
  if (start.resume) options.resume = start.resume;
  if (start.fork) options.forkSession = true;
  if (!start.resume || start.fork) options.sessionId = start.sessionId;
  if (start.model) options.model = start.model;
  if (start.rewind) {
    options.resumeSessionAt = start.rewind.at;
    if (start.rewind.dropsTurn) options.resumeDropsTurn = start.rewind.dropsTurn;
  }
  // Absent, the SDK spawns its own bundled binary — which is what dev
  // wants and what the packaged app cannot have (spec § 2).
  if (ctx.executablePath) options.pathToClaudeCodeExecutable = ctx.executablePath;
  // Beside the servers the CLI loads from settings, not instead of them:
  // `strictMcpConfig` stays off. The one `orbital` server holds every tool
  // Orbital gives a session. Listing and reading need no permission card.
  const { spawn, keeper, control, extra } = start.tools;
  const given = claudeSessionTools(orbitalTools(start.sessionId, start.tools));
  if (spawn || keeper || control || extra) options.mcpServers = { [ORBITAL_MCP_SERVER]: orbitalMcpServer(given) };
  if (given.allowedTools.length > 0) options.allowedTools = given.allowedTools;
  if (given.disallowedTools?.length) options.disallowedTools = given.disallowedTools;
  // A background shell without its `[wait]`/`[keep]` marker is refused
  // before `canUseTool` is asked; everything else passes the hook with no
  // decision of its own (spec 2026-10-08-kept-shells-design § 2). A
  // feature's own hooks run beside it.
  // The same hook holds `timeout`s: a `[keep]` shell's lifted, a `[wait]`
  // shell's bounded, a foreground call's held to the CLI's default cap
  // while Orbital owns `BASH_MAX_TIMEOUT_MS` (spec
  // 2026-12-03-kept-shells-run-until-stopped).
  const hooks = shellIntentHooks({ ownsTimeoutCap: session.ownsTimeoutCap });
  // A round's Bash calls run with its shims first (standing/shims.ts).
  const shimDir = start.tools.extra?.shimDir;
  if (shimDir && hooks.PreToolUse) hooks.PreToolUse = hooks.PreToolUse.map((m) => ({ ...m, hooks: m.hooks.map((h) => shimPathHook(shimDir, h)) }));
  if (given.preToolUse) hooks.PreToolUse = [...(hooks.PreToolUse ?? []), ...given.preToolUse];
  options.hooks = hooks;
  // The SDK starts every `.mcp.json` server nobody turned down, where the
  // CLI would ask first. Every start path comes through here, so the ones
  // not yet decided are kept out of all of them — flag tier, in memory,
  // nothing written (spec 2026-10-08-mcpjson-approval-design § Behaviour 1).
  const undecided = undecidedServers(start.cwd, ctx.claudeDir, { fingerprints: ctx.mcpjsonFingerprints }).map((s) => s.name);
  // The window is Orbital's to hold still: the CLI's own default has moved
  // under running installs (spec 2026-12-30-auto-compact-window-design).
  const compactWindow = ctx.autoCompactSetting ? autoCompactWindowFor(ctx.autoCompactSetting(), ctx.claudeDir, start.cwd) : null;
  const settings = {
    ...(undecided.length > 0 ? { disabledMcpjsonServers: undecided } : {}),
    ...(compactWindow !== null ? { autoCompactWindow: compactWindow } : {}),
  };
  if (Object.keys(settings).length > 0) {
    options.settings = settings;
    // On the command line, as until now: the user's own CLI may be older than
    // the one that reads them over stdin, and nothing in them is secret.
    options.settingsDelivery = 'argv';
  }
  return options;
}
