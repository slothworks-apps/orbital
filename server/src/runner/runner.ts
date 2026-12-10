import { randomUUID } from 'node:crypto';
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { CanUseTool, HookCallbackMatcher, PermissionResult, SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk';
import type { Hub } from '../api/hub.js';
import type { PermissionMode, SessionStatus, ChatMessage, ContextReport, McpServerRow } from '../types.js';
import type { TurnEndInfo } from '../login/service.js';
import type { McpConfigSnapshot } from '../mcp/claudeJson.js';
import { shapeMcpServers } from '../mcp/rows.js';
import { undecidedServers, type McpjsonFingerprints } from '../mcp/mcpjson.js';
import { CLAUDE_CONFIG_DIR, cliDefaultDir } from '../claudeDirs/paths.js';
import { mcpLoginUrl } from '../mcp/login.js';
import type { TranscriptEntry } from '../transcript/parser.js';
import {
  SUBAGENT_TOOLS,
  TASK_EVENT_SUBTYPES,
  type TaskEvent,
  type SubagentTranscripts,
} from '../transcript/subagents.js';
import type { PermissionWait } from '../stats/compute.js';
import { TASK_LAUNCHING_TOOLS, withoutIntentMarker, type LaunchingCall } from '../transcript/backgroundTasks.js';
import { imageRefOf, isInterruptMarker, questionAnswersOf, splitUserText, toolResultParts } from '../transcript/parser.js';
import {
  AUTHENTICATION_FAILED, STOP_HOOK_EVENT, contextReportFromControl, designLoginLine, isDesignSyncTool, loginLostNotice,
  noticeFromSdkMessage, hookRunningNotice, stopHookCancelledNotice, textOfContent,
} from '../transcript/notices.js';
import { TOOL_HOOK_EVENTS, configuredHookCommands, hookMatchQuery, hookSettingsSources } from './hookCommand.js';
import type { LiveHookNotice } from '@orbital/shared/hookNotice';
import { CONTEXT_REPORT_TIMEOUT_MS } from '@orbital/shared/contextReport';
import { readRateLimitInfo, type RejectedLimit } from '../limits/logic.js';
import {
  compactSummaryText,
  failureMessage,
  markFromSdkBoundary,
  type CompactionFailureRecord,
} from '../transcript/compaction.js';
import type { ImageStore, ImageWriter } from '../images/store.js';
import type { IdeApprovals, IdeReviewVerdict } from '../ide/approvals.js';
import { ORBITAL_MCP_SERVER, orbitalMcpServer, type Spawner } from './spawnTool.js';
import { LIST_SESSIONS_TOOL, type SessionKeeper } from './sessionsTools.js';
import { CONTROL_READ_TOOLS, type ControlCall } from './controlTools.js';
import { sessionEnv, shellIntentHooks } from './shellIntentHook.js';
import { VIEW_TOOL, echoViewResult, type ViewResult } from '@orbital/shared/views';
import { FolderMissingError } from '../relocation/relocation.js';
import { isExistingDirectory } from '../paths.js';

/**
 * How long a turn's end waits for the CLI to say how full the window is
 * before falling back to the turn's last API call. Short on purpose: the
 * request is answered by an idle CLI in milliseconds, and the thing it is
 * holding up — every subsequent message of the session — matters more than
 * the small accuracy it buys.
 */
const CONTEXT_USAGE_TIMEOUT_MS = 2_000;

/**
 * The report a live query was asked for from the context read-out, or why
 * there is none (spec 2026-11-19-context-report-dialog-design § Opening it
 * from the context read-out): `not_running` — no live query to ask (ended,
 * asleep, still starting); `unsupported` — a query without the control
 * request; `timeout` — no answer in time; `failed` — the CLI refused, or
 * answered with nothing `contextReportFromControl` could read. A `failed`
 * carries what went wrong, for the error log: the CLI's own words as
 * `message`, and the refusal's stack or the unreadable answer as `detail`.
 * The route's wire answer is `ContextReportAnswer` in `shared/`.
 */
export type TakenContextReport =
  | { report: ContextReport }
  | { error: 'not_running' | 'unsupported' | 'timeout' }
  | { error: 'failed'; message: string; detail: string | null };

/** At most this much of an unreadable answer goes into the error log. */
const UNREADABLE_ANSWER_CHARS = 4_000;

/**
 * Asks one live query for the full context breakdown, bounded by `timeoutMs`.
 * The control request rides the stdio channel `pump()` drains, so nothing is
 * published and nothing reaches the transcript: this is a question, not a
 * `/context` turn. A late answer past the deadline is dropped.
 */
export async function askContextReport(
  generator: { getContextUsage?: (opts?: { detail?: 'summary' | 'full' }) => Promise<unknown> },
  timeoutMs: number,
): Promise<TakenContextReport> {
  const ask = generator.getContextUsage;
  if (!ask) return { error: 'unsupported' };
  const TIMED_OUT = Symbol('timeout');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const answer = await Promise.race([
      ask.call(generator, { detail: 'full' }),
      new Promise<typeof TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(TIMED_OUT), timeoutMs);
        timer.unref?.();
      }),
    ]);
    if (answer === TIMED_OUT) return { error: 'timeout' };
    const report = contextReportFromControl(answer);
    if (report) return { report };
    // The control answer's shape is the CLI's and undocumented: one this
    // reader no longer understands is a format break, kept for reading.
    let shown: string;
    try {
      shown = JSON.stringify(answer) ?? String(answer);
    } catch {
      shown = String(answer);
    }
    return {
      error: 'failed',
      message: 'The CLI answered the context report request with nothing readable',
      detail: shown.slice(0, UNREADABLE_ANSWER_CHARS),
    };
  } catch (err) {
    return {
      error: 'failed',
      message: `The CLI refused the context report request: ${err instanceof Error ? err.message : String(err)}`,
      detail: err instanceof Error ? (err.stack ?? null) : null,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * How long a rewind waits for the session's `claude` process to exit once
 * it has been told to stop, before it gives up and says so. A rewind must
 * not start a second process on the same transcript while the first may
 * still be writing to it (spec 2026-09-29-rewind-design § Runner).
 */
export const REWIND_STOP_TIMEOUT_MS = 10_000;

/** The session a start composes its appendix for: its id, the directory it starts in, and what it was started with. */
export interface AppendixSession extends StartFacts {
  sessionId: string;
  cwd: string;
}

/**
 * What a session was started with that decides its tools and its appendix,
 * passed on every start, resumes included: a resume is not told again, so
 * the caller reads it from the session's row.
 */
export interface StartFacts {
  /** Started with a progress list (spec 2026-11-09-progress-list-design). */
  progressList: boolean;
}

/**
 * How the CLI words a truncating resume it will not do: the
 * `--resume-drops-turn` guard refusing the range, and a fork point it cannot
 * load (one before the newest compaction). Both arrive as the `errors[0]` of
 * an `error_during_execution` result before `system/init`, and the query's
 * iterator then throws the same text (spec § Verification).
 */
export const REWIND_REFUSAL_PREFIXES = [
  'Resume rejected by --resume-drops-turn:',
  'No message found with message.uuid of:',
] as const;

/** The refusal text when `text` is one of the CLI's rewind refusals, else null. */
export function rewindRefusal(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  const at = Math.min(
    ...REWIND_REFUSAL_PREFIXES.map((p) => text.indexOf(p)).filter((i) => i >= 0),
  );
  return Number.isFinite(at) ? text.slice(at).trim() : null;
}

/**
 * What a truncating resume tells whoever holds the pending rewind: the CLI
 * took it (`system/init` arrived — a refusal always comes before it), or it
 * refused, with the CLI's own words.
 */
/** See `RunnerDeps.sessionTools`. */
export interface SessionTools {
  /** Tools for the session's `orbital` MCP server. */
  tools: SdkMcpToolDefinition<any>[];
  /** Server instructions shown to the model. */
  instructions?: string;
  /** The tools among them that need no permission card. */
  allowedTools: string[];
  /** Tools taken away from the session — the CLI's own included — while the feature is on. */
  disallowedTools?: string[];
  /** `PreToolUse` hooks the feature adds beside Orbital's own. */
  preToolUse?: HookCallbackMatcher[];
}

export interface RewindHooks {
  started(): void;
  refused(message: string): void;
}

/**
 * How long a session may sit waiting on the user before its `claude` process
 * is stopped. Stopping is not ending: the session reads `idle` and the next
 * message resumes it through the revive path (spec
 * 2026-09-24-sessions-end-only-by-hand-design § 2). A constant rather than a
 * setting, because the user cannot see the difference between a sleeping
 * session and an idle one.
 */
const SLEEP_AFTER_IDLE_MINUTES = 30;

/**
 * How long a hook runs before the transcript says so (canvas `Feature - Stop
 * hook` TIMING). A hook that ends sooner — most do, in milliseconds — would
 * only flash a row under every answer and every tool call (why-orbital →
 * Nothing blinks). For the main loop's `Stop` hooks it is also when an
 * interrupt starts to cancel the hooks rather than stop the turn: before it,
 * a hook that has already finished may not have said so yet, and the
 * interrupt would land on whatever runs next (spec
 * 2026-10-31-message-beats-stop-hook-design).
 */
export const HOOK_NOTICE_AFTER_MS = 2_000;

/**
 * How long a turn whose Stop hooks the user cancelled, with no message
 * waiting, waits for its `result` once the interrupt went through. The CLI
 * sends one at once (verified against CLI 2.1.280); an interrupt may never
 * produce one, and the turn then ends here, as an ordinary interrupt's does.
 */
const STOP_HOOK_CANCEL_RESULT_MS = 5_000;

/**
 * How many messages a session holds as sent but not yet in its transcript
 * (`sentTurns`). The CLI writes one as it takes it up; a backlog this deep
 * is not a queue anyone typed, and the oldest goes first.
 */
const SENT_TURNS_KEPT = 50;

/** The id prefix of a row `sentTurns` returns: a turn the CLI holds and the file does not have yet. */
export const QUEUED_TURN_PREFIX = 'queued:';

/**
 * The id prefix of a sent turn as the session's topic carries it to every
 * client: the composer's route publishes every send under it, and `send()`
 * every send the CLI holds behind a turn in flight, whatever path it came
 * by. A client drops the second copy by its id.
 */
export const SENT_TURN_PREFIX = 'sent:';

/** The SDK's hook lifecycle messages, sent because the runner asks for them (`includeHookEvents`). */
const HOOK_EVENT_SUBTYPES: ReadonlySet<string> = new Set(['hook_started', 'hook_progress', 'hook_response']);

/**
 * How many `Bash`/`Monitor` calls a session remembers for the background
 * task tracker. The tracker reads a call when the `task_started` it causes
 * arrives, right behind it on the stream, so only the newest few ever
 * matter; the cap keeps a long session's foreground commands from piling up.
 */
const MAX_LAUNCHING_CALLS = 200;

/**
 * The CLI's answer to a background `Bash`: `Command running in background
 * with ID: <id>. Output is being written to: <path>.output. …`. The path is
 * taken from here and from `task_notification.output_file`, never built
 * (spec 2026-09-28-background-tasks-design § 4).
 */
const OUTPUT_PATH_IN_RESULT = /Output is being written to: (\/.*?\.output)(?=[.\s]|$)/;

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

/** The text of a `tool_result` block's content, string or text-block array alike. */
function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => (part && typeof part === 'object' && typeof part.text === 'string' ? part.text : ''))
    .join('\n');
}

/**
 * How long the `/mcp` dialog's list waits for the session to answer
 * `mcpServerStatus` before the route says it did not (504). A session that
 * stopped answering is not stood in for by its `init` snapshot (spec
 * 2026-10-01-mcp-servers-in-the-session-design § Runner).
 */
export const MCP_STATUS_TIMEOUT_MS = 10_000;

/** The session did not answer the MCP status request within `MCP_STATUS_TIMEOUT_MS`. */
export class McpStatusTimeoutError extends Error {}

/** The live query's MCP control methods — optional for the same reasons as the rest of `QueryFn`. */
type McpControl = {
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

/**
 * One row of the session's slash-command list, as the composer's popup needs
 * it — the SDK's `SlashCommand` with the empties dropped, so a command with no
 * argument hint carries no field rather than an empty string the UI would then
 * have to test for. `source` is not here: it is the *route* that attributes
 * one, by matching these names against the filesystem catalog.
 */
export interface SessionCommand {
  name: string;
  description: string;
  argumentHint?: string;
  aliases?: string[];
}

/**
 * Keeps what the popup can use and drops what it cannot. Anything without a
 * name is not a command anyone could type, and the CLI's own `argumentHint`
 * is frequently `''` — an absent field says "none" more honestly.
 */
function shapeCommands(raw: unknown[]): SessionCommand[] {
  const out: SessionCommand[] = [];
  for (const entry of raw) {
    const c = entry as { name?: unknown; description?: unknown; argumentHint?: unknown; aliases?: unknown };
    if (typeof c?.name !== 'string' || !c.name) continue;
    const aliases = Array.isArray(c.aliases) ? c.aliases.filter((a): a is string => typeof a === 'string') : [];
    out.push({
      name: c.name,
      description: typeof c.description === 'string' ? c.description : '',
      ...(typeof c.argumentHint === 'string' && c.argumentHint ? { argumentHint: c.argumentHint } : {}),
      ...(aliases.length ? { aliases } : {}),
    });
  }
  return out;
}

/**
 * How many tokens of the context window ONE API call's `usage` accounts for,
 * or `null` when it carries no usage worth reading.
 *
 * All four fields, cache reads included — a cached-in token sits in the
 * window like any other — which for a single call is exactly the prompt it
 * carried plus what it wrote back, and so the size of the conversation at
 * the moment it ran.
 *
 * ONE call. This must never be handed the `usage` off a `result` message:
 * that field is the turn's total across every request the turn made, so a
 * turn with N tool round-trips counts the whole conversation N times over.
 * That is how a 222k session came to read 1513.6k — see
 * `docs/fixes/context-arc-summed-the-whole-turn.md`.
 *
 * `null` rather than `0` when nothing numeric is there: a message that says
 * nothing about usage is an unmeasured call, not a session whose context is
 * empty, and only the first of those may be allowed to erase a real reading.
 */
export function contextUsedFromAssistantUsage(usage: unknown): number | null {
  if (!usage || typeof usage !== 'object') return null;
  const u = usage as Record<string, unknown>;
  const keys = [
    'input_tokens',
    'cache_read_input_tokens',
    'cache_creation_input_tokens',
    'output_tokens',
  ] as const;
  let total = 0;
  let sawOne = false;
  for (const key of keys) {
    const value = u[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    sawOne = true;
    total += value;
  }
  return sawOne ? total : null;
}

/**
 * What the CLI itself says is in the window right now, from its answer to the
 * `get_context_usage` control request, or `null` when it did not answer with
 * a usable total.
 *
 * The best available reading, and the only one that is a *measurement* rather
 * than an inference: `totalTokens` counts what is queued for the next
 * request — the system prompt, tool schemas, memory files and messages —
 * which is the question the arc asks. Everything else here reconstructs that
 * from what the last request happened to be billed.
 *
 * The field is `totalTokens` on the flat `SDKControlGetContextUsageResponse`
 * the method returns — NOT the snake_case `context_usage.total_tokens` that
 * a `/context` slash-command result carries beside its text. Two shapes for
 * the same measurement; this is the one on this call's answer.
 *
 * Read as the SDK reports it, unclamped: a session past its window reads as
 * past it, and only the bar clamps (adr: `context-usage-has-one-source`).
 */
export function contextUsedFromContextUsage(response: unknown): number | null {
  if (!response || typeof response !== 'object') return null;
  const total = (response as { totalTokens?: unknown }).totalTokens;
  return typeof total === 'number' && Number.isFinite(total) ? total : null;
}

/**
 * The tokens a compaction left behind, as the SDK's
 * `SDKCompactBoundaryMessage` reports them, or `null` when it does not say.
 * `post_tokens` is optional in the SDK type, and a compaction whose size is
 * unknown must clear the stored reading rather than leave the pre-compaction
 * one standing — the arc would otherwise stay full after a `/compact`.
 */
export function contextUsedFromCompactBoundary(msg: unknown): number | null {
  const meta = (msg as { compact_metadata?: unknown } | null)?.compact_metadata;
  if (!meta || typeof meta !== 'object') return null;
  const post = (meta as { post_tokens?: unknown }).post_tokens;
  return typeof post === 'number' && Number.isFinite(post) ? post : null;
}

/**
 * What the session was started with, kept so a failure can say what it was
 * trying to run. The sessions row carries the same three, but not always in
 * time: `POST /api/sessions` inserts it only *after* `start()` returns, and a
 * spawn that fails is precisely the case where the two race. The Runner knows
 * them before the CLI is asked for anything, so it is the one place they are
 * always available.
 */
export interface SessionAttempt {
  cwd: string;
  permissionMode: PermissionMode;
  model: string | null;
}

/**
 * A compaction running right now, as the session snapshot carries it (spec
 * 2026-09-28-context-compaction-design § Live state).
 */
export interface CompactingState {
  startedAt: number;
  trigger: 'manual' | 'auto';
}

/**
 * The newest compaction this process saw succeed, for the map's short-lived
 * `compacted · 186k → 22k` caption. In memory only: after a restart there is
 * nothing to animate.
 */
export interface LastCompacted {
  at: number;
  preTokens: number | null;
  postTokens: number | null;
}

/** What a compaction's edges tell whoever stores and republishes the session. */
export type CompactionEvent =
  | { type: 'started' }
  | { type: 'succeeded' }
  | { type: 'failed'; failure: CompactionFailureRecord };

/** The outcomes the dev simulation can play. */
export type SimulatedCompactionOutcome = 'success' | 'success_no_post_tokens' | 'failed' | 'failed_no_error';

/** The simulation's stand-ins for what a real compaction would report. */
const SIMULATED_PRE_TOKENS = 150_000;
const SIMULATED_COMPACT_ERROR = 'Simulated: API Error 529 · Overloaded';
const SIMULATED_SUMMARY =
  'Simulated compaction summary.\n\nGoal: exercise the compaction UI.\nNext: carry on from here.';

/**
 * Whether a compaction was the user's `/compact`: the turn it runs in was
 * started by that command, with or without arguments. Everything else —
 * including a compaction in a turn the CLI started by itself — is `auto`.
 */
export function compactTriggerOf(turnPrompt: string | null): 'manual' | 'auto' {
  return turnPrompt !== null && /^\/compact(\s|$)/.test(turnPrompt.trim()) ? 'manual' : 'auto';
}

/**
 * The synthetic user frame carrying a compaction's summary. The SDK stream
 * marks it `isSynthetic` (the transcript's `isCompactSummary` does not
 * cross), and its body is a plain string — which the harness's other
 * synthetic frames, block arrays, are not.
 */
function isCompactSummaryFrame(msg: any): boolean {
  if (msg?.type !== 'user' || msg.parent_tool_use_id != null) return false;
  if (msg.isCompactSummary === true) return true;
  return msg.isSynthetic === true && typeof msg.message?.content === 'string';
}

/** The tool whose call becomes a question card rather than a permission prompt. */
const QUESTION_TOOL = 'AskUserQuestion';

/** What a subagent that asked the human a question is told instead of an answer. */
const SUBAGENT_QUESTION_REFUSAL =
  'Orbital cannot relay a question asked from inside a subagent; ask the parent session instead.';

/**
 * The tool that asks to leave plan mode. It is a permission request as far as
 * the SDK is concerned, but approving it does something no other approval
 * does — it changes the session's permission mode — so it gets its own kind.
 */
const PLAN_TOOL = 'ExitPlanMode';

/**
 * What kind of surface a parked decision needs. The `kind` on the envelope the
 * spec left as an extension point (spec
 * 2026-09-23-permission-and-plan-decisions-design); `view` is a generated
 * view that waits on the user (spec 2026-11-18-generated-views-design), parked
 * by its tool, never by `decisionKindFor`.
 */
export type DecisionKind = 'question' | 'permission' | 'plan' | 'view';

/**
 * Which surface a tool's ask belongs on. Total by design: any tool that is not
 * one of the two named ones is an ordinary permission prompt, which is the
 * whole point — the CLI can ask about a tool this build has never heard of and
 * still get a surface instead of a synthetic denial.
 */
export function decisionKindFor(toolName: string): DecisionKind {
  if (toolName === QUESTION_TOOL) return 'question';
  if (toolName === PLAN_TOOL) return 'plan';
  return 'permission';
}

/**
 * A blocked tool call waiting on the browser, as it travels on the hub
 * (`decision_pending`) and in the session snapshot (`ApiSession`).
 *
 * The prompt copy (`title`, `displayName`, `description`) is the CLI bridge's
 * own, taken off the `canUseTool` options rather than reconstructed here: the
 * bridge writes the sentence the terminal shows, and two hosts writing their
 * own wording for the same ask is how they come to disagree about what a tool
 * is about to do. Every one of them is optional — an older CLI sends none.
 */
export interface PendingDecision {
  /** The SDK's `toolUseID` — what an answer has to name to be accepted. */
  id: string;
  kind: DecisionKind;
  /**
   * The tool's own input, verbatim: `AskUserQuestionInput` for `question`,
   * `{plan}` for `plan`, and whatever the tool takes for `permission`.
   */
  input: Record<string, unknown>;
  createdAt: number;
  /** The tool being asked about. Absent on `question`, where it is implied. */
  toolName?: string;
  /** The bridge's full prompt sentence ("Claude wants to read foo.txt"). */
  title?: string;
  /** The bridge's short noun phrase for the action ("Read file"). */
  displayName?: string;
  /** The bridge's subtitle, when it wrote one. */
  description?: string;
  /**
   * The ask must open on its decline option and offer no one-key approve
   * (the SDK's `defaultToNo`). Carried so the card cannot be approved by a
   * stray keystroke on the asks the CLI flagged as dangerous.
   */
  defaultToNo?: boolean;
}

/**
 * The verdict a `permission` or `plan` decision is settled with — the other
 * half of `DecisionAnswer`, the question's `answers` map being the first.
 *
 * `message` is what the model reads back when `approved` is false: the
 * composer's "no, do this instead" text, or nothing at all for a bare refusal.
 */
export interface DecisionVerdict {
  approved: boolean;
  message?: string;
}

/**
 * What `answerDecision` takes. Which arm applies is decided by the PARKED
 * decision's `kind`, never by sniffing the payload: a question's answers map
 * is `Record<string, string>` and could hold any key at all, so the shape
 * alone can never be the discriminator.
 */
export type DecisionAnswer = Record<string, string> | DecisionVerdict | ViewValue;

/**
 * What a waiting view sent (`orbital.send` in the page): the `view` arm of
 * `DecisionAnswer`. A `view` decision also takes `{approved: false}`, the
 * view closed without an answer.
 */
export interface ViewValue {
  value: unknown;
}

/** True for the verdict arm of `DecisionAnswer`. */
export function isDecisionVerdict(answer: DecisionAnswer): answer is DecisionVerdict {
  return typeof (answer as DecisionVerdict).approved === 'boolean';
}

/** True for the `view` arm of `DecisionAnswer`. */
export function isViewValue(answer: DecisionAnswer): answer is ViewValue {
  return !isDecisionVerdict(answer) && Object.prototype.hasOwnProperty.call(answer, 'value') && Object.keys(answer).length === 1;
}

/** The key a view's sent value rides under in a settled `view` decision's `updatedInput`. */
const VIEW_VALUE_KEY = 'viewValue';
/** The key the composer's text rides under when it answers a waiting view instead. */
const VIEW_TYPED_KEY = 'typed';

/**
 * What a settled `view` decision comes to (spec
 * 2026-11-18-generated-views-design § The bridge): the value the page sent,
 * the words typed in the composer instead, or — any refusal: interrupted,
 * ended, superseded, closed — cancelled, with why.
 */
export function viewResultOf(viewId: string, result: PermissionResult): ViewResult {
  if (result.behavior === 'allow') {
    const input = result.updatedInput ?? {};
    if (Object.prototype.hasOwnProperty.call(input, VIEW_VALUE_KEY)) return { viewId, outcome: 'sent', value: input[VIEW_VALUE_KEY] };
    if (typeof input[VIEW_TYPED_KEY] === 'string') return { viewId, outcome: 'answered', text: input[VIEW_TYPED_KEY] };
  }
  return { viewId, outcome: 'cancelled', reason: result.behavior === 'deny' ? result.message : '' };
}

/** The view a parked `view` decision is about. */
function viewIdOfPending(pending: PendingDecision): string {
  const viewId = (pending.input as { viewId?: unknown }).viewId;
  return typeof viewId === 'string' ? viewId : pending.id;
}

/**
 * What a denied tool tells the model when the user gave no reason of their
 * own. Plain and non-committal: the model has to be able to pick another
 * route without reading a refusal as an instruction.
 */
const DENIED_MESSAGE = 'The user declined this action.';

/**
 * The mode a session continues in once its plan is approved.
 *
 * `acceptEdits` rather than a choice between it and "keep asking": Orbital's
 * `PermissionMode` has no ask-about-everything member (see `types.ts`), and
 * adding one changes the launch picker, its artboard and the lists pinned to
 * it. `acceptEdits` still routes every shell command through the permission
 * card this same change adds, so an approved plan is not a blank cheque
 * (adr: an-approved-plan-continues-in-acceptedits).
 */
export const APPROVED_PLAN_MODE: PermissionMode = 'acceptEdits';

/**
 * The question texts of a decision's input, which are the keys its `answers`
 * map is keyed by. Total: anything that is not a question with text is not
 * something an answer could be missing for.
 */
export function decisionQuestions(input: Record<string, unknown>): string[] {
  const raw = (input as { questions?: unknown }).questions;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((q) => (q as { question?: unknown })?.question)
    .filter((q): q is string => typeof q === 'string' && q.length > 0);
}

/**
 * A message on a session's input stream, or `null` — the sentinel that closes
 * it. `unknown` already admits `null`, so the alias is where that is said;
 * spelling it `unknown | null` at each use says nothing the type does not
 * already allow.
 */
type InputMessage = unknown;

/**
 * How long the runner holds a row's streamed text before publishing it as
 * one `delta`. Bounds the wire and the transcript's re-renders to a few per
 * second per row whatever the token rate; the block's end and any complete
 * message flush it at once (spec: 2026-09-24-streaming-output-design § 2).
 */
export const STREAM_FLUSH_MS = 50;

/** One text or thinking block being streamed: the row the client is filling. */
interface StreamRow {
  id: string;
  role: 'assistant' | 'thinking';
  /** Everything received for the block so far. */
  text: string;
}

/**
 * The assistant message one loop is streaming right now — what its
 * `SDKPartialAssistantMessage` frames are folded into. The main loop has one
 * and every running subagent has its own, because agents run side by side and
 * their block indexes collide. Opened at `message_start`, rows are claimed by
 * the complete blocks that follow the stream (`idFor` in `pump()`), and
 * whatever is left is dropped at the next `message_start` of the same loop
 * (spec: 2026-09-24-streaming-output-design § 3).
 */
interface StreamState {
  /** The API message id, `event.message.id` at `message_start`. */
  messageId: string;
  model?: string;
  /** Rows by content block index; a row leaves when a complete block claims it. */
  rows: Map<number, StreamRow>;
  /** Text received since the row's last publish, and where it starts. */
  pending: Map<number, { offset: number; text: string }>;
  flushTimer: ReturnType<typeof setTimeout> | null;
  /** `message_stop` has been seen: no row will be added any more. */
  stopped: boolean;
}

/** A hook the CLI runs now, as its `hook_started` named it. */
interface RunningHook {
  event: string;
  /** What it was matched against: the tool, for the events that run per tool call (`hookMatchQuery`). */
  query: string | null;
  /** The event and what it matched, together: the hooks one row names. */
  kind: string;
  startedAt: number;
}

/** `RunningHook.kind`. */
function hookKind(event: string, query: string | null): string {
  return `${event}:${query ?? ''}`;
}

interface ManagedSession {
  status: SessionStatus;
  queue: Array<(msg: InputMessage) => void>;
  pending: Array<InputMessage>;
  /** The main loop's message being streamed, or `null` between streams. */
  stream: StreamState | null;
  /**
   * Each subagent's message being streamed, by the `parent_tool_use_id` its
   * frames carry. An entry leaves once its message is stopped and every row
   * has been claimed, so a finished agent does not hold one for the session's
   * lifetime.
   */
  agentStreams: Map<string, StreamState>;
  /**
   * The decision this session's CLI is blocked on, with the resolver of the
   * `canUseTool` promise that block *is*. One at a time: the model cannot ask
   * a second question while it waits on the first.
   */
  decision: {
    pending: PendingDecision;
    /** Settles the SDK's promise and drops the abort listener with it. */
    settle: (result: PermissionResult) => void;
    /**
     * Abandons the editor's review of this decision, when one was opened —
     * which also drops the diff tab. Fired by `settleDecision`, so a verdict
     * reaching the decision by ANY route leaves no tab behind and no second
     * answer on its way (spec § Talking back to the editor).
     */
    review: AbortController | null;
  } | null;
  /**
   * A generated view waiting on the user (`parkView`), in a slot of its own:
   * it may wait for hours, and a question, a plan or a subagent's permission
   * ask arriving meanwhile takes `decision` without cancelling it. The
   * snapshot and the hub show `decision` first, and the view again once that
   * settles.
   */
  viewWait: ManagedSession['decision'];
  /**
   * The live query handle — the object `queryFn` returned. It is both the
   * message stream `pump()` drains and the control channel `interrupt`,
   * `setModel` and `supportedCommands` travel on, which is why it is kept per
   * session rather than consumed and forgotten.
   */
  generator:
    | (AsyncGenerator<any> & McpControl & {
        interrupt?: () => Promise<void>;
        setModel?: (model?: string) => Promise<void>;
        setPermissionMode?: (mode: PermissionMode) => Promise<void>;
        supportedCommands?: () => Promise<unknown[]>;
        getContextUsage?: (opts?: { detail?: 'summary' | 'full' }) => Promise<unknown>;
        stopTask?: (taskId: string) => Promise<void>;
      })
    | null;
  /**
   * The session's `Bash` and `Monitor` calls by `tool_use` id, with the
   * output path their `tool_result` named once it arrived — what the
   * background task tracker reads to tell a monitor from a shell and to show
   * the command (spec 2026-09-28-background-tasks-design § 2). Oldest first,
   * capped at `MAX_LAUNCHING_CALLS`; dies with the session.
   */
  launchingCalls: Map<string, LaunchingCall>;
  /**
   * Each subagent's dispatching `Agent` call, by the agent id `canUseTool`
   * names it with (`agentID`) — `task_started` pairs the two, its `task_id`
   * being that agent id.
   */
  agentCalls: Map<string, string>;
  /**
   * An `Agent` call made inside a subagent, and the `Agent` call that subagent
   * came from — what walks a nested agent's prompt up to the main-chain call
   * its time is counted in.
   */
  agentParents: Map<string, string>;
  /**
   * The window reading from the most recent main-loop API call of the turn in
   * flight — the fallback the turn's end uses when the CLI cannot answer
   * `get_context_usage`.
   *
   * The LATEST reading, never a running total: a streaming response arrives
   * as several assistant messages sharing one `message.id`, each carrying a
   * later `usage` for the SAME request, and consecutive requests each re-read
   * the whole conversation from cache. Adding any of that up is the bug this
   * field exists to avoid. Cleared when a turn ends or a compaction lands, so
   * a turn that measures nothing reports nothing rather than re-reporting the
   * turn before it.
   */
  lastCall: number | null;
  /**
   * Whether the CLI's main loop has finished the turn it was last seen
   * running — the `result` edge, kept rather than acted on directly because
   * a finished turn is only *half* of "this session wants you". The other
   * half is whether anything it launched is still running; `settleStatus()`
   * is what puts the two together.
   */
  turnEnded: boolean;
  /**
   * The CLI's own word on its state, from `session_state_changed`: `null`
   * until the first one, and for good on a CLI that does not send them.
   * Its `running` lasts until the main loop AND the background agents it
   * waits on are done, so it holds a session `working` past the `result`
   * that sets `turnEnded` — the CLI's view, beside Orbital's own reading
   * of the task events rather than instead of it (`settleStatus()`).
   */
  cliState: 'idle' | 'running' | 'requires_action' | null;
  sleepTimer:ReturnType<typeof setTimeout> | null;
  attempt: SessionAttempt;
  /** The session's command list once asked for (or pushed), `null` until then.
   * It lives on the session, so it dies with it — see `release()`. */
  commands: SessionCommand[] | null;
  /**
   * The compaction running now, with the context reading it started from —
   * what a failure's mark reports as "unchanged". Cleared by its end, by the
   * turn ending, and with the session.
   */
  compacting: (CompactingState & { preTokens: number | null }) | null;
  /** The last successful compaction's measured duration, for its boundary. */
  measuredCompactionMs: number | null;
  /** A compaction mark waiting for the summary frame that follows it. */
  heldCompaction: ChatMessage | null;
  /** The last compaction that succeeded in this process — the map's caption. */
  lastCompacted: LastCompacted | null;
  /**
   * The text of the user message that started the turn in flight, or `null`
   * between turns — what tells a `/compact` apart from an automatic one.
   */
  turnPrompt: string | null;
  /** A truncating resume still waiting for `init` or a refusal; null otherwise. */
  rewind: RewindHooks | null;
  /** The CLI refused this session's rewind: the error its iterator throws next is not a failure. */
  rewindRefused: boolean;
  /**
   * The main loop's `tool_use` ids still waiting for a result. An interrupt
   * that leaves one behind leaves it on the client's screen, while the live
   * branch drops it once a later prompt is on the chain.
   */
  openToolUses: Set<string>;
  /**
   * Where that dangling call stands: `left` by an interrupt, `resetAtTurnEnd`
   * once the next prompt has gone out — its turn's end is when the file has
   * the prompt that takes the call off the branch, and the client is told to
   * read the transcript again.
   */
  danglingCall: 'none' | 'left' | 'resetAtTurnEnd';
  /**
   * The MCP servers `system/init` listed — the last known list, which
   * `mcpServers` answers from when the live query cannot be asked.
   */
  mcpSnapshot: unknown[] | null;
  /**
   * The `rejected` `rate_limit_event` seen during the turn in flight, or
   * null. Read and cleared when the turn ends (spec
   * 2026-10-03-usage-limits-design § Trigger).
   */
  limitRejected: RejectedLimit | null;
  /** The `error` of the main loop's latest assistant frame this turn, or null. */
  turnError: string | null;
  /** The main loop's DesignSync calls this turn, by tool_use id. */
  designCalls: Set<string>;
  /**
   * The main loop's `Stop` hooks running now, by `hook_id` — the CLI runs
   * them after the turn's last answer and before its `result`, and a message
   * sent meanwhile waits behind them (spec
   * 2026-10-31-message-beats-stop-hook-design). Emptied by each hook's
   * `hook_response`, the main loop's next answer, the turn's end and an
   * interrupt.
   */
  stopHooks: Set<string>;
  /**
   * Every hook running now, of any event, by `hook_id`: what the live row
   * names. The `Stop` ones are in `stopHooks` as well. Emptied by each hook's
   * `hook_response`, the turn's end and an interrupt.
   */
  hooks: Map<string, RunningHook>;
  /** Fires when the next running hook will have run for `HOOK_NOTICE_AFTER_MS`, at `due`. */
  hookTimer: { timer: ReturnType<typeof setTimeout>; due: number } | null;
  /**
   * How many hooks of each kind (`RunningHook.kind`) started since none of
   * that kind ran: what the settings must configure for the row to name
   * their commands.
   */
  hookRuns: Map<string, number>;
  /**
   * The id of the live notice on the clients' screens, or null: what it names
   * and its end must be published.
   */
  hookNotice: string | null;
  /** The notice last published under `hookNotice`, so an unchanged one is not sent again. */
  hookNoticeShown: string | null;
  /** The notice up names the main loop's `Stop` hooks: its Cancel may cancel them. */
  hookNoticeCancellable: boolean;
  /**
   * The uuids of the messages sent while hooks ran, oldest first: the notice
   * says they wait, and the clients draw those rows under it. Forgotten when
   * the last hook ends.
   */
  messagesBehindHooks: string[];
  /** Those of them sent while only the main loop's `Stop` hooks ran: the ones a Stop row says wait. */
  messagesBehindStop: string[];
  /** The Claude directory whose `settings.json` the CLI reads hooks from, beside the project's (`hookCommand`). */
  claudeDir: string | null;
  /**
   * A Stop hook of this turn was cancelled: the CLI's interrupt marker that
   * follows reads "Stop hook cancelled". Consumed by the next main-loop frame.
   */
  stopHookCancelled: boolean;
  /**
   * The text of the first message sent while only `Stop` hooks run: the CLI
   * keeps it queued until they end, as it does in a terminal, and the live
   * notice says so. Forgotten with the hooks (`endStopHooks`).
   */
  messageBehindStopHooks: string | null;
  /**
   * The text of a message waiting behind Stop hooks the user cancelled. The
   * CLI runs it as soon as the cancelled turn's `result` lands, so that
   * result opens its turn instead of handing the session to the user.
   */
  promptBehindStopHook: string | null;
  /** A cancel of the Stop hooks is on its way to the CLI: a second press in the meantime does nothing. */
  stopHookCancelling: boolean;
  /** Ends the turn of a cancelled Stop hook whose `result` does not come (`STOP_HOOK_CANCEL_RESULT_MS`). */
  stopHookCancelTimer: ReturnType<typeof setTimeout> | null;
  /** How many `result`s the main loop has sent: tells a cancel whether its turn's came while it waited. */
  results: number;
  /**
   * The messages `send()` handed to the CLI, by uuid, as the rows they will
   * be once the transcript has them. A message queued behind a turn in
   * flight — behind its Stop hooks, say — is written to the file only when
   * the CLI takes it up, so until then a client reading the file would not
   * see it (`sentTurns`). Forgotten once the file has it, once the `result`
   * of its own turn has come (`due`, a count of `results`) — by then the CLI
   * took it up, whatever it wrote — and with the session.
   */
  sentTurns: Map<string, { row: ChatMessage; due: number }>;
  /**
   * A DesignSync call of this turn failed naming `/design-login`. Read and
   * cleared when the turn ends (`onTurnEnd`; spec
   * 2026-10-21-log-in-from-orbital-design § 3 Continuing).
   */
  designLoginLost: boolean;
}

/**
 * Converts one SDK message into zero or more ChatMessages.
 * `nextSeq` must return a monotonically increasing number per call — callers
 * (Runner) bind it to a per-instance counter so ids can't collide when two
 * messages land in the same millisecond with the same block index.
 *
 * `idFor` lets the caller hand a `text` or `thinking` block an id it already
 * published under — the row its stream filled — so the complete block
 * replaces the streamed one in the client instead of landing beside it
 * (adr: streamed-text-rides-as-offset-deltas-on-the-rows-id). Answering
 * `undefined` mints a fresh id as before.
 */
export function sdkToChatMessages(
  sdkMsg: any,
  nextSeq: () => number,
  images?: ImageWriter,
  idFor?: (block: { type: 'text' | 'thinking'; text: string }) => string | undefined,
): ChatMessage[] {
  // `isSynthetic` is how the SDK stream carries the transcript's `isMeta`:
  // the CLI stamps it on a user frame that is `isMeta`,
  // `isVisibleInTranscriptOnly` or `isCompactSummary` — the harness speaking,
  // not the human. Dropped here for the same reason `entriesToMessages`
  // drops `isMeta` entries, so a Read of an image does not leave an
  // `[Image: original …]` bubble on either path. The compact summary is a
  // string body, which this function never rendered anyway.
  if (sdkMsg.type === 'user' && sdkMsg.isSynthetic === true) return [];
  const content = sdkMsg.message?.content;
  if (!Array.isArray(content)) return [];
  const model = typeof sdkMsg.message?.model === 'string' ? sdkMsg.message.model : undefined;
  // Stamped once per frame, not per block: every message this call emits
  // was published in the same instant. The SDK frame's own timestamp wins
  // when it has one; otherwise this is the only record of when it landed,
  // so a tool row's duration (a later task) has something to subtract.
  const timestamp = typeof sdkMsg.timestamp === 'string' ? sdkMsg.timestamp : new Date().toISOString();
  // The frame's own uuid is the transcript entry's (verified, spec
  // 2026-09-29-rewind-design § Ids), so a live row names the same entry its
  // reloaded twin does.
  const uuid = typeof sdkMsg.uuid === 'string' ? { uuid: sdkMsg.uuid as string } : {};
  const out: ChatMessage[] = [];
  content.forEach((block: any, i: number) => {
    const id = `${sdkMsg.session_id}:${nextSeq()}:${i}`;
    if (block.type === 'text' && block.text?.trim()) {
      if (sdkMsg.type === 'user') {
        // Same split as the indexed path (`entriesToMessages`) — a live
        // command expansion must fold identically to a reloaded one.
        const split = splitUserText(block.text);
        out.push({ id, role: 'user', text: split.text, ...(split.command ? { command: split.command } : {}), timestamp, ...uuid });
      } else {
        const streamed = idFor?.({ type: 'text', text: block.text });
        out.push({ id: streamed ?? id, role: 'assistant', text: block.text, model, timestamp, ...uuid });
      }
    } else if (block.type === 'thinking') {
      // The SDK carries the reasoning text in `thinking`, not `text` — the
      // field text blocks use. A thinking block with only a signature and
      // no text (real transcripts have these) is not a message, same as
      // the text branch above skips empty text.
      //
      // `typeof` first, matching the indexed path (`entriesToMessages` in
      // `transcript/parser.ts`): `block` is `any` off the stream, and a
      // non-string `thinking` would throw on `.trim()` inside `pump()`'s
      // `for await`, where the catch logs a warning and then calls
      // `release()` — one malformed frame would stop the whole session.
      if (typeof block.thinking === 'string' && block.thinking.trim()) {
        const streamed = idFor?.({ type: 'thinking', text: block.thinking });
        out.push({ id: streamed ?? id, role: 'thinking', text: block.thinking, model, timestamp, ...uuid });
      }
    } else if (block.type === 'tool_use') {
      // The model rides tool calls too, as it does on the indexed path: a
      // subagent that only reads and searches would otherwise name no model
      // until its closing text.
      out.push({ id, role: 'tool_use', toolName: block.name, toolInput: block.input, toolUseId: block.id, model, timestamp, ...uuid });
    } else if (block.type === 'tool_result') {
      const parts = toolResultParts(block.content ?? '', images);
      // The frame's `tool_use_result` is the transcript entry's
      // `toolUseResult`, read the same way as `entriesToMessages` reads it.
      const answers = questionAnswersOf(sdkMsg.tool_use_result);
      out.push({
        id, role: 'tool_result', toolUseId: block.tool_use_id,
        text: parts.text,
        ...(parts.images.length ? { images: parts.images } : {}),
        ...(block.is_error === true ? { isError: true } : {}),
        ...(answers ? { answers } : {}),
        timestamp,
        ...uuid,
      });
    } else if (block.type === 'image') {
      const entry = imageRefOf(block, images);
      if (entry) out.push({ id, role: sdkMsg.type === 'user' ? 'user' : 'assistant', images: [entry], timestamp, ...uuid });
    }
  });
  return out;
}

export class Runner {
  private sessions = new Map<string, ManagedSession>();
  /** Every id this Runner has started, live or stopped — see `hasRun`. */
  private ran = new Set<string>();
  /**
   * Each session's pump, by id, until its generator has finished — which is
   * after `release()` when the session was stopped. What `stopAndWait` awaits:
   * a stopped session's CLI can still be writing its transcript.
   */
  private exits = new Map<string, Promise<void>>();
  private seq = 0;
  private hub: Hub;
  private queryFn: QueryFn;
  /** See the `folderExists` dep; the routes ask it before a revive. */
  readonly folderExists: (path: string) => boolean;
  private newSessionId: () => string;
  private sleepAfterMs: number;
  private hookNoticeAfterMs: number;
  private stopHookCancelResultMs: number;
  private onStatus?: (sessionId: string, status: SessionStatus) => void;
  private onOwnership?: (sessionId: string, status: SessionStatus | null) => void;
  private onTurnUsage?: (modelUsage: unknown) => void;
  private onContextUsed?: (sessionId: string, usedTokens: number | null) => void;
  private onInit?: (sessionId: string, model: string | null) => void;
  private onEntries?: (sessionId: string, entries: TranscriptEntry[]) => void;
  private onTaskEvent?: (sessionId: string, msg: TaskEvent) => void;
  private onToolUse?: (sessionId: string, toolName: string, toolInput: unknown, at: number) => void;
  private hasLiveBackgroundWork?: (sessionId: string) => boolean;
  private keepsAwake?: (sessionId: string) => boolean;
  private sessionTools?: (sessionId: string, facts: StartFacts) => SessionTools | undefined;
  private autoAllow?: (sessionId: string, toolName: string, input: Record<string, unknown>) => boolean;
  private onTaskOutputPath?: (sessionId: string, toolUseId: string, path: string) => void;
  private onTurnBoundary?: (sessionId: string, ended: boolean) => void;
  private onDecision?: (sessionId: string) => void;
  private onRateLimit?: (sessionId: string, info: unknown) => void;
  private onLimitHit?: (sessionId: string, rejected: RejectedLimit, turnError: string | null) => unknown;
  private isLimitWaiting?: (sessionId: string) => boolean;
  private onTurnEnd?: (sessionId: string, info: TurnEndInfo) => void;
  private accountEmailOf?: (claudeDirId: number) => string | null;
  private onPermissionMode?: (sessionId: string, mode: PermissionMode) => void;
  private onPermissionWait?: (sessionId: string, wait: PermissionWait) => void;
  private onError?: (sessionId: string, err: unknown, attempt?: SessionAttempt) => void;
  private onCompaction?: (sessionId: string, event: CompactionEvent) => void;
  private readContextUsed?: (sessionId: string) => number | null;
  private images?: ImageStore;
  private subagentTranscripts?: SubagentTranscripts;
  private claudeExecutablePath?: string | null;
  private ide?: IdeApprovals;
  /** See the `appendix` dep. */
  private appendix?: (session: AppendixSession) => string | null;
  /** See the `mcpConfig` dep. */
  private mcpConfig?: (cwd: string, sessionId: string) => McpConfigSnapshot;
  /** See the `cwdOf` dep. */
  private cwdOf?: (sessionId: string, agentToolUseId: string | null) => string | null | undefined;
  /** See the `envFor` dep. */
  private envFor?: (claudeDirId: number) => Record<string, string> | undefined;
  /** See the `claudeDirPath` dep. */
  private claudeDirPath?: (claudeDirId: number) => string | undefined;
  /** See the `mcpjsonFingerprints` dep. */
  private mcpjsonFingerprints?: McpjsonFingerprints;
  /** See the `getDeviceName` dep. */
  private getDeviceName?: (id: string) => string | null;
  /** See the `labsOn` dep. */
  private labsOn?: (key: string) => boolean;
  /** The Claude directory each session this process started runs under. */
  private claudeDirs = new Map<string, number>();
  /**
   * Starts a session on behalf of a running one — the `spawn_session` tool's
   * back end (spec 2026-09-30-a-session-spawns-sessions-design). Assigned by
   * the routes, which own the row and the `sessions` topic the new planet is
   * announced on; unset, sessions start without the tool.
   */
  spawner?: Spawner;
  /**
   * Lists and archives sessions on behalf of a running one — the back end of
   * `list_sessions` and `archive_session` (spec
   * 2026-10-12-a-session-archives-sessions-design). Assigned by the routes,
   * like `spawner`.
   */
  sessionKeeper?: SessionKeeper;
  /**
   * Calls Orbital's own routes on behalf of a running session — the back end
   * of `orbital_read` and `orbital_act` (spec
   * 2026-10-13-orbital-controls-itself-design). Assigned by the server, which
   * holds the app and its token.
   */
  control?: ControlCall;

  constructor(deps: {
    hub: Hub;
    queryFn?: QueryFn;
    /**
     * Whether a folder a session is about to start in exists (spec
     * 2026-12-08-move-a-session-to-another-folder-design § The check).
     * Absent: a real check with the SDK's own `query`, and none with an
     * injected one, which spawns nothing a missing folder could break.
     */
    folderExists?: (path: string) => boolean;
    /** Absolute path to the claude CLI to spawn, or null/undefined for the SDK's bundled default. */
    claudeExecutablePath?: string | null;
    /**
     * Mints the id a fresh session runs under, handed to the CLI as
     * `options.sessionId`. Injectable so tests can pin a readable id; the
     * default is a v4 UUID, which is the only shape the CLI accepts.
     */
    newSessionId?: () => string;
    /** The sleep delay, for tests; `SLEEP_AFTER_IDLE_MINUTES` otherwise. */
    sleepAfterMs?: number;
    /** The hook notice's delay, for tests; `HOOK_NOTICE_AFTER_MS` otherwise. */
    hookNoticeAfterMs?: number;
    /** How long a cancelled Stop hook's turn waits for its result, for tests; `STOP_HOOK_CANCEL_RESULT_MS` otherwise. */
    stopHookCancelResultMs?: number;
    /** Content-addressed store live image blocks are decoded into; absent
     * (some tests) they drop, which was always the live path's behaviour. */
    images?: ImageStore;
    /**
     * Where `pump()` files each subagent's own frames — keyed by the `Agent`
     * `tool_use` id its `parent_tool_use_id` carries — instead of the ones
     * it still sends to `onEntries`/`session:<id>` for the parent's own.
     * Absent (most tests), a subagent's messages are converted and published
     * to `subagent:<id>:<toolUseId>` same as ever; there is simply nothing
     * buffering them for a panel opened later, which is the live behaviour
     * before this Runner ever had a caller that cared.
     */
    subagentTranscripts?: SubagentTranscripts;
    onStatus?: (sessionId: string, status: SessionStatus) => void;
    /**
     * Which sessions this Runner owns, and in what state — `null` when it
     * lets one go. Whoever persists it can tell, at the next boot, a session
     * whose process stopped from one whose process was killed: a stop
     * reports `null`, and a kill reports nothing at all, leaving the last
     * live status standing (spec `2026-09-21-session-autoheal-design`).
     *
     * The `null` is also the only word the Runner says about a stop. It
     * publishes no status for it, because it cannot know the answer: a
     * stopped session is `ended` only if the user ended it, which lives on
     * the row (spec 2026-09-24-sessions-end-only-by-hand-design § 1). So the
     * listener announces what the session reads now.
     *
     * Not a second `onStatus`. That one is guarded on change, and a fresh
     * session's state is constructed already at `working`, so it never fires
     * for the initial transition — the window a save-triggered restart lands
     * in most often.
     */
    onOwnership?: (sessionId: string, status: SessionStatus | null) => void;
    /** Receives each turn result's `modelUsage`, which is where context-window sizes come from. */
    onTurnUsage?: (modelUsage: unknown) => void;
    /**
     * How full this session's context is after a turn, or after a compaction
     * reset it — the arc's numerator (spec `context-fill-arc`). Separate from
     * `onTurnUsage`, which is about models rather than sessions and is handed
     * no session id at all.
     *
     * `null` only ever arrives from a `compact_boundary` that did not say how
     * much survived: a turn whose `result` carries no usage is left silent
     * rather than reported as null, so an unreadable message cannot erase a
     * good reading.
     */
    onContextUsed?: (sessionId: string, usedTokens: number | null) => void;
    /** Receives the resolved model a session actually started on (`system/init`). */
    onInit?: (sessionId: string, model: string | null) => void;
    /**
     * Every assistant/user message the SDK streams, in transcript-entry shape.
     * What the session said, for readers that care about its contents — the
     * harness. Subagent liveness does *not* come from here; see
     * `onTaskEvent`.
     */
    onEntries?: (sessionId: string, entries: TranscriptEntry[]) => void;
    /**
     * The task lifecycle the SDK streams as `system` messages
     * (`TASK_EVENT_SUBTYPES`): where a subagent's live state comes from.
     * The tool blocks cannot answer it, because `Agent` runs in the background
     * and its `tool_result` comes back at launch
     * (adr: subagent-liveness-from-sdk-task-events).
     */
    onTaskEvent?: (sessionId: string, msg: TaskEvent) => void;
    /**
     * A tool call the main loop made — a `tool_use` block in an assistant
     * message. The tool blocks alone answer it; `task_started` messages are
     * separate (for agent tasks only). Fed from tool_use blocks in both the
     * runner stream and transcript tails, for the recent-tools list (spec
     * 2026-10-01-map-themes-design § 5).
     */
    onToolUse?: (sessionId: string, toolName: string, toolInput: unknown, at: number) => void;
    /**
     * Whether anything this session launched is still running — a subagent
     * or a background task — read straight back out of the stores
     * `onTaskEvent` feeds, so the two can never disagree about the same
     * moment.
     *
     * The Runner asks because a finished turn is not the same thing as a
     * session that wants you: `Agent` runs in the background, so the CLI ends
     * its turn (and emits `result`) with subagents still working, and wakes
     * itself up when they report back. A background shell counts too, unless
     * the agent marked it `[keep]` — a dev server left running on purpose is
     * not something the session waits for (spec 2026-10-08-kept-shells-design
     * § 4). Unwired, every session behaves as it always did — `result` means
     * `needs_input`.
     */
    hasLiveBackgroundWork?: (sessionId: string) => boolean;
    /**
     * Whether the session has background work running that does not hold it
     * `working` — a kept shell. Such a session waits on the user but is not
     * put to sleep: sleeping stops its process, and the shell with it.
     */
    keepsAwake?: (sessionId: string) => boolean;
    /**
     * Extra tools for the session's `orbital` MCP server, and the ones among
     * them that need no permission card — the harness's checklist tools (spec
     * 2026-09-30-session-harness-design § The agent's tools). Asked at every
     * start, so a revive picks up a switch turned on since.
     */
    sessionTools?: (sessionId: string, facts: StartFacts) => SessionTools | undefined;
    /**
     * A permission ask to allow without a card, decided per call rather than
     * at start — the harness's local commits, while its session has one
     * (spec 2026-09-30-harness-lucky-and-step-records-design § Commit per step).
     */
    autoAllow?: (sessionId: string, toolName: string, input: Record<string, unknown>) => boolean;
    /**
     * The output path a background `Bash` or `Monitor` call's `tool_result`
     * named. The result usually lands after the `task_started` it belongs
     * to, so the tracker, which read the call at the start, learns the path
     * here.
     */
    onTaskOutputPath?: (sessionId: string, toolUseId: string, path: string) => void;
    /**
     * Each edge of the CLI's main loop: `ended` true when a turn's `result`
     * lands (or the user interrupts), false when a frame shows a turn has
     * begun — including the turns the CLI starts by ITSELF, which no `send()`
     * of ours ever announces.
     *
     * Separate from `onStatus` because the two stopped meaning the same
     * thing: a turn that ends with subagents still running leaves the session
     * `working`, so "a turn just ended" no longer has a status transition to
     * hang off. Both the auto-titler and `awaitingSubagents` need the edge
     * itself.
     */
    onTurnBoundary?: (sessionId: string, ended: boolean) => void;
    /**
     * A question was parked on this session, or the parked one was settled.
     *
     * The `decision_pending` / `decision_resolved` events go to
     * `session:<id>`, which only a client that has this session SELECTED is
     * listening to — and whether a session is blocked on a question or merely
     * finished a turn is the difference between NEEDS INPUT and DONE on the
     * map, where nothing is selected. So the snapshot has to be republished on
     * both edges; the status alone cannot carry it, both being `needs_input`.
     */
    onDecision?: (sessionId: string) => void;
    /**
     * A `rate_limit_event` arrived, whatever its status — the limits view
     * reads again, and keeps the use the event carries (`info`, its
     * `rate_limit_info` as it came).
     */
    onRateLimit?: (sessionId: string, info: unknown) => void;
    /**
     * A main turn ended after a `rejected` `rate_limit_event`; `turnError` is
     * the error its last main-loop frame carried. Awaited before the status
     * settles, so a wait it makes is already standing when `isLimitWaiting`
     * is asked (spec 2026-10-03-usage-limits-design § Trigger).
     */
    onLimitHit?: (sessionId: string, rejected: RejectedLimit, turnError: string | null) => unknown;
    /** The session is waiting for a usage limit to reset: a finished turn reads `idle`, not `needs_input`. */
    isLimitWaiting?: (sessionId: string) => boolean;
    /**
     * Every main turn's end, a turn cut short included, with whether it
     * ended on a lost login (`authentication_failed`) and whether it
     * contained a DesignSync failure naming `/design-login` — what the
     * continuation lists are kept by (spec
     * 2026-10-21-log-in-from-orbital-design § 3 Continuing). Not
     * `onLimitHit`, which fires only on a rejected limit.
     */
    onTurnEnd?: (sessionId: string, info: TurnEndInfo) => void;
    /** The e-mail of a profile's account, for the `login_lost` notice. */
    accountEmailOf?: (claudeDirId: number) => string | null;
    /**
     * The session's permission mode changed mid-run — which today happens on
     * exactly one edge, an approved plan leaving plan mode
     * (spec 2026-09-23-permission-and-plan-decisions-design). Whoever stores
     * the sessions row writes it, so the panel's readout and the next
     * revive both see the mode the CLI is actually in rather than the one
     * the session was launched with.
     */
    onPermissionMode?: (sessionId: string, mode: PermissionMode) => void;
    /**
     * A parked permission prompt was settled, by any route: how long it sat
     * in front of the user, for the stats to cut out of the tool's time (ADR
     * `permission-waits-are-measured-by-the-runner-only`). Questions and plan
     * approvals are not reported — the transcript times those — and neither
     * is an ask `bypassPermissions` waved through, which waited for nobody.
     */
    onPermissionWait?: (sessionId: string, wait: PermissionWait) => void;
    /**
     * Whatever the SDK generator threw, with the session it was running.
     * Called from `pump()`'s catch, where the only record of a session dying
     * on its own used to be a line on the server's terminal that nobody was
     * reading — see
     * `docs/superpowers/specs/2026-09-17-error-surface-design.md`.
     *
     * Reporting only; the process is still released the same way it always
     * was. `release()` runs regardless of whether this is wired, and there
     * is no `failed` status for it to reach.
     *
     * `attempt` is what the session was started with, so a failure can name
     * the directory it could not run in without waiting for the sessions row
     * to exist. Absent only if the session is already gone from the map.
     */
    onError?: (sessionId: string, err: unknown, attempt?: SessionAttempt) => void;
    /**
     * The editor, as a second route to a parked permission's verdict
     * (spec 2026-09-23-ide-bridge-design § Talking back to the editor).
     *
     * Optional in every sense. Absent — no editor running, an extension
     * without `openDiff`, a test that does not care — every decision is
     * answered from the browser exactly as it was before this existed, and
     * that stays true even when it IS wired: the browser card is never
     * disabled, never waits on the editor, and never learns that a diff is
     * open (adr `the-editor-is-a-second-route-to-one-verdict`).
     */
    ide?: IdeApprovals;
    /**
     * A compaction's edges: started, succeeded, failed (spec
     * 2026-09-28-context-compaction-design). Whoever stores the session
     * republishes on each, persists a failure and logs it.
     */
    onCompaction?: (sessionId: string, event: CompactionEvent) => void;
    /** The session's stored context reading — a failed compaction's "before". */
    readContextUsed?: (sessionId: string) => number | null;
    /**
     * The system-prompt appendix — Orbital's tips, the Narrate commentary
     * and the user's own text, composed from settings by
     * `composeAppendix` (spec 2026-09-30-session-instructions-design § 1).
     * Read at every start — spawn and revive alike — so it holds for a
     * query from the moment it starts and a change counts from the next
     * one. Unwired or null, the bare preset goes out. Given the session
     * being started, whose worktree it names (spec
     * 2026-11-02-work-in-a-worktree-design § What the session is told).
     */
    appendix?: (session: AppendixSession) => string | null;
    /**
     * The `user` and `local` MCP servers of a project, read from the CLI's
     * config — what makes a `/mcp` row editable (see `shapeMcpServers`).
     * Unwired (most tests), no row is.
     */
    mcpConfig?: (cwd: string, sessionId: string) => McpConfigSnapshot;
    /**
     * The `cwd` the session's transcript — or, with an `Agent` call's id,
     * that subagent's — recorded last. The SDK's frames do not carry one, so
     * a live row takes this as the directory it was written in
     * (`ChatMessage.cwd`). Unwired, or nothing recorded yet, a live row
     * carries none.
     */
    cwdOf?: (sessionId: string, agentToolUseId: string | null) => string | null | undefined;
    /**
     * The environment a session's CLI runs under, by Claude directory
     * (`claudeDirEnv`, spec 2026-10-04-multiple-claude-directories-design
     * § 3). Passed as `options.env` on every start, so the server's own
     * `CLAUDE_CONFIG_DIR` never reaches a session. Unwired (most tests), the
     * SDK's default environment.
     */
    envFor?: (claudeDirId: number) => Record<string, string> | undefined;
    /**
     * A Claude directory's path, by id — whose `settings.json` and
     * `.claude.json` say which `.mcp.json` servers are decided (spec
     * 2026-10-08-mcpjson-approval-design). Unwired, or no id, the directory
     * the CLI would use under the server's own environment.
     */
    claudeDirPath?: (claudeDirId: number) => string | undefined;
    /**
     * What each `.mcp.json` server allowed through Orbital ran when it was
     * allowed; a server whose entry changed since is kept out again (spec
     * 2026-10-08-mcpjson-approval-design § Behaviour 4). Unwired, names alone
     * decide, as in the CLI.
     */
    mcpjsonFingerprints?: McpjsonFingerprints;
    /** Look up a device's name by id for error messages in orbital tools (spec 2026-10-19-member-grants-design § 3). */
    getDeviceName?: (id: string) => string | null;
    /** Whether a Labs switch is on: the control catalog leaves out the operations of one that is off. */
    labsOn?: (key: string) => boolean;
  }) {
    this.hub = deps.hub;
    this.queryFn = deps.queryFn ?? (query as unknown as QueryFn);
    this.folderExists = deps.folderExists ?? (deps.queryFn ? () => true : isExistingDirectory);
    this.newSessionId = deps.newSessionId ?? randomUUID;
    this.sleepAfterMs = deps.sleepAfterMs ?? SLEEP_AFTER_IDLE_MINUTES * 60_000;
    this.hookNoticeAfterMs = deps.hookNoticeAfterMs ?? HOOK_NOTICE_AFTER_MS;
    this.stopHookCancelResultMs = deps.stopHookCancelResultMs ?? STOP_HOOK_CANCEL_RESULT_MS;
    this.onStatus = deps.onStatus;
    this.onOwnership = deps.onOwnership;
    this.onTurnUsage = deps.onTurnUsage;
    this.onContextUsed = deps.onContextUsed;
    this.onInit = deps.onInit;
    this.onEntries = deps.onEntries;
    this.onTaskEvent = deps.onTaskEvent;
    this.onToolUse = deps.onToolUse;
    this.hasLiveBackgroundWork = deps.hasLiveBackgroundWork;
    this.keepsAwake = deps.keepsAwake;
    this.sessionTools = deps.sessionTools;
    this.autoAllow = deps.autoAllow;
    this.onTaskOutputPath = deps.onTaskOutputPath;
    this.onTurnBoundary = deps.onTurnBoundary;
    this.onDecision = deps.onDecision;
    this.onRateLimit = deps.onRateLimit;
    this.onLimitHit = deps.onLimitHit;
    this.isLimitWaiting = deps.isLimitWaiting;
    this.onTurnEnd = deps.onTurnEnd;
    this.accountEmailOf = deps.accountEmailOf;
    this.onPermissionMode = deps.onPermissionMode;
    this.onPermissionWait = deps.onPermissionWait;
    this.onError = deps.onError;
    this.images = deps.images;
    this.subagentTranscripts = deps.subagentTranscripts;
    this.claudeExecutablePath = deps.claudeExecutablePath;
    this.ide = deps.ide;
    this.onCompaction = deps.onCompaction;
    this.getDeviceName = deps.getDeviceName;
    this.labsOn = deps.labsOn;
    this.readContextUsed = deps.readContextUsed;
    this.appendix = deps.appendix;
    this.mcpConfig = deps.mcpConfig;
    this.cwdOf = deps.cwdOf;
    this.envFor = deps.envFor;
    this.claudeDirPath = deps.claudeDirPath;
    this.mcpjsonFingerprints = deps.mcpjsonFingerprints;
  }

  /** Stamps one frame's rows with the `cwd` they were written in, when it is known (`cwdOf`). */
  private withCwd(sessionId: string, agentToolUseId: string | null, chats: ChatMessage[]): ChatMessage[] {
    if (chats.length === 0 || !this.cwdOf) return chats;
    const cwd = this.cwdOf(sessionId, agentToolUseId);
    return cwd ? chats.map((chat) => ({ ...chat, cwd })) : chats;
  }

  /** The Claude directory a session this process started runs under, or undefined. */
  claudeDirOf(sessionId: string): number | undefined {
    return this.claudeDirs.get(sessionId);
  }

  /**
   * Clears every armed sleep timer (server shutdown). The timers are already
   * `unref()`d so they never hold the process open, but one firing after
   * close would call `stop()` on a Runner whose Hub and db are gone.
   */
  dispose(): void {
    for (const s of this.sessions.values()) {
      if (s.sleepTimer) clearTimeout(s.sleepTimer);
      s.sleepTimer = null;
    }
  }

  private setStatus(sessionId: string, status: SessionStatus): void {
    const s = this.sessions.get(sessionId);
    if (!s || s.status === status) return;
    s.status = status;
    this.hub.publish(`session:${sessionId}`, { event: 'status', status });
    this.onStatus?.(sessionId, status);
    this.onOwnership?.(sessionId, status);
  }

  /**
   * Re-derives a running session's status from what the CLI is actually
   * doing, and moves the sleep timer with it.
   *
   * `needs_input` is orbital's word for "this one wants YOU", so it may only
   * stand when nothing is going to move on its own. Two things can be moving:
   * the main loop's turn (between its first frame and its `result`), and the
   * subagents it launched — `Agent` is backgrounded by default, so the CLI
   * ends the turn that launched one and then wakes ITSELF up when the agent
   * reports back (fix `background-agents-retire-their-moon-at-launch`). Both
   * read `working`; a map that said NEEDS INPUT through either was asking for
   * an answer nobody owed it.
   *
   * The CLI's own `running` (`cliState`) counts as busy too. It covers the
   * same two things from the CLI's side — the turn, and the background
   * agents the CLI will wake up for — so it keeps a session `working` even
   * where Orbital's reading of the task events missed one. It is only ever
   * added, never trusted alone: the CLI says `idle` while a background
   * shell still runs, which Orbital deliberately counts as work, and a CLI
   * that sends no state at all leaves the reading as it was.
   *
   * A parked decision is the exception that owns the status outright: the
   * turn has not ended and agents may well be running, but the CLI is
   * genuinely blocked on the human until `settleDecision` frees it — and
   * `decide()` deliberately arms no deadline for it.
   *
   * Every caller funnels through here rather than calling `setStatus`
   * directly, so the sleep timer can never be left armed under a `working`
   * session or disarmed under a parked one.
   */
  private settleStatus(sessionId: string): void {
    const s = this.sessions.get(sessionId);
    if (!s || s.decision || s.viewWait) return;
    const busy = !s.turnEnded || s.cliState === 'running' || this.hasLiveBackgroundWork?.(sessionId) === true;
    // A session waiting for a usage limit to reset is `idle`: nothing will
    // move before the reset, and nobody is being asked anything.
    const want: SessionStatus = busy ? 'working' : this.isLimitWaiting?.(sessionId) ? 'idle' : 'needs_input';
    if (s.status === want) {
      // A kept shell ending moves no status, but its end is what lets the
      // waiting session sleep after all.
      if (!busy && !s.sleepTimer) this.armSleepTimer(sessionId);
      return;
    }
    this.setStatus(sessionId, want);
    if (busy) {
      // Null the handle, not just clear it — same reasoning as `send()`.
      if (s.sleepTimer) clearTimeout(s.sleepTimer);
      s.sleepTimer = null;
    } else {
      this.armSleepTimer(sessionId);
    }
  }

  /**
   * One SDK user message, or `null` when there is nothing to say.
   *
   * Images first, then the text — the order the model reads them in, and the
   * order the composer shows them in (chips above the field). Base64 exists on
   * exactly this hop: everything Orbital stores or puts on its own wire is a
   * ref, and only the message handed to the CLI carries bytes.
   *
   * A ref the store no longer holds is skipped without a word. The alternative
   * is failing a turn over a thumbnail the cache pruned, which is a worse
   * answer than sending the rest of what was typed.
   */
  private userMessage(sessionId: string, text: string, attachments?: string[], uuid?: string): InputMessage {
    const content: unknown[] = [];
    for (const ref of attachments ?? []) {
      const image = this.images?.read(ref);
      if (!image) continue;
      content.push({
        type: 'image',
        source: { type: 'base64', media_type: image.mediaType, data: image.base64 },
      });
    }
    if (text) content.push({ type: 'text', text });
    // "An empty prompt enqueues nothing" now reads "empty prompt *and* nothing
    // attached": a turn of only images is a real turn, a turn of neither is not.
    if (content.length === 0) return null;
    return {
      type: 'user',
      session_id: sessionId,
      parent_tool_use_id: null,
      message: { role: 'user', content },
      // The CLI writes the entry under this uuid, so the turn can be named as
      // a rewind target before the file is read again (spec
      // 2026-09-29-rewind-design § Ids).
      ...(uuid ? { uuid } : {}),
    };
  }

  /**
   * Puts a session that is waiting on the user to sleep after
   * `SLEEP_AFTER_IDLE_MINUTES`: its process stops, and nothing else about it
   * changes (spec 2026-09-24-sessions-end-only-by-hand-design § 2). Not
   * while `keepsAwake` says a kept shell runs: the stop would end it too.
   */
  private armSleepTimer(sessionId: string): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    if (s.sleepTimer) clearTimeout(s.sleepTimer);
    s.sleepTimer = null;
    if (this.keepsAwake?.(sessionId) === true) return;
    const timer = setTimeout(() => void this.stop(sessionId), this.sleepAfterMs);
    // Don't let the sleep timer keep the process alive (e.g. during tests).
    (timer as unknown as { unref?: () => void }).unref?.();
    s.sleepTimer = timer;
  }

  /**
   * Lets go of a session whose process has stopped, whichever way it
   * stopped: `stop()` (the user's End or Clear, or the sleep timer), or a
   * generator that completed or threw on its own.
   *
   * Stopping is not ending. From here on `status()` does not answer for the
   * session at all, the way it does not for one this Runner never ran, so
   * `statusOf` falls through to the row: `ended` if a route stamped
   * `ended_at`, `idle` otherwise (spec
   * 2026-09-24-sessions-end-only-by-hand-design § 1). No status is published
   * here — `onOwnership`'s `null` is the whole announcement.
   *
   * `state` is the session this call is about. A revive can start a new
   * session under the same id before the old generator has finished
   * draining, and that generator's completion must not release the new one.
   */
  private release(sessionId: string, state: ManagedSession): void {
    if (this.sessions.get(sessionId) !== state) return;
    // The backstop for the paths that do not go through stop(): a generator
    // that completed or threw while a decision was parked. No promise may
    // outlive its session.
    this.settleParked(sessionId, { behavior: 'deny', message: 'The session ended.' });
    if (state.sleepTimer) clearTimeout(state.sleepTimer);
    state.sleepTimer = null;
    // A mark still waiting for its summary goes out as it is, while the
    // session is still this one's; the compaction itself dies with it.
    this.publishHeldCompaction(sessionId, state);
    state.compacting = null;
    // Nothing is published: the session is let go, and a client reading it
    // again finds no turn and so no hook.
    if (state.hookTimer) clearTimeout(state.hookTimer.timer);
    state.hookTimer = null;
    this.clearStopHookCancelTimer(state);
    state.stopHooks.clear();
    state.hooks.clear();
    // A flush after the release would publish for a session nobody holds.
    if (state.stream?.flushTimer) clearTimeout(state.stream.flushTimer);
    state.stream = null;
    for (const stream of state.agentStreams.values()) {
      if (stream.flushTimer) clearTimeout(stream.flushTimer);
    }
    state.agentStreams.clear();
    // Gone before the release is announced, so whoever hears it and asks
    // `status()` already finds nobody holding the session.
    this.sessions.delete(sessionId);
    this.onOwnership?.(sessionId, null);
  }

  /**
   * Starts (or resumes) a session and returns its id.
   *
   * Resolves without waiting to hear anything from the CLI, because there is
   * nothing to wait for: in stream-json input mode the CLI sits silent on
   * stdin and emits `system/init` only *after* it has been sent a user
   * message. The previous order — withhold the first prompt until `init`
   * arrives — was a deadlock in which the launch request hung forever, the
   * session row was never written, and the only trace was the spawned CLI
   * registering itself in `~/.claude/sessions` (the "record appears, nothing
   * happens" report). Instead Orbital *pins* the id via `options.sessionId`
   * and hands it to the CLI, so the id is known before the process says a
   * word. See `docs/decisions/runner-pins-the-session-id.md`.
   *
   * `sessionId` lets the *caller* pin that id rather than have one minted
   * here. The browser mints it and subscribes to `session:<id>` before it
   * posts the launch, so the window in which the first turn could publish to
   * a topic nobody is listening on never opens. `resume` still wins over it:
   * a resumed session's id is already fixed by its transcript, and the two
   * are mutually exclusive in the SDK.
   */
  // The Runner's public methods are uniformly awaited by the routes, so the
  // `async` here is the published signature rather than an oversight — it
  // stays even though nothing in the body awaits today.
  // eslint-disable-next-line @typescript-eslint/require-await
  async start(opts: {
    cwd: string;
    prompt: string;
    permissionMode: PermissionMode;
    resume?: string;
    /** An id the caller has already committed to. Must be a v4 UUID — the only shape the CLI accepts. */
    sessionId?: string;
    model?: string;
    /** Image store refs to send alongside the first prompt — the New Session
     * dialog's attachments, and a revived session's. */
    attachments?: string[];
    /**
     * A truncating resume (spec 2026-09-29-rewind-design § Runner): the chain
     * entry the conversation continues from, and — only when the dropped
     * range is exactly the newest turn — the prompt uuid the CLI's guard
     * checks it against. Both go straight to the SDK options.
     */
    resumeSessionAt?: string;
    resumeDropsTurn?: string;
    /** The uuid the first prompt's entry is written under. */
    promptUuid?: string;
    /** Told whether the CLI took the truncating resume. */
    rewind?: RewindHooks;
    /**
     * The Claude directory the session runs under — its login, its
     * transcripts, its limits. Absent, the CLI's own default environment.
     */
    claudeDirId?: number;
    /** Started with a progress list; a resume passes what its row says. */
    progressList?: boolean;
    /**
     * With `resume`: a new session that starts from a copy of that
     * conversation (spec 2026-11-29-fork-and-handoff-design § Fork). Its id
     * is the caller's pinned one, or a fresh one.
     */
    forkSession?: boolean;
  }): Promise<string> {
    // A resume keeps the transcript's own id, a fork takes a new one;
    // otherwise the caller's pinned id if it brought one, and a freshly
    // minted one if it did not.
    // Node's spawn reports a missing `cwd` as ENOENT, which the SDK reads as
    // its binary failing to launch (spec
    // 2026-12-08-move-a-session-to-another-folder-design § The check).
    if (!this.folderExists(opts.cwd)) throw new FolderMissingError(opts.cwd);
    const forks = opts.forkSession === true && !!opts.resume;
    const sessionId = (forks ? undefined : opts.resume) ?? opts.sessionId ?? this.newSessionId();
    if (this.sessions.has(sessionId)) {
      throw new Error(`resume collision: session ${sessionId} already active`);
    }
    const state: ManagedSession = {
      status: 'working', queue: [], pending: [], stream: null, agentStreams: new Map(), generator: null, sleepTimer: null,
      launchingCalls: new Map(), agentCalls: new Map(), agentParents: new Map(),
      lastCall: null, turnEnded: false, cliState: null,
      attempt: { cwd: opts.cwd, permissionMode: opts.permissionMode, model: opts.model ?? null },
      commands: null, decision: null, viewWait: null,
      compacting: null, measuredCompactionMs: null, heldCompaction: null, lastCompacted: null,
      turnPrompt: opts.prompt,
      rewind: opts.rewind ?? null, rewindRefused: false,
      openToolUses: new Set(), danglingCall: 'none',
      mcpSnapshot: null,
      limitRejected: null, turnError: null,
      designCalls: new Set(), designLoginLost: false,
      stopHooks: new Set(), hooks: new Map(), hookTimer: null, hookRuns: new Map(), hookNotice: null,
      hookNoticeShown: null, hookNoticeCancellable: false, messagesBehindHooks: [], messagesBehindStop: [],
      claudeDir: null, stopHookCancelled: false,
      messageBehindStopHooks: null, promptBehindStopHook: null, stopHookCancelling: false, stopHookCancelTimer: null,
      results: 0, sentTurns: new Map(),
    };
    // Registered before anything is awaited, so two concurrent start() calls
    // for the same id can't both get past the check above.
    this.sessions.set(sessionId, state);
    this.ran.add(sessionId);
    if (opts.claudeDirId !== undefined) this.claudeDirs.set(sessionId, opts.claudeDirId);
    // The claim, announced here rather than left to `setStatus`: the state
    // above is already `working`, so the guarded setter has no transition to
    // fire on, and a session killed before its first turn ended would look
    // to the next boot like one that was never running.
    this.onOwnership?.(sessionId, state.status);

    // Input stream: yields queued user messages; null closes it.
    const dequeue = () =>
      new Promise<InputMessage>((resolve) => {
        if (state.pending.length) resolve(state.pending.shift());
        else state.queue.push(resolve);
      });
    async function* input() {
      while (true) {
        const msg = await dequeue();
        if (msg === null) return;
        yield msg;
      }
    }
    const facts: StartFacts = { progressList: opts.progressList === true };
    // The directory reaches the CLI only through its environment: it reads
    // `CLAUDE_CONFIG_DIR` at start-up and nowhere else. Orbital's own
    // variables go over whichever environment the session runs under.
    const dirEnv = opts.claudeDirId !== undefined ? this.envFor?.(opts.claudeDirId) : undefined;
    const session = sessionEnv(dirEnv ?? process.env);
    const options: Record<string, unknown> = {
      cwd: opts.cwd,
      permissionMode: opts.permissionMode,
      // Without it the CLI refuses a later switch INTO `bypassPermissions`
      // unless the session was launched in it. It grants nothing by itself:
      // the mode stays whatever the user picked until they pick another.
      allowDangerouslySkipPermissions: true,
      systemPrompt: systemPromptOption(this.appendix?.({ sessionId, cwd: opts.cwd, ...facts }) ?? null),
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
      // names whichever holds the session (`hooks`), and the main loop's
      // `Stop` hooks can be cancelled (`stopHooks`). An older CLI ignores it,
      // and a message then waits behind the hook as it always did.
      includeHookEvents: true,
      // A whole environment, not an addition: `env` replaces the child's.
      env: session.env,
      // Without this the SDK treats every "ask" decision as terminal and
      // auto-denies it, which is what used to push `AskUserQuestion` into
      // plain prose (spec 2026-09-20-interactive-decisions-design).
      canUseTool: ((toolName, input, canUseOpts) =>
        this.decide(sessionId, toolName, input, canUseOpts)) satisfies CanUseTool,
    };
    // `sessionId` and `resume` are mutually exclusive in the SDK; resuming
    // already fixes the id, so it is only pinned for a fresh session.
    if (opts.resume) options.resume = opts.resume;
    if (forks) options.forkSession = true;
    if (!opts.resume || forks) options.sessionId = sessionId;
    if (opts.model) options.model = opts.model;
    if (opts.resume && opts.resumeSessionAt) {
      options.resumeSessionAt = opts.resumeSessionAt;
      if (opts.resumeDropsTurn) options.resumeDropsTurn = opts.resumeDropsTurn;
    }
    // Absent, the SDK spawns its own bundled binary — which is what dev
    // wants and what the packaged app cannot have (spec § 2).
    if (this.claudeExecutablePath) options.pathToClaudeCodeExecutable = this.claudeExecutablePath;
    // Beside the servers the CLI loads from settings, not instead of them:
    // `strictMcpConfig` stays off. One `orbital` server holds every tool
    // Orbital gives a session: `spawn_session`, `list_sessions` and
    // `archive_session`, the control tools over Orbital's own routes, and the
    // tools of the features that are on — the harness's checklist, a progress
    // list's `progress_write`. Listing and reading need no permission card.
    const harnessTools = this.sessionTools?.(sessionId, facts);
    const { sessionKeeper: keeper, control } = this;
    if (this.spawner || keeper || control || harnessTools) {
      options.mcpServers = {
        [ORBITAL_MCP_SERVER]: orbitalMcpServer(sessionId, { spawn: this.spawner, keeper, control }, {
          ...(harnessTools ?? {}),
          getDeviceName: this.getDeviceName,
          ...(this.labsOn ? { labsOn: this.labsOn } : {}),
        }),
      };
    }
    const allowedTools = [
      ...(harnessTools?.allowedTools ?? []),
      ...(keeper ? [LIST_SESSIONS_TOOL] : []),
      ...(control ? CONTROL_READ_TOOLS : []),
    ];
    if (allowedTools.length > 0) {
      options.allowedTools = allowedTools;
    }
    if (harnessTools?.disallowedTools?.length) options.disallowedTools = harnessTools.disallowedTools;
    // A background shell without its `[wait]`/`[keep]` marker is refused
    // before `canUseTool` is asked; everything else passes the hook with no
    // decision of its own (spec 2026-10-08-kept-shells-design § 2). A
    // feature's own hooks run beside it.
    // The same hook holds `timeout`s: a `[keep]` shell's lifted, a `[wait]`
    // shell's bounded, a foreground call's held to the CLI's default cap
    // while Orbital owns `BASH_MAX_TIMEOUT_MS` (spec
    // 2026-12-03-kept-shells-run-until-stopped).
    const hooks = shellIntentHooks({ ownsTimeoutCap: session.ownsTimeoutCap });
    if (harnessTools?.preToolUse?.length) hooks.PreToolUse = [...(hooks.PreToolUse ?? []), ...harnessTools.preToolUse];
    options.hooks = hooks;
    // The SDK starts every `.mcp.json` server nobody turned down, where the
    // CLI would ask first. Every start path comes through here, so the ones
    // not yet decided are kept out of all of them — flag tier, in memory,
    // nothing written (spec 2026-10-08-mcpjson-approval-design § Behaviour 1).
    const claudeDir = (opts.claudeDirId !== undefined ? this.claudeDirPath?.(opts.claudeDirId) : undefined)
      ?? process.env[CLAUDE_CONFIG_DIR] ?? cliDefaultDir();
    state.claudeDir = claudeDir;
    const undecided = undecidedServers(opts.cwd, claudeDir, { fingerprints: this.mcpjsonFingerprints }).map((s) => s.name);
    if (undecided.length > 0) options.settings = { disabledMcpjsonServers: undecided };

    const generator = this.queryFn({ prompt: input(), options });
    state.generator = generator;
    const exit = this.pump(sessionId, state, generator);
    this.exits.set(sessionId, exit);
    void exit.then(() => {
      if (this.exits.get(sessionId) === exit) this.exits.delete(sessionId);
    });

    // An empty prompt with nothing attached (e.g. clear+startNew) means "start
    // the session but wait for the caller's first send()" — enqueueing an empty
    // user turn would otherwise burn a turn on nothing (I6). Nothing reaches
    // the CLI until then, so it stays parked on stdin, which is exactly
    // `needs_input`.
    const first = this.userMessage(sessionId, opts.prompt, opts.attachments, opts.promptUuid);
    if (first) {
      this.enqueue(sessionId, first);
      // The state above is constructed mid-turn, so neither the status nor
      // the stream will ever show this turn's start as an edge.
      this.onTurnBoundary?.(sessionId, false);
    } else {
      // No turn ever ran, so there is none in flight for `settleStatus` to
      // find — but it must not read the session as mid-turn either.
      state.turnEnded = true;
      this.setStatus(sessionId, 'needs_input');
    }

    return sessionId;
  }

  /** Drains one session's SDK message stream onto the hub until it ends. */
  private async pump(sessionId: string, state: ManagedSession, generator: AsyncGenerator<any>): Promise<void> {
    try {
      for await (const msg of generator) await this.handle(sessionId, state, msg);
    } catch (err) {
      // A refused rewind is not a failed session: the refusal went to whoever
      // holds the rewind, which records it (spec 2026-09-29-rewind-design §
      // Runner). The iterator throws the refusal's text after its `result`,
      // or instead of it.
      const refusal = state.rewind ? rewindRefusal(err instanceof Error ? err.message : err) : null;
      if (refusal) this.refuseRewind(state, refusal);
      if (state.rewindRefused) {
        this.release(sessionId, state);
        return;
      }
      // A process that exits non-zero after stop() let go of it — a rewind's
      // "Stop and rewind" interrupting a turn, then closing the process — is
      // the stop working, not the session failing.
      if (this.sessions.get(sessionId) !== state) return;
      // Both, deliberately: the terminal keeps saying it, and the browser
      // finally gets to. A reporter that throws must not stop `release()`
      // below from running — a session that failed twice is still a session
      // whose process is gone.
      console.warn('orbital: runner pump error:', err);
      try {
        this.onError?.(sessionId, err, state.attempt);
      } catch (reportErr) {
        console.warn('orbital: failed to record runner error:', reportErr);
      }
    }
    // Generator finished: the SDK process exited, or stop() closed the input
    // stream. Harmless after an explicit stop() — the session is already
    // released, so release() does nothing a second time.
    this.release(sessionId, state);
  }

  /**
   * One SDK message, as `pump()` hands it over. Its own method so the dev
   * compaction simulation can feed fake messages through the very same path
   * (spec 2026-09-28-context-compaction-design § Dev simulation).
   */
  private async handle(sessionId: string, state: ManagedSession, msg: any): Promise<void> {
    const topic = `session:${sessionId}`;
    // A stopped process can still be flushing frames when a revive starts
    // a new session under the same id; everything keyed by `sessionId`
    // below would land on that new session. Once `state` is no longer the
    // session this id holds, the stream is drained unread.
    if (this.sessions.get(sessionId) !== state) return;
    // A truncating resume the CLI will not do is answered before `init`, by
    // a result nothing else should read as a turn (spec
    // 2026-09-29-rewind-design § Runner). Checked ahead of the id guard: the
    // CLI has not loaded the session it refuses.
    if (state.rewind && msg?.type === 'result' && msg.subtype === 'error_during_execution') {
      const refusal = rewindRefusal(Array.isArray(msg.errors) ? msg.errors[0] : null);
      if (refusal) {
        this.refuseRewind(state, refusal);
        return;
      }
    }
    // Every CLI message names the session it belongs to. Anything wearing
    // a different id (a stray from another session) is not ours to
    // publish; messages with no id at all are stream-level noise.
    if (msg?.session_id !== sessionId) return;
    // Ahead of the held compaction below: this frame says nothing about the
    // conversation, so it must not be what publishes the mark early.
    if (msg.type === 'system' && msg.subtype === 'session_state_changed') {
      if (msg.state === 'idle' || msg.state === 'running' || msg.state === 'requires_action') {
        state.cliState = msg.state;
        this.settleStatus(sessionId);
      }
      return;
    }
    // The same: a compaction's own hooks (`PreCompact`, `SessionStart:compact`)
    // can land between its boundary and its summary.
    if (msg.type === 'system' && HOOK_EVENT_SUBTYPES.has(msg.subtype)) {
      this.onHookEvent(sessionId, state, msg);
      return;
    }
    // A compaction's mark waits one message for its summary frame. That frame
    // completes it; anything else publishes it as it is, ahead of itself.
    if (state.heldCompaction) {
      if (isCompactSummaryFrame(msg)) {
        const summary = compactSummaryText(msg.message?.content);
        if (summary && state.heldCompaction.compaction) state.heldCompaction.compaction.summary = summary;
        this.publishHeldCompaction(sessionId, state);
        // Nothing else to do with it: `sdkToChatMessages` drops a synthetic
        // frame, and it is not a turn edge — the compaction ran inside one.
        return;
      }
      if (!(msg.type === 'system' && msg.subtype === 'status')) this.publishHeldCompaction(sessionId, state);
    }
    if (msg.type === 'system' && msg.subtype === 'status') {
      this.onCompactionStatus(sessionId, state, msg);
      return;
    }
    if (msg.type === 'system' && msg.subtype === 'init') {
      // The turn is running, so the CLI took the truncating resume: a refusal
      // always comes before this.
      const rewind = state.rewind;
      state.rewind = null;
      if (rewind) {
        try {
          rewind.started();
        } catch (err) {
          console.warn('orbital: failed to record a sent rewind:', err);
        }
      }
      if (Array.isArray(msg.mcpServers)) state.mcpSnapshot = msg.mcpServers;
      this.onInit?.(sessionId, typeof msg.model === 'string' ? msg.model : null);
      return;
    }
    // A fire-and-forget push of the whole command list after a mid-session
    // change (a skill discovered as the agent moves into a subdirectory).
    // The SDK's instruction is to REPLACE the cached list with it, so that
    // is what this does — a re-ask would return the same thing anyway.
    // A task's life — a subagent's or a background task's — as the CLI
    // reports it; the tool blocks below cannot tell when one ends
    // (`onTaskEvent`). Every other `system` subtype falls through unread,
    // as before.
    if (msg.type === 'system' && TASK_EVENT_SUBTYPES.has(msg.subtype)) {
      if (msg.subtype === 'task_started' && typeof msg.task_id === 'string' && typeof msg.tool_use_id === 'string') {
        state.agentCalls.set(msg.task_id, msg.tool_use_id);
      }
      this.onTaskEvent?.(sessionId, msg as TaskEvent);
      // After the forward, never before: `hasLiveBackgroundWork` reads the very
      // store the line above just fed, and this message may be the one
      // that empties it — the last background agent reporting back, or the
      // last background shell exiting, is what finally makes a turn-ended
      // session `needs_input`.
      this.settleStatus(sessionId);
      return;
    }
    // A compaction just rewrote the context, so the last `result`'s token
    // count is history — this is what makes the map's arc shrink after a
    // `/compact` instead of sitting full until the next turn ends
    // (spec `context-fill-arc`). The SDK's `post_tokens` is optional;
    // without it the reading is cleared rather than left stale.
    if (msg.type === 'system' && msg.subtype === 'compact_boundary') {
      // The calls before the boundary measured a conversation that no
      // longer exists, so they must not outlive it as this turn's
      // fallback and overwrite `post_tokens` when the turn ends.
      state.lastCall = null;
      // The mark (spec 2026-09-28-context-compaction-design § Success). The
      // measured duration is the fallback for a boundary without
      // `duration_ms`: the status pair when it arrived first, or the time
      // since `compacting` when the boundary is what ends it.
      const measuredMs =
        state.measuredCompactionMs ?? (state.compacting ? Date.now() - state.compacting.startedAt : null);
      const mark = markFromSdkBoundary(msg, { measuredMs, fallbackTrigger: state.compacting?.trigger });
      state.measuredCompactionMs = null;
      state.compacting = null;
      // Set before the republish below, so the map's caption and the drained
      // arc arrive in the same snapshot.
      state.lastCompacted = { at: Date.now(), preTokens: mark.preTokens, postTokens: mark.postTokens };
      this.onContextUsed?.(sessionId, contextUsedFromCompactBoundary(msg));
      state.heldCompaction = {
        id: `${sessionId}:${++this.seq}:0`,
        role: 'compaction',
        timestamp: new Date().toISOString(),
        ...(typeof msg.uuid === 'string' ? { uuid: msg.uuid as string } : {}),
        compaction: mark,
      };
      // Also when the status message already said so: the status messages
      // sit behind a CLI flag, and the boundary must stand on its own.
      this.onCompaction?.(sessionId, { type: 'succeeded' });
      return;
    }
    // The plan's usage, as the CLI hears it per request. A `rejected` one is
    // remembered for the turn's end, which decides whether it makes a wait;
    // every one asks the limits view to read again.
    if (msg.type === 'rate_limit_event') {
      const read = readRateLimitInfo(msg.rate_limit_info);
      if (read && read !== 'allowed') state.limitRejected = read;
      this.onRateLimit?.(sessionId, msg.rate_limit_info);
      return;
    }
    if (msg.type === 'system' && msg.subtype === 'commands_changed') {
      const s = this.sessions.get(sessionId);
      if (s && Array.isArray(msg.commands)) s.commands = shapeCommands(msg.commands);
      return;
    }
    // The CLI speaking for itself: `local_command_output` and the loop's
    // `informational` banner. Neither is a turn, so neither touches the
    // session's status or its context reading — they are rows and nothing
    // else. Every OTHER `system` subtype still falls through unread.
    if (msg.type === 'system') {
      const row = noticeFromSdkMessage(msg, `${sessionId}:${++this.seq}:0`);
      if (row) this.hub.publish(topic, { event: 'message', message: row });
      return;
    }
    // The answer as it is written — the main loop's on `session:<id>`, a
    // subagent's on its own topic, each in a stream state of its own
    // (spec: 2026-09-24-streaming-output-design § 1).
    if (msg.type === 'stream_event') {
      if (msg.event) this.onStreamEvent(sessionId, state, msg.event, msg.parent_tool_use_id ?? null);
      return;
    }
    if (msg.type === 'assistant' || msg.type === 'user') {
      // Main loop and subagents alike: a background task a subagent starts
      // reaches this session's stream and is listed under it (spec
      // 2026-09-28-background-tasks-design, Out of scope).
      this.noteLaunchingCalls(sessionId, state, msg);
      // A main-loop frame means the turn is running, whoever started it.
      // Orbital used to learn that only from its own `send()`, so every
      // turn the CLI starts by ITSELF — a background agent reporting
      // back, a queued message, a hook — streamed a whole answer while
      // the map still said NEEDS INPUT. Subagent frames
      // (`parent_tool_use_id` set) are deliberately not this signal;
      // `hasLiveBackgroundWork` already speaks for them, and only the main
      // loop's own turn can be said to have ended.
      if (msg.parent_tool_use_id == null) this.noteOpenToolUses(state, msg);
      if (msg.type === 'assistant' && msg.parent_tool_use_id == null) {
        // No Stop hook runs once the model answers again: one whose
        // `hook_response` never came must not hold the session as if it did.
        this.endStopHooks(sessionId, state);
        state.turnError = typeof msg.error === 'string' ? msg.error : null;
        // The model answering means the message's turn runs; a cancelled
        // turn that never sent its `result` must not leave the hand-over
        // for the message's own result to take as its end.
        this.handOverPastStopHook(state);
      }
      if (msg.parent_tool_use_id == null) {
        const s = this.sessions.get(sessionId);
        const began = s?.turnEnded === true;
        if (s) s.turnEnded = false;
        this.settleStatus(sessionId);
        // Only on the edge: every later frame of the same turn changes
        // nothing, and a republish per streamed block is a firehose.
        if (began) this.onTurnBoundary?.(sessionId, false);
      }
      // The CLI's interrupt marker right after a cancelled Stop hook: the
      // check was stopped, not a turn of the user's. Only the row changes —
      // the entry still reaches `onEntries` as the CLI wrote it — and the
      // parser makes the same row on a reload.
      if (msg.parent_tool_use_id == null) {
        const cancelled = state.stopHookCancelled;
        state.stopHookCancelled = false;
        if (cancelled && msg.type === 'user' && isInterruptMarker(textOfContent(msg.message?.content).trim())) {
          this.onEntries?.(sessionId, [msg as TranscriptEntry]);
          const row = stopHookCancelledNotice(
            `${sessionId}:${++this.seq}:0`, typeof msg.timestamp === 'string' ? msg.timestamp : new Date().toISOString(),
          );
          this.hub.publish(topic, { event: 'message', message: { ...row, ...(typeof msg.uuid === 'string' ? { uuid: msg.uuid } : {}) } });
          return;
        }
      }
      // A slash command the CLI answered by itself arrives as a SYNTHETIC
      // assistant frame — `message.model` is the literal `<synthetic>`
      // and `message.usage` is all zeros — with the answer in its text
      // blocks and `local_command_source` beside them. Publishing it as
      // an assistant turn would draw a model divider around a model that
      // does not exist, feed the context arc's fallback a zero, and hand
      // the auto-titler a page of `/context` output; a reload, which
      // rebuilds the same answer from the transcript file, would then
      // disagree with the live view about what kind of row it is. So it
      // becomes the same notice on both paths and stops here — before
      // the usage capture, `onEntries` and the ordinary publish, and
      // after the turn edge above, which is real: the turn did run.
      const localCommand = noticeFromSdkMessage(msg, `${sessionId}:${++this.seq}:0`);
      if (localCommand) {
        // Stamped as the file entry is, so the live row carries the time
        // its reload does (and the /context report says when it was taken).
        const stamped = localCommand.timestamp ? localCommand : { ...localCommand, timestamp: new Date().toISOString() };
        this.hub.publish(topic, { event: 'message', message: stamped });
        return;
      }
      // A turn that failed on the login is the CLI's synthetic assistant
      // frame too, `error: "authentication_failed"`: a `login_lost` notice
      // that offers the login, not an assistant message — the transcript
      // parser makes the same row on a reload (spec
      // 2026-10-21-log-in-from-orbital-design § 3 Recognising it).
      if (msg.type === 'assistant' && msg.parent_tool_use_id == null && msg.error === AUTHENTICATION_FAILED) {
        const claudeDirId = this.claudeDirOf(sessionId) ?? null;
        const email = claudeDirId === null ? null : (this.accountEmailOf?.(claudeDirId) ?? null);
        const row = loginLostNotice(
          `${sessionId}:${++this.seq}:0`, textOfContent(msg.message?.content), { kind: 'claude', claudeDirId, email },
          typeof msg.timestamp === 'string' ? msg.timestamp : new Date().toISOString(),
        );
        this.hub.publish(topic, { event: 'message', message: { ...row, ...(typeof msg.uuid === 'string' ? { uuid: msg.uuid } : {}) } });
        return;
      }
      // How big the conversation was when this call ran — kept as the
      // turn's fallback reading. Only the main loop's own calls: a
      // subagent (`parent_tool_use_id` set) fills a window of its own,
      // which is not this session's.
      if (msg.type === 'assistant' && msg.parent_tool_use_id == null) {
        const used = contextUsedFromAssistantUsage(msg.message?.usage);
        const s = this.sessions.get(sessionId);
        if (s && used !== null) s.lastCall = used;
      }
      // The publish itself is the other half of the `parent_tool_use_id`
      // split above. Before `forwardSubagentText` this branch mattered
      // only for `onEntries` and the fallback reading, because a
      // subagent's tool_use/tool_result blocks look harmless enough on
      // `session:<id>` — but they vanish on reload (`entriesToMessages`
      // skips `isSidechain` entries), so live and reloaded transcripts of
      // the same session already disagreed before today. Now that the SDK
      // also forwards a subagent's prose and thinking, publishing it here
      // unchanged would flood the parent with the whole nested
      // conversation instead of the one line it used to get from the
      // tool's own `tool_result`. So a subagent frame goes to its own
      // buffer and its own topic instead, and touches neither `onEntries`
      // nor `session:<id>` at all (spec
      // `2026-09-22-subagent-transcript-panel-design.md` § "The bug this
      // uncovers" and § 2).
      if (msg.parent_tool_use_id == null) {
        // The SDK's `isSynthetic` is the transcript's `isMeta` under
        // another name; restoring it keeps a skill body or an image
        // note out of whatever reads these as transcript entries.
        const entry = (msg.type === 'user' && (msg as { isSynthetic?: boolean }).isSynthetic === true
          ? { ...msg, isMeta: true }
          : msg) as TranscriptEntry;
        this.onEntries?.(sessionId, [entry]);
        // Every delta of a block goes out before the block itself, so
        // the client never sees a complete row grow afterwards.
        this.flushStream(sessionId, state);
        // Record tool_use blocks from the main loop for recent tools
        if (msg.type === 'assistant' && Array.isArray(msg.message?.content)) {
          const now = Date.now();
          for (const block of msg.message.content) {
            if (block && typeof block === 'object' && (block as Record<string, unknown>).type === 'tool_use') {
              const toolBlock = block as Record<string, unknown>;
              const toolName = toolBlock.name;
              const toolInput = toolBlock.input;
              if (typeof toolName === 'string') {
                this.onToolUse?.(sessionId, toolName, toolInput, now);
              }
            }
          }
        }
        const idFor = this.streamedIdFor(state.stream, msg);
        const chats = this.withCwd(sessionId, null, sdkToChatMessages(msg, () => ++this.seq, this.images, idFor));
        for (const chat of chats) {
          this.hub.publish(topic, { event: 'message', message: chat });
          const lost = this.designLoginLost(sessionId, state, chat);
          if (lost) this.hub.publish(topic, { event: 'message', message: lost });
        }
      } else {
        const agent: string = msg.parent_tool_use_id;
        this.noteNestedAgentCalls(state, msg, agent);
        // The same order as the main loop: the agent's deltas first, then
        // the block, which takes over the row they were filling. The
        // buffer below only ever holds complete messages.
        this.flushStream(sessionId, state, agent);
        const agentStream = state.agentStreams.get(agent);
        const chats = this.withCwd(
          sessionId, agent, sdkToChatMessages(msg, () => ++this.seq, this.images, this.streamedIdFor(agentStream, msg)),
        );
        if (agentStream?.stopped && agentStream.rows.size === 0) state.agentStreams.delete(agent);
        this.subagentTranscripts?.append(sessionId, msg.parent_tool_use_id, chats);
        const subagentTopic = `subagent:${sessionId}:${msg.parent_tool_use_id}`;
        // Read AFTER the append, so it already counts whatever this
        // frame just evicted. `droppedCount` rides every increment and
        // not just the REST response (spec § 3: "`droppedCount` rides
        // the REST response and the WS increments") — without it a
        // panel that was opened before the buffer overflowed would
        // never learn it had, and its TRUNCATED chip would stay hidden
        // while the transcript above it silently lost its head.
        const droppedCount =
          this.subagentTranscripts?.get(sessionId, msg.parent_tool_use_id)?.droppedCount ?? 0;
        for (const chat of chats) {
          this.hub.publish(subagentTopic, { event: 'message', message: chat, droppedCount });
        }
      }
    } else if (msg.type === 'result') {
      // No hook of a turn outlives its result; a message waiting behind them runs next.
      this.letStopHooksGo(sessionId, state);
      this.endHooks(sessionId, state);
      this.clearStopHookCancelTimer(state);
      state.results += 1;
      for (const [uuid, t] of state.sentTurns) if (t.due <= state.results) state.sentTurns.delete(uuid);
      state.stopHookCancelled = false;
      this.hub.publish(topic, { event: 'turn_result', usage: msg.usage ?? {} });
      this.onTurnUsage?.(msg.modelUsage);
      // How full the window is now (spec `context-fill-arc`). Deliberately
      // NOT `msg.usage`, which is the turn's billing total across every
      // request it made — see `contextUsedFromAssistantUsage`.
      const used = await this.contextUsed(sessionId);
      if (used !== null) this.onContextUsed?.(sessionId, used);
      // The turn is over — but whether the SESSION is waiting for the
      // human depends on what it left running behind it, which is
      // `settleStatus`'s call to make.
      // A turn that ended on the plan's limit becomes a wait before the
      // status settles, so the session goes straight to `idle` rather than
      // through NEEDS INPUT.
      const rejected = state.limitRejected;
      const turnError = state.turnError;
      state.limitRejected = null;
      state.turnError = null;
      const designLoginLost = state.designLoginLost;
      state.designLoginLost = false;
      state.designCalls.clear();
      if (rejected && this.onLimitHit) {
        try {
          await this.onLimitHit(sessionId, rejected, turnError);
        } catch (err) {
          console.warn('orbital: failed to record a limit wait:', err);
        }
        if (this.sessions.get(sessionId) !== state) return;
      }
      const s = this.sessions.get(sessionId);
      if (s) s.turnEnded = true;
      // A compaction never outlives the turn it ran in; the republish below
      // carries the cleared state to the map.
      state.compacting = null;
      state.turnPrompt = null;
      // The message waiting behind this turn's cancelled Stop hook runs now: its turn
      // starts here, the way a `send()` after the end would start it, so the
      // session stays `working` rather than asking for what it already has.
      // To whoever listens for turn edges the two are one turn, below.
      const handedOver = this.handOverPastStopHook(state);
      // The turn after an interrupt has put its prompt in the file, which
      // takes the interrupted call off the live branch; the client still
      // holds it from the stream, so it reads the transcript again.
      if (state.danglingCall === 'resetAtTurnEnd') {
        state.danglingCall = 'none';
        this.hub.publish(topic, { event: 'transcript_reset' });
      }
      this.settleStatus(sessionId);
      // Not a turn end: the user's message carries the turn on, so a harness
      // does not spend its step on it, and the edge the message's own result
      // fires stays paired with the start that came before both.
      if (handedOver) {
        // The status stays `working`, so `settleStatus` said nothing; a client
        // heard the `turn_result` above, and only a `working` tells it a turn
        // runs again, whose crash it must catch.
        this.hub.publish(topic, { event: 'status', status: 'working' });
        return;
      }
      this.onTurnEnd?.(sessionId, { loginLost: turnError === AUTHENTICATION_FAILED, designLoginLost });
      this.onTurnBoundary?.(sessionId, true);
    }
  }

  /**
   * Applies `promptBehindStopHook`, if one is waiting: the turn in flight is
   * the message's from here. True when there was one.
   */
  private handOverPastStopHook(state: ManagedSession): boolean {
    if (state.promptBehindStopHook === null) return false;
    state.turnEnded = false;
    state.turnPrompt = state.promptBehindStopHook;
    state.promptBehindStopHook = null;
    return true;
  }

  /**
   * A main-loop row that is a DesignSync failure naming `/design-login`
   * marks the turn, and is followed by a `login_lost` notice of kind
   * `design` — the row itself stays as it is (spec
   * 2026-10-21-log-in-from-orbital-design § 3 Recognising it). Null for any
   * other row.
   */
  private designLoginLost(sessionId: string, state: ManagedSession, chat: ChatMessage): ChatMessage | null {
    if (chat.role === 'tool_use') {
      if (isDesignSyncTool(chat.toolName) && chat.toolUseId) state.designCalls.add(chat.toolUseId);
      return null;
    }
    if (chat.role !== 'tool_result' || chat.isError !== true || !chat.toolUseId || !state.designCalls.has(chat.toolUseId)) return null;
    const line = designLoginLine(chat.text ?? '');
    if (line === null) return null;
    state.designLoginLost = true;
    const claudeDirId = this.claudeDirOf(sessionId) ?? null;
    return loginLostNotice(
      `${sessionId}:${++this.seq}:0`, line, { kind: 'design', claudeDirId, email: claudeDirId === null ? null : (this.accountEmailOf?.(claudeDirId) ?? null) },
      chat.timestamp,
    );
  }

  /**
   * One hook lifecycle message. Every hook is kept for the live row
   * (`hooks`); the main loop's `Stop` hooks are kept apart as well, for the
   * message that waits behind them and for Cancel (`stopHooks`). A
   * subagent's end runs `SubagentStop`, which is not one of them, and the
   * events carry no agent: a subagent's other hooks feed the row as the main
   * loop's do, but never a `Stop` row.
   */
  private onHookEvent(sessionId: string, state: ManagedSession, msg: any): void {
    if (typeof msg.hook_id !== 'string' || typeof msg.hook_event !== 'string') return;
    const stop = msg.hook_event === STOP_HOOK_EVENT;
    if (msg.subtype === 'hook_started') {
      const query = stop ? null : hookMatchQuery(msg.hook_name, msg.hook_event);
      const kind = hookKind(msg.hook_event, query);
      const running = [...state.hooks.values()].some((h) => h.kind === kind);
      state.hookRuns.set(kind, (running ? (state.hookRuns.get(kind) ?? 0) : 0) + 1);
      state.hooks.set(msg.hook_id, { event: msg.hook_event, query, kind, startedAt: Date.now() });
      if (stop) state.stopHooks.add(msg.hook_id);
      this.refreshHookNotice(sessionId, state);
      return;
    }
    if (msg.subtype !== 'hook_response') return;
    state.hooks.delete(msg.hook_id);
    if (stop) {
      // Also for a hook already let go of: a cancel forgets them once its
      // interrupt went through, and the CLI's answer can come either side of it.
      if (msg.outcome === 'cancelled') state.stopHookCancelled = true;
      if (state.stopHooks.delete(msg.hook_id) && state.stopHooks.size === 0) {
        this.letStopHooksGo(sessionId, state);
        return;
      }
    }
    // What it names, and its count, follow the hooks still running.
    this.refreshHookNotice(sessionId, state);
  }

  /**
   * Keeps the live notice in step with the hooks running now: up for the
   * hooks of one kind once they have run for `HOOK_NOTICE_AFTER_MS`,
   * republished as they change, down when none such runs — and a timer for
   * the next hook to come of age.
   */
  private refreshHookNotice(sessionId: string, state: ManagedSession): void {
    if (state.hooks.size === 0) {
      state.messagesBehindHooks = [];
      state.messagesBehindStop = [];
      state.hookRuns.clear();
    }
    const now = Date.now();
    const hook = this.describeHooks(state, now);
    if (hook) this.publishHookNotice(sessionId, state, hook);
    else this.takeHookNoticeDown(sessionId, state);
    this.armHookTimer(sessionId, state, now);
  }

  /** Times the next hook to have run for `HOOK_NOTICE_AFTER_MS`, if any is still younger. */
  private armHookTimer(sessionId: string, state: ManagedSession, now: number): void {
    let due = Infinity;
    for (const h of state.hooks.values()) {
      const at = h.startedAt + this.hookNoticeAfterMs;
      if (at > now && at < due) due = at;
    }
    if (state.hookTimer?.due === due) return;
    if (state.hookTimer) clearTimeout(state.hookTimer.timer);
    state.hookTimer = null;
    if (due === Infinity) return;
    const timer = setTimeout(() => {
      state.hookTimer = null;
      if (this.sessions.get(sessionId) === state) this.refreshHookNotice(sessionId, state);
    }, due - now);
    (timer as unknown as { unref?: () => void }).unref?.();
    state.hookTimer = { timer, due };
  }

  /**
   * What the row says about the hooks running now, or null while none has
   * run long enough to show. The main loop's `Stop` hooks, once the oldest
   * of them has, come first: they are what the turn waits on, and the only
   * ones a Cancel may stop — a `Stop` hook younger than the delay never
   * borrows a row another kind raised. Otherwise the oldest kind of age, with
   * the ones of its kind beside it.
   */
  private describeHooks(state: ManagedSession, now: number): LiveHookNotice | null {
    const ofAge = (startedAt: number) => now - startedAt >= this.hookNoticeAfterMs;
    const oldestBy = new Map<string, RunningHook>();
    const counts = new Map<string, number>();
    for (const h of state.hooks.values()) {
      counts.set(h.kind, (counts.get(h.kind) ?? 0) + 1);
      const held = oldestBy.get(h.kind);
      if (!held || h.startedAt < held.startedAt) oldestBy.set(h.kind, h);
    }
    const stopKind = hookKind(STOP_HOOK_EVENT, null);
    const stop = oldestBy.get(stopKind);
    let shown: RunningHook | undefined = stop && ofAge(stop.startedAt) ? stop : undefined;
    if (!shown) {
      for (const h of oldestBy.values()) {
        if (h.kind === stopKind || !ofAge(h.startedAt)) continue;
        if (!shown || h.startedAt < shown.startedAt) shown = h;
      }
    }
    if (!shown) return null;
    const count = counts.get(shown.kind) ?? 0;
    const started = state.hookRuns.get(shown.kind) ?? count;
    // Named only while every hook of the run still runs and the settings
    // configure exactly that many: one a plugin or a policy added, or one an
    // `if` skipped, would make the counts differ.
    const configured = count === started && state.claudeDir !== null
      ? configuredHookCommands(hookSettingsSources(state.attempt.cwd, state.claudeDir), shown.event, shown.query)
      : null;
    const cancellable = shown.kind === stopKind;
    const waiting = cancellable ? state.messagesBehindStop : state.messagesBehindHooks;
    return {
      event: shown.event,
      ...(shown.query !== null && TOOL_HOOK_EVENTS.has(shown.event) ? { tool: shown.query } : {}),
      ...(configured !== null && configured.length > 0 && configured.length === started ? { commands: configured } : {}),
      count,
      cancellable,
      messagesWaiting: waiting.length,
      waiting: [...waiting],
    };
  }

  /** Publishes the live notice under its one id, unless it says what it said last. */
  private publishHookNotice(sessionId: string, state: ManagedSession, hook: LiveHookNotice): void {
    state.hookNotice ??= `${sessionId}:${++this.seq}:0`;
    state.hookNoticeCancellable = hook.cancellable;
    const row = hookRunningNotice(state.hookNotice, hook);
    const shown = JSON.stringify(row);
    if (shown === state.hookNoticeShown) return;
    state.hookNoticeShown = shown;
    this.hub.publish(`session:${sessionId}`, { event: 'live_notice', message: row });
  }

  private takeHookNoticeDown(sessionId: string, state: ManagedSession): void {
    if (state.hookNotice === null) return;
    state.hookNotice = null;
    state.hookNoticeShown = null;
    state.hookNoticeCancellable = false;
    this.hub.publish(`session:${sessionId}`, { event: 'live_notice', message: null });
  }

  /** Forgets the running Stop hooks, and the row moves on to whatever else runs, or goes. */
  private endStopHooks(sessionId: string, state: ManagedSession): void {
    for (const id of state.stopHooks) state.hooks.delete(id);
    state.stopHooks.clear();
    state.messageBehindStopHooks = null;
    state.messagesBehindStop = [];
    this.refreshHookNotice(sessionId, state);
  }

  /** Forgets every running hook, Stop or not, and takes their notice down. */
  private endHooks(sessionId: string, state: ManagedSession): void {
    state.hooks.clear();
    this.endStopHooks(sessionId, state);
  }

  /**
   * The hooks ended, on their own or cancelled: `endStopHooks`, with the
   * message waiting behind them handed to the turn's end
   * (`promptBehindStopHook`), so the `result` that follows starts its turn
   * rather than ending one.
   */
  private letStopHooksGo(sessionId: string, state: ManagedSession): void {
    if (state.messageBehindStopHooks !== null && state.promptBehindStopHook === null) {
      state.promptBehindStopHook = state.messageBehindStopHooks;
    }
    this.endStopHooks(sessionId, state);
  }

  private clearStopHookCancelTimer(state: ManagedSession): void {
    if (state.stopHookCancelTimer) clearTimeout(state.stopHookCancelTimer);
    state.stopHookCancelTimer = null;
  }

  /**
   * The main loop has finished its answer and only its `Stop` hooks run: no
   * call waits for a result, nothing streams, nothing is parked. A message
   * now waits for the hooks to end, as in the CLI.
   */
  private onlyStopHooksRun(s: ManagedSession): boolean {
    return (
      s.stopHooks.size > 0 && !s.turnEnded && s.openToolUses.size === 0 && s.decision === null && s.viewWait === null &&
      !(s.stream && !s.stream.stopped) && s.compacting === null
    );
  }

  /** Keeps `openToolUses` in step with one main-loop frame. */
  private noteOpenToolUses(state: ManagedSession, msg: any): void {
    const content = msg.message?.content;
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (msg.type === 'assistant' && block?.type === 'tool_use' && typeof block.id === 'string') {
        state.openToolUses.add(block.id);
      } else if (msg.type === 'user' && block?.type === 'tool_result') {
        state.openToolUses.delete(block.tool_use_id);
      }
    }
  }

  /** The CLI refused the session's truncating resume; tells whoever holds it, once. */
  private refuseRewind(state: ManagedSession, message: string): void {
    const rewind = state.rewind;
    state.rewind = null;
    state.rewindRefused = true;
    if (!rewind) return;
    try {
      rewind.refused(message);
    } catch (err) {
      console.warn('orbital: failed to record a refused rewind:', err);
    }
  }

  /**
   * The CLI's `system/status` messages, of which only a compaction's two
   * edges mean anything here (spec 2026-09-28-context-compaction-design §
   * Live state). `requesting`, and a bare `null` with no `compact_result`,
   * are ignored.
   */
  private onCompactionStatus(sessionId: string, state: ManagedSession, msg: any): void {
    if (msg.status === 'compacting') {
      if (state.compacting) return;
      state.compacting = {
        startedAt: Date.now(),
        trigger: compactTriggerOf(state.turnPrompt),
        preTokens: this.readContextUsed?.(sessionId) ?? null,
      };
      state.measuredCompactionMs = null;
      this.onCompaction?.(sessionId, { type: 'started' });
      return;
    }
    const result = msg.compact_result;
    if (result !== 'success' && result !== 'failed') return;
    const started = state.compacting;
    state.compacting = null;
    const measuredMs = started ? Date.now() - started.startedAt : null;
    if (result === 'success') {
      // Kept for the boundary that follows, in case it carries no duration.
      state.measuredCompactionMs = measuredMs;
      this.onCompaction?.(sessionId, { type: 'succeeded' });
      return;
    }
    const error = typeof msg.compact_error === 'string' && msg.compact_error.trim() ? msg.compact_error : null;
    const failure: CompactionFailureRecord = {
      id: `compaction:${randomUUID()}`,
      at: Date.now(),
      error,
      preTokens: started ? started.preTokens : (this.readContextUsed?.(sessionId) ?? null),
      // A failure reports no trigger, so it is Orbital's own attribution.
      trigger: started?.trigger ?? compactTriggerOf(state.turnPrompt),
      durationMs: measuredMs,
    };
    this.hub.publish(`session:${sessionId}`, { event: 'message', message: failureMessage(failure) });
    this.onCompaction?.(sessionId, { type: 'failed', failure });
  }

  /** Publishes the compaction mark waiting for its summary, if any. */
  private publishHeldCompaction(sessionId: string, state: ManagedSession): void {
    const held = state.heldCompaction;
    if (!held) return;
    state.heldCompaction = null;
    this.hub.publish(`session:${sessionId}`, { event: 'message', message: held });
  }

  /**
   * Plays a compaction through `handle()` with fake SDK messages, for the dev
   * route (spec 2026-09-28-context-compaction-design § Dev simulation).
   * Nothing reaches the CLI: the messages go where the CLI's own would, and
   * nowhere else. `false` when this Runner does not hold the session.
   */
  simulateCompaction(sessionId: string, outcome: SimulatedCompactionOutcome, seconds: number): boolean {
    const state = this.sessions.get(sessionId);
    if (!state) return false;
    const feed = (msg: Record<string, unknown>) =>
      this.handle(sessionId, state, { session_id: sessionId, uuid: randomUUID(), ...msg });
    void (async () => {
      await feed({ type: 'system', subtype: 'status', status: 'compacting' });
      const trigger = state.compacting?.trigger ?? 'auto';
      const preTokens = state.compacting?.preTokens ?? SIMULATED_PRE_TOKENS;
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, seconds) * 1000).unref?.());
      if (outcome === 'failed' || outcome === 'failed_no_error') {
        await feed({
          type: 'system', subtype: 'status', status: null, compact_result: 'failed',
          ...(outcome === 'failed' ? { compact_error: SIMULATED_COMPACT_ERROR } : {}),
        });
        return;
      }
      await feed({ type: 'system', subtype: 'status', status: null, compact_result: 'success' });
      // `success_no_post_tokens` also drops the duration, so the measured
      // fallback is exercised too.
      const full = outcome === 'success';
      await feed({
        type: 'system', subtype: 'compact_boundary',
        compact_metadata: {
          trigger,
          pre_tokens: preTokens,
          ...(full ? { post_tokens: Math.round(preTokens * 0.12), duration_ms: Math.round(seconds * 1000) } : {}),
        },
      });
      await feed({
        type: 'user', parent_tool_use_id: null, isSynthetic: true,
        message: { role: 'user', content: SIMULATED_SUMMARY },
      });
    })();
    return true;
  }

  /**
   * The compaction running in this session right now, or `null` — for every
   * session this Runner does not hold, too. In memory only.
   */
  compacting(sessionId: string): CompactingState | null {
    const c = this.sessions.get(sessionId)?.compacting;
    return c ? { startedAt: c.startedAt, trigger: c.trigger } : null;
  }

  /** The last compaction this Runner saw succeed in the session, or `null`. */
  lastCompacted(sessionId: string): LastCompacted | null {
    return this.sessions.get(sessionId)?.lastCompacted ?? null;
  }

  /**
   * Folds one Messages API stream event into its loop's stream state — the
   * main loop's when `agent` is `null`, otherwise that subagent's — and
   * publishes the text it carries as coalesced `delta` events
   * (spec: 2026-09-24-streaming-output-design § 3).
   */
  private onStreamEvent(sessionId: string, state: ManagedSession, event: any, agent: string | null): void {
    if (event.type === 'message_start') {
      // A new message: whatever the last one left unclaimed is stale now.
      this.flushStream(sessionId, state, agent);
      const model = typeof event.message?.model === 'string' ? event.message.model : undefined;
      const fresh: StreamState = {
        messageId: typeof event.message?.id === 'string' ? event.message.id : '',
        model,
        rows: new Map(),
        pending: new Map(),
        flushTimer: null,
        stopped: false,
      };
      if (agent !== null) {
        state.agentStreams.set(agent, fresh);
        return;
      }
      state.stream = fresh;
      // The first frame of a turn, ahead of any complete message — the same
      // edge the assistant/user branch of `pump()` marks, moved earlier. A
      // subagent's message is not this edge, as its complete frames are not.
      const began = state.turnEnded === true;
      state.turnEnded = false;
      this.settleStatus(sessionId);
      if (began) this.onTurnBoundary?.(sessionId, false);
      return;
    }
    const stream = this.streamOf(state, agent);
    if (!stream) return;
    if (event.type === 'content_block_start') {
      const kind = event.content_block?.type;
      if (kind !== 'text' && kind !== 'thinking') return;
      const index = Number(event.index);
      stream.rows.set(index, {
        id: `${sessionId}:${++this.seq}:${index}`,
        role: kind === 'text' ? 'assistant' : 'thinking',
        text: '',
      });
      return;
    }
    if (event.type === 'content_block_delta') {
      const index = Number(event.index);
      const row = stream.rows.get(index);
      if (!row) return;
      const delta = event.delta;
      const text =
        delta?.type === 'text_delta' && typeof delta.text === 'string' ? delta.text
        : delta?.type === 'thinking_delta' && typeof delta.thinking === 'string' ? delta.thinking
        : '';
      if (!text) return;
      const pending = stream.pending.get(index);
      if (pending) pending.text += text;
      else stream.pending.set(index, { offset: row.text.length, text });
      row.text += text;
      if (!stream.flushTimer) {
        const timer = setTimeout(() => {
          stream.flushTimer = null;
          this.flushStream(sessionId, state, agent);
        }, STREAM_FLUSH_MS);
        (timer as unknown as { unref?: () => void }).unref?.();
        stream.flushTimer = timer;
      }
      return;
    }
    if (event.type === 'content_block_stop') {
      this.flushStream(sessionId, state, agent);
      return;
    }
    if (event.type === 'message_stop') {
      this.flushStream(sessionId, state, agent);
      stream.stopped = true;
      // The complete blocks may all have landed already; if not, the last of
      // them drops the entry in `pump()`.
      if (agent !== null && stream.rows.size === 0) state.agentStreams.delete(agent);
    }
  }

  /** The stream state of the main loop (`agent` null) or of one subagent. */
  private streamOf(state: ManagedSession, agent: string | null): StreamState | null {
    return agent === null ? state.stream : (state.agentStreams.get(agent) ?? null);
  }

  /**
   * Publishes every row's pending text as one `delta` each, and clears it. A
   * subagent's go to its own topic and carry the buffer's `droppedCount`, as
   * its `message` events do, so a panel learns of an overflow from either.
   */
  /**
   * Keeps what the background task tracker needs from one frame: each
   * `Bash`/`Monitor` call, and the output path its `tool_result` names. The
   * assistant frame with the call precedes the `task_started` it causes; the
   * result usually follows it, so a path found here is also handed on.
   */
  private noteNestedAgentCalls(state: ManagedSession, msg: any, parent: string): void {
    if (msg.type !== 'assistant') return;
    const content = msg.message?.content;
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (block?.type === 'tool_use' && SUBAGENT_TOOLS.has(block.name) && typeof block.id === 'string') {
        state.agentParents.set(block.id, parent);
      }
    }
  }

  /**
   * The main-chain `Agent` call a subagent's prompt belongs to, or null when
   * the agent's `task_started` was never seen. A nested agent is walked up to
   * the outermost call: that is the only `Agent` run the main chain times.
   */
  private dispatchingAgentCall(state: ManagedSession, agentId: string): string | null {
    let call = state.agentCalls.get(agentId);
    if (call === undefined) return null;
    // Bounded by the map's size, so a cycle a malformed stream could build
    // cannot hang the settle.
    for (let hops = 0; hops < state.agentParents.size; hops++) {
      const parent = state.agentParents.get(call);
      if (parent === undefined) break;
      call = parent;
    }
    return call;
  }

  private noteLaunchingCalls(sessionId: string, state: ManagedSession, msg: any): void {
    const content = msg.message?.content;
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (block?.type === 'tool_use' && TASK_LAUNCHING_TOOLS.has(block.name) && typeof block.id === 'string') {
        const input = block.input && typeof block.input === 'object' ? (block.input as Record<string, unknown>) : {};
        state.launchingCalls.set(block.id, { name: block.name, input });
        if (state.launchingCalls.size > MAX_LAUNCHING_CALLS) {
          state.launchingCalls.delete(state.launchingCalls.keys().next().value!);
        }
      } else if (block?.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        const call = state.launchingCalls.get(block.tool_use_id);
        if (!call || call.outputPath) continue;
        const path = OUTPUT_PATH_IN_RESULT.exec(toolResultText(block.content))?.[1];
        if (!path) continue;
        call.outputPath = path;
        this.onTaskOutputPath?.(sessionId, block.tool_use_id, path);
      }
    }
  }

  private flushStream(sessionId: string, state: ManagedSession, agent: string | null = null): void {
    const stream = this.streamOf(state, agent);
    if (!stream) return;
    if (stream.flushTimer) {
      clearTimeout(stream.flushTimer);
      stream.flushTimer = null;
    }
    if (stream.pending.size === 0) return;
    const topic = agent === null ? `session:${sessionId}` : `subagent:${sessionId}:${agent}`;
    const dropped =
      agent === null ? {} : { droppedCount: this.subagentTranscripts?.get(sessionId, agent)?.droppedCount ?? 0 };
    for (const [index, pending] of stream.pending) {
      const row = stream.rows.get(index);
      if (!row) continue;
      this.hub.publish(topic, {
        event: 'delta',
        id: row.id,
        role: row.role,
        offset: pending.offset,
        text: pending.text,
        ...(stream.model ? { model: stream.model } : {}),
        ...dropped,
      });
    }
    stream.pending.clear();
  }

  /**
   * The id resolver a complete assistant frame converts with: a `text` or
   * `thinking` block whose text equals an unclaimed row of the frame's own
   * loop's stream takes that row's id, and the row leaves the stream. Text
   * equality rather than block order — the deltas concatenate to the final
   * text exactly, and one frame per block is the SDK's habit, not its
   * contract (adr: streamed-text-rides-as-offset-deltas-on-the-rows-id).
   */
  private streamedIdFor(
    stream: StreamState | null | undefined,
    msg: any,
  ): ((block: { type: 'text' | 'thinking'; text: string }) => string | undefined) | undefined {
    if (!stream || msg.type !== 'assistant' || msg.message?.id !== stream.messageId) return undefined;
    return (block) => {
      const role = block.type === 'text' ? 'assistant' : 'thinking';
      for (const [index, row] of stream.rows) {
        if (row.role === role && row.text === block.text) {
          stream.rows.delete(index);
          return row.id;
        }
      }
      return undefined;
    };
  }

  /**
   * How full this session's window is at the end of a turn, or `null` when
   * nothing could measure it.
   *
   * Two sources, best first:
   *
   * 1. `get_context_usage`, where the CLI counts what it will send next —
   *    system prompt, tool schemas, memory files, messages — and answers
   *    with the total. A measurement, and the same number `/context` prints.
   * 2. The turn's last main-loop API call, reconstructed from its billed
   *    `usage`. One request behind the truth (it misses whatever the turn's
   *    final assistant message added), and blind to anything the CLI would
   *    trim before the next send, but close and always available.
   *
   * The control request is bounded rather than simply awaited: it travels the
   * same stdio channel `pump()` is draining, and a CLI that never answers it
   * — an old one, a wedged one — would otherwise stall the session's whole
   * message stream behind a number that is decoration. Past the deadline the
   * fallback answers and the late reply, if it ever comes, is dropped.
   *
   * Consumes `lastCall` either way: each turn measures itself, and a turn
   * with nothing to measure must stay silent rather than re-report the
   * previous turn's figure as if it were new.
   */
  private async contextUsed(sessionId: string): Promise<number | null> {
    const s = this.sessions.get(sessionId);
    const fallback = s?.lastCall ?? null;
    if (s) s.lastCall = null;
    const ask = s?.generator?.getContextUsage;
    if (!ask) return fallback;
    try {
      const answer = await Promise.race([
        ask.call(s.generator, { detail: 'summary' }),
        new Promise((resolve) => setTimeout(() => resolve(null), CONTEXT_USAGE_TIMEOUT_MS).unref?.()),
      ]);
      return contextUsedFromContextUsage(answer) ?? fallback;
    } catch {
      // A CLI too old for the control request answers by refusing it. Not
      // worth a log line every turn — the fallback is a good number.
      return fallback;
    }
  }

  private enqueue(sessionId: string, msg: InputMessage): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    const waiter = s.queue.shift();
    if (waiter) waiter(msg);
    else s.pending.push(msg);
  }

  /**
   * The SDK's `canUseTool`: what the CLI blocks on while it waits for a
   * human. An unsettled promise blocks the tool forever — the SDK gives it no
   * park deadline — so every path out of here settles exactly once.
   *
   * Three kinds ride one envelope (`decisionKindFor`): the question card, the
   * permission prompt, and the plan approval. Only the surface the browser
   * draws differs; the parking, the hub events, the `needs_input` status and
   * the settle-exactly-once guarantee are the same machinery for all three.
   */
  private decide(
    sessionId: string,
    toolName: string,
    input: Record<string, unknown>,
    opts: Parameters<CanUseTool>[2],
  ): Promise<PermissionResult> {
    const s = this.sessions.get(sessionId);
    if (!s) {
      return Promise.resolve({ behavior: 'deny', message: `session ${sessionId} is not active` });
    }
    const kind = decisionKindFor(toolName);
    // A question from inside a subagent (`agentID` set) is refused, not
    // parked: the only surface that shows it is the read-only subagent panel,
    // so a card for it would be a promise nobody can keep — and parking it
    // would also supersede whatever the parent itself is waiting on. A
    // subagent's permission ask is unaffected: the parent's card answers it
    // (adr: a-subagents-question-is-refused-not-relayed).
    if (kind === 'question' && typeof opts.agentID === 'string' && opts.agentID !== '') {
      return Promise.resolve({ behavior: 'deny', message: SUBAGENT_QUESTION_REFUSAL });
    }
    // `bypassPermissions` is the user saying "do not ask me". The CLI normally
    // honours that before the callback is reached, but a rule or a safety
    // check can still route one here — and a session launched to run
    // unattended must not stop on a card nobody is watching for. Questions and
    // plan approvals are not permission prompts and are unaffected: the model
    // asked the human something, and no mode answers that on their behalf.
    if (kind === 'permission' && s.attempt.permissionMode === 'bypassPermissions') {
      return Promise.resolve({ behavior: 'allow' });
    }
    if (kind === 'permission' && this.autoAllow?.(sessionId, toolName, input) === true) {
      return Promise.resolve({ behavior: 'allow' });
    }
    // Defensive: the model is blocked on the first ask, so a second cannot
    // normally arrive. If one does, the older promise is settled rather than
    // dropped — an overwritten resolver is a permanently blocked tool. A
    // waiting view is not superseded: it keeps its own slot behind this ask.
    this.settleSlot(sessionId, 'decision', {
      behavior: 'deny',
      message: 'Superseded by a newer request.',
    });
    const pending: PendingDecision = {
      id: opts.toolUseID, kind, input, createdAt: Date.now(),
      // The bridge's prompt copy, only where there is a surface that draws
      // it. A question card names its own tool and writes its own headline
      // out of the questions, so none of this would reach the browser — and
      // an envelope carrying fields nothing reads is one more thing that can
      // drift. Each field travels only when the CLI actually sent it: an
      // older CLI sends none, and an absent field says "none" more honestly
      // than an empty string the browser would then have to test for.
      ...(kind === 'question'
        ? {}
        : {
            toolName,
            ...(typeof opts.title === 'string' ? { title: opts.title } : {}),
            ...(typeof opts.displayName === 'string' ? { displayName: opts.displayName } : {}),
            // A background shell's `[wait]`/`[keep]` is said to Orbital, not to the user.
            ...(typeof opts.description === 'string' ? { description: withoutIntentMarker(opts.description) } : {}),
            ...(opts.defaultToNo === true ? { defaultToNo: true } : {}),
          }),
    };
    return new Promise<PermissionResult>((resolve) => {
      // Already aborted: `addEventListener` would never fire, and parking a
      // decision nothing will ever answer is worse than denying it now.
      if (opts.signal.aborted) {
        resolve({ behavior: 'deny', message: 'The request was aborted.' });
        return;
      }
      const onAbort = () =>
        this.settleDecision(sessionId, { behavior: 'deny', message: 'The request was aborted.' });
      opts.signal.addEventListener('abort', onAbort, { once: true });
      s.decision = {
        pending,
        settle: (result) => {
          opts.signal.removeEventListener('abort', onAbort);
          if (kind === 'permission') this.reportPermissionWait(sessionId, s, pending, toolName, opts.agentID, result);
          resolve(result);
        },
        review: null,
      };
      this.hub.publish(`session:${sessionId}`, { event: 'decision_pending', decision: pending });
      this.onDecision?.(sessionId);
      // No sleep timer is armed for this: a parked decision has no deadline,
      // mirroring the SDK, whose `canUseTool` promise has none either.
      this.setStatus(sessionId, 'needs_input');
      // AFTER the park, and only after: the browser's card is what owns this
      // decision, and the editor is offered as a second way to answer the
      // same one. Nothing below can stop the card from appearing, and
      // nothing here is awaited.
      this.offerReview(sessionId, pending, toolName, input);
    });
  }

  /**
   * Shows a parked edit in the editor as a diff, when there is an editor to
   * show it in (spec 2026-09-23-ide-bridge-design § Talking back to the
   * editor).
   *
   * Strictly additive. The browser card is already published by the time
   * this runs; a session with no editor, an extension without `openDiff`, or
   * an ask that is not an edit simply never opens a tab, and every one of
   * those is the behaviour Orbital has today.
   */
  private offerReview(
    sessionId: string,
    pending: PendingDecision,
    toolName: string,
    input: Record<string, unknown>,
  ): void {
    const ide = this.ide;
    const s = this.sessions.get(sessionId);
    // Only an ordinary permission ask. A question is the model asking the
    // human something and a plan is not a file, so neither is a diff.
    if (!ide || !s || pending.kind !== 'permission') return;
    const cwd = s.attempt.cwd;
    if (!ide.offers(cwd, toolName, input)) return;

    const controller = new AbortController();
    // Re-read rather than closing over `s.decision`: a settle may already
    // have happened between the park and here, in which case there is
    // nothing to attach the review to and nothing to open.
    const parked = s.decision;
    if (!parked || parked.pending.id !== pending.id) return;
    parked.review = controller;

    void ide
      .review({ cwd, toolName, input, decisionId: pending.id, signal: controller.signal })
      .then((verdict) => {
        // Null is no verdict at all — an editor that quit, a tab closed
        // without an answer, a call that failed, or this review being
        // abandoned because the browser got there first. In every one of
        // them the decision is left exactly as it was found.
        if (verdict) this.answerFromEditor(sessionId, pending.id, verdict);
      })
      .catch(() => {
        // Nothing about the editor may fail a session. A review that throws
        // is a review that did not happen.
      });
  }

  /**
   * The editor's verdict on a decision it was shown — the second route in.
   *
   * It settles through `settleDecision` like every other route, and it
   * refuses everything that route already refuses: a session this process
   * does not run, a decision that is no longer parked, and — the guard this
   * route adds — a decision that is parked but is *not the one this review
   * was opened for*. Without that last check a late verdict could answer the
   * NEXT ask, which is the one way two routes could ever settle one decision
   * wrongly.
   */
  private answerFromEditor(
    sessionId: string,
    decisionId: string,
    verdict: IdeReviewVerdict,
  ): boolean {
    const s = this.sessions.get(sessionId);
    const parked = s?.decision;
    if (!s || !parked || parked.pending.id !== decisionId) return false;
    if (parked.pending.kind !== 'permission') return false;
    if (!verdict.approved) {
      this.settleDecision(sessionId, {
        behavior: 'deny',
        message: verdict.message || DENIED_MESSAGE,
        decisionClassification: 'user_reject',
      });
    } else {
      this.settleDecision(sessionId, {
        behavior: 'allow',
        // Present only for a hand-edit in the diff tab. A plain approval
        // carries none, exactly as the browser's does: approving a tool must
        // not rewrite what it was asked to do.
        ...(verdict.updatedInput ? { updatedInput: verdict.updatedInput } : {}),
        decisionClassification: 'user_temporary',
      });
    }
    this.resumeAfterAnswer(sessionId);
    return true;
  }

  /**
   * Hands a settled permission prompt to `onPermissionWait`. A user's refusal
   * carries `user_reject` on every route that has one; any other deny is the
   * prompt being cut short — an abort, an interrupt, the session ending.
   */
  private reportPermissionWait(
    sessionId: string,
    s: ManagedSession,
    pending: PendingDecision,
    toolName: string,
    agentId: string | undefined,
    result: PermissionResult,
  ): void {
    if (!this.onPermissionWait) return;
    const outcome =
      result.behavior === 'allow'
        ? 'allowed'
        : result.decisionClassification === 'user_reject'
          ? 'denied'
          : 'aborted';
    try {
      this.onPermissionWait(sessionId, {
        toolUseId: pending.id,
        agentToolUseId: agentId ? this.dispatchingAgentCall(s, agentId) : null,
        toolName,
        shownAt: pending.createdAt,
        answeredAt: Date.now(),
        outcome,
      });
    } catch (err) {
      // A stats row is not worth a blocked tool: the settle goes ahead.
      console.warn(`orbital: failed to record a permission wait for ${sessionId}:`, err);
    }
  }

  /**
   * Settles this session's parked decision, if it has one, and tells every
   * client so their cards lock. `false` when there was nothing parked, which
   * is what makes calling this from every exit path harmless.
   */
  private settleDecision(sessionId: string, result: PermissionResult): boolean {
    if (!this.settleSlot(sessionId, 'decision', result)) return false;
    // A view still waiting behind it is what every client shows again.
    const view = this.sessions.get(sessionId)?.viewWait;
    if (view) this.hub.publish(`session:${sessionId}`, { event: 'decision_pending', decision: view.pending });
    return true;
  }

  /** Settles this session's waiting view, if it has one, as `settleDecision` does a decision. */
  private settleView(sessionId: string, result: PermissionResult): boolean {
    return this.settleSlot(sessionId, 'viewWait', result);
  }

  /** Settles both: what an interrupt, a stop or the session's end does to whatever is parked. */
  private settleParked(sessionId: string, result: PermissionResult): void {
    // The view first, so the decision's settle finds no view to show again.
    this.settleView(sessionId, result);
    this.settleDecision(sessionId, result);
  }

  private settleSlot(sessionId: string, slot: 'decision' | 'viewWait', result: PermissionResult): boolean {
    const s = this.sessions.get(sessionId);
    const parked = s?.[slot];
    if (!s || !parked) return false;
    // Cleared before the resolve, so a settle path that re-enters here
    // (abort racing an answer) finds nothing left to settle.
    s[slot] = null;
    // The editor's copy of this ask goes with it, whichever route won. The
    // abort drops the diff tab as well, so no editor is left holding a
    // review of something already decided — and the abandoned `openDiff`
    // answers null, which `answerFromEditor` would refuse anyway.
    parked.review?.abort();
    parked.settle(result);
    // A question's answers ride along, so every client shows the card
    // answered at once — not only the one that sent them, and before the
    // tool_result is written.
    const answers =
      parked.pending.kind === 'question' && result.behavior === 'allow'
        ? questionAnswersOf(result.updatedInput)
        : undefined;
    // A view's outcome rides along the same way: every client shows the view
    // sent, answered or cancelled before the tool_result is written.
    // Cut to what a client shows, so the event fits a relay frame whatever was typed.
    const view = parked.pending.kind === 'view' ? echoViewResult(viewResultOf(viewIdOfPending(parked.pending), result)) : undefined;
    this.hub.publish(`session:${sessionId}`, {
      event: 'decision_resolved',
      decisionId: parked.pending.id,
      ...(answers ? { answers } : {}),
      ...(view ? { view } : {}),
    });
    this.onDecision?.(sessionId);
    return true;
  }

  /**
   * The status once an answer has freed the CLI: `working`, unless a view
   * still waits on the user behind the decision just answered.
   */
  private resumeAfterAnswer(sessionId: string): void {
    this.setStatus(sessionId, this.sessions.get(sessionId)?.viewWait ? 'needs_input' : 'working');
  }

  /**
   * Parks a generated view that waits on the user (spec
   * 2026-11-18-generated-views-design § The bridge): parked as `decide()`
   * parks — `decision_pending` on the hub, `needs_input`, no deadline — so
   * the map, the snapshot and the notification treat it as a question, but
   * in its own slot (`viewWait`): a decision parked before or after it is
   * shown first, and neither cancels the other. Its id is the call's
   * tool_use id.
   * The decision carries the view's id and title only, never its page: the
   * snapshot carries `input`.
   *
   * Settles with what the page sent (`answerDecision` with `{value}`), with
   * the composer's text (`send`, once no decision is parked in front of it),
   * or cancelled — interrupted, ended, a newer waiting view, `signal`
   * aborted, or the session not running here at all.
   */
  parkView(
    sessionId: string,
    toolUseId: string,
    view: { viewId: string; title: string },
    signal?: AbortSignal,
  ): Promise<ViewResult> {
    const s = this.sessions.get(sessionId);
    if (!s) return Promise.resolve({ viewId: view.viewId, outcome: 'cancelled', reason: 'The session is not running.' });
    // An older waiting view is settled, never dropped (the tool refuses a
    // second one before it gets here). A decision parked meanwhile stays.
    this.settleView(sessionId, { behavior: 'deny', message: 'Superseded by a newer request.' });
    const pending: PendingDecision = {
      id: toolUseId,
      kind: 'view',
      input: { viewId: view.viewId, title: view.title },
      createdAt: Date.now(),
      toolName: VIEW_TOOL,
      // The view's own name: every client builds its sentence around it.
      title: view.title,
    };
    return new Promise<ViewResult>((resolve) => {
      if (signal?.aborted) {
        resolve({ viewId: view.viewId, outcome: 'cancelled', reason: 'The request was aborted.' });
        return;
      }
      const onAbort = () => this.settleView(sessionId, { behavior: 'deny', message: 'The request was aborted.' });
      signal?.addEventListener('abort', onAbort, { once: true });
      s.viewWait = {
        pending,
        settle: (result) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(viewResultOf(view.viewId, result));
        },
        review: null,
      };
      // Behind a decision already parked, it is shown once that settles.
      if (!s.decision) this.hub.publish(`session:${sessionId}`, { event: 'decision_pending', decision: pending });
      this.onDecision?.(sessionId);
      this.setStatus(sessionId, 'needs_input');
    });
  }

  /**
   * The decision this session is blocked on, or `null` — including for every
   * session this process does not run, whose questions died with it. It is on
   * the session snapshot so a page reload recovers the question. A parked
   * decision comes before a waiting view, which is shown once it settles.
   */
  pendingDecision(sessionId: string): PendingDecision | null {
    const s = this.sessions.get(sessionId);
    return s?.decision?.pending ?? s?.viewWait?.pending ?? null;
  }

  /** The generated view this session waits on, or `null`, whether or not a decision is parked in front of it. */
  waitingView(sessionId: string): PendingDecision | null {
    return this.sessions.get(sessionId)?.viewWait?.pending ?? null;
  }

  /**
   * Answers the parked decision and unblocks the tool. `false` for every case
   * the route reports as 404: a session it does not run, and an id that is not
   * the parked one — a decision already settled among them, which is how the
   * loser of two open windows finds out. Also `false` when the payload does
   * not fit the parked decision's `kind`, which is a 400 rather than a 404 and
   * is why the route checks the shape itself before calling.
   *
   * A question's `answers` are taken as given: the route checks there is one
   * per question, nothing checks what they say. A verdict's `message` reaches
   * the model verbatim as the tool's refusal.
   */
  answerDecision(sessionId: string, decisionId: string, answer: DecisionAnswer): boolean {
    const s = this.sessions.get(sessionId);
    if (!s) return false;
    // A waiting view is answered by its own id even while a decision is
    // parked in front of it.
    if (s.viewWait?.pending.id === decisionId && s.decision?.pending.id !== decisionId) {
      return this.answerView(sessionId, answer);
    }
    const parked = s.decision;
    if (!parked || parked.pending.id !== decisionId) return false;
    const { kind, input } = parked.pending;

    if (kind === 'question') {
      if (isDecisionVerdict(answer)) return false;
      this.settleDecision(sessionId, {
        behavior: 'allow',
        // A map that happens to hold one `value` key is still a map of answers here.
        updatedInput: { ...input, answers: answer },
      });
      this.resumeAfterAnswer(sessionId);
      return true;
    }

    if (!isDecisionVerdict(answer)) return false;
    if (!answer.approved) {
      this.settleDecision(sessionId, {
        behavior: 'deny',
        message: answer.message?.trim() || DENIED_MESSAGE,
        // Telemetry only, but the SDK asks hosts that actually prompt a human
        // to say so rather than let the CLI infer it.
        decisionClassification: 'user_reject',
      });
      // A refused tool does not end the turn: the model reads the refusal as
      // this tool's result and carries on with whatever it does instead.
      this.resumeAfterAnswer(sessionId);
      return true;
    }
    // Before the settle, deliberately. Both the control request and the
    // permission answer travel the CLI's stdin, and stdin is ordered, so
    // firing it first is what puts the new mode in place before the tools the
    // approved plan calls for. Nothing is awaited — the browser's POST is
    // answered by the park being over, not by the CLI acknowledging a mode.
    if (kind === 'plan') this.leavePlanMode(sessionId);
    this.settleDecision(sessionId, {
      behavior: 'allow',
      decisionClassification: 'user_temporary',
    });
    this.resumeAfterAnswer(sessionId);
    return true;
  }

  /**
   * Answers the waiting view: what the page sent becomes the tool's result.
   * A refusal with words in it is a phone from before views (0.26.1 and
   * older) that drew the view as a permission card: its reason, typed or
   * picked, answers the view in words, as the composer's text does. A bare
   * refusal (the view closed) cancels the wait.
   */
  private answerView(sessionId: string, answer: DecisionAnswer): boolean {
    if (isViewValue(answer)) {
      this.settleView(sessionId, { behavior: 'allow', updatedInput: { [VIEW_VALUE_KEY]: answer.value } });
    } else if (isDecisionVerdict(answer) && !answer.approved) {
      const words = answer.message?.trim();
      this.settleView(
        sessionId,
        words
          ? { behavior: 'allow', updatedInput: { [VIEW_TYPED_KEY]: answer.message } }
          : { behavior: 'deny', message: 'The user closed the view without sending anything.' },
      );
    } else {
      return false;
    }
    this.resumeAfterAnswer(sessionId);
    return true;
  }

  /**
   * Takes an approved session out of plan mode.
   *
   * Approving `ExitPlanMode` is the one approval that is not only about the
   * tool in front of it: the tool's own result is a formality, and what the
   * user actually said yes to is the session being allowed to act. Without
   * the control request the CLI stays read-only and the approved plan cannot
   * run a single step of itself — which is the dead end this whole change
   * exists to open.
   *
   * A CLI too old to answer the request (or one that rejects it) leaves the
   * session where it was: still in plan mode, still read-only. Degraded, but
   * never less safe than what the user chose at launch.
   *
   * Only a session actually IN plan mode moves. A model that calls the tool
   * from some other mode is asking for nothing, and quietly rewriting a
   * session's mode on the back of it would be a downgrade the user never
   * asked for.
   */
  private leavePlanMode(sessionId: string): void {
    const s = this.sessions.get(sessionId);
    if (!s || s.attempt.permissionMode !== 'plan') return;
    void s.generator?.setPermissionMode?.(APPROVED_PLAN_MODE)?.catch(() => {});
    s.attempt.permissionMode = APPROVED_PLAN_MODE;
    this.onPermissionMode?.(sessionId, APPROVED_PLAN_MODE);
  }

  /**
   * Sends one turn, or settles the parked decision with it. Returns the uuid
   * the turn's entry is written under — a rewind names the turn by it before
   * the file is read again — and null when no turn was started.
   */
  send(sessionId: string, text: string, attachments?: string[]): string | null {
    const s = this.sessions.get(sessionId);
    if (!s) throw new Error(`session ${sessionId} is not active`);
    // Composer text settles a parked decision instead of starting a turn: the
    // CLI asked, so the text it gets back belongs to the ask, which is what
    // the typing meant. What it MEANS depends on the kind, and the two must
    // not be confused — a question's text is an answer merged into the tool's
    // input, and merging an `answers` key into a Bash call would both corrupt
    // the command and approve it.
    //
    // Attachments have nowhere to go on either path. A decision parked in
    // front of a waiting view takes the text first.
    const parked = s.decision ?? s.viewWait;
    if (parked && text) {
      if (parked.pending.kind === 'question') {
        // Every question gets the same text — the web client routes per
        // question before it ever posts here, and this is the fallback for
        // the race and for the API.
        const answers: Record<string, string> = {};
        for (const question of decisionQuestions(parked.pending.input)) answers[question] = text;
        this.settleDecision(sessionId, {
          behavior: 'allow',
          updatedInput: { ...parked.pending.input, answers },
        });
      } else if (parked.pending.kind === 'view') {
        // A waiting view is answered in words as a question is: the text
        // becomes the tool's result (spec 2026-11-18-generated-views-design
        // § The bridge).
        this.settleView(sessionId, { behavior: 'allow', updatedInput: { [VIEW_TYPED_KEY]: text } });
      } else {
        // The CLI's own "No, and tell Claude what to do differently". Typing
        // instead of clicking approve is a refusal with a reason in it, never
        // an approval — the one reading under which a stray keystroke cannot
        // authorise anything (spec § Answering).
        this.settleDecision(sessionId, {
          behavior: 'deny',
          message: text,
          decisionClassification: 'user_reject',
        });
      }
      // The settle resumes the turn the ask paused — same mark as the send
      // below.
      s.turnEnded = false;
      this.resumeAfterAnswer(sessionId);
      return null;
    }
    const uuid = randomUUID();
    const msg = this.userMessage(sessionId, text, attachments, uuid);
    // Nothing to say: leave the session exactly as it was. Flipping it to
    // `working` first would strand it there — no turn is running, so no
    // `result` is coming to move it back.
    if (!msg) return null;
    if (s.danglingCall === 'left') s.danglingCall = 'resetAtTurnEnd';
    // Null the handle, not just clear it — a cleared-but-retained handle is a
    // dangling reference to a timer that can never fire again.
    if (s.sleepTimer) clearTimeout(s.sleepTimer);
    s.sleepTimer = null;
    // A turn is starting, and this is the one place that knows it before the
    // stream does. Without the mark, a task event landing in the gap before
    // the CLI's first frame would run `settleStatus` against a session that
    // still looked finished and snap it back to `needs_input`.
    const behindStopHooks = this.onlyStopHooksRun(s);
    // Its own turn's result is then the one after the turn in flight.
    const inFlight = !s.turnEnded;
    // A turn is starting; the cancelled one's end is its `result`'s to make.
    this.clearStopHookCancelTimer(s);
    s.turnEnded = false;
    s.turnPrompt = text;
    this.setStatus(sessionId, 'working');
    this.enqueue(sessionId, msg);
    const sent = this.noteSentTurn(s, uuid, text, attachments, inFlight);
    // Held behind the turn in flight, it reaches every open client now, from
    // whichever path sent it — the control API's, a harness's, a limit
    // wait's — and not only once one reads the transcript again.
    if (inFlight) {
      this.hub.publish(`session:${sessionId}`, { event: 'message', message: { ...sent, id: `${SENT_TURN_PREFIX}${uuid}` } });
    }
    // The CLI holds it until the hooks end; the notice says it waits.
    if (behindStopHooks && s.messageBehindStopHooks === null) s.messageBehindStopHooks = text;
    if (inFlight && s.hooks.size > 0) {
      s.messagesBehindHooks.push(uuid);
      if (behindStopHooks) s.messagesBehindStop.push(uuid);
      this.refreshHookNotice(sessionId, s);
    }
    return uuid;
  }

  /**
   * The user's interrupt while only `Stop` hooks hold the turn open, and
   * have held it for `HOOK_NOTICE_AFTER_MS` (their notice, which offers
   * it, is up): it cancels the hooks, not an answer (spec
   * 2026-10-31-message-beats-stop-hook-design). The CLI answers with a
   * `cancelled` `hook_response`, its interrupt marker and the turn's
   * `result`; a message waiting behind the hooks then runs at once, and the
   * hooks run again at that turn's end, against the state it leaves.
   *
   * Not the rest of `interrupt()`: that hands the session to the user at
   * once and announces the turn's end, while here the answer is complete
   * and the `result` that follows ends the turn as any other — or, with a
   * message waiting, hands it over to that message
   * (`promptBehindStopHook`), which is no turn end to the callbacks.
   */
  private async cancelStopHooks(sessionId: string, s: ManagedSession): Promise<void> {
    // A second press while the first is on its way could stop the turn
    // that follows.
    if (s.stopHookCancelling) return;
    s.stopHookCancelling = true;
    const notice = s.hookNotice;
    const results = s.results;
    try {
      // Nothing changes before it went through: refused, the hooks run on
      // under their notice, and Cancel can be pressed again.
      await s.generator?.interrupt?.();
    } finally {
      s.stopHookCancelling = false;
    }
    if (this.sessions.get(sessionId) !== s) return;
    // The CLI's answer to it may already have let the hooks go.
    if (notice !== null && s.hookNotice === notice) {
      s.stopHookCancelled = true;
      this.letStopHooksGo(sessionId, s);
    }
    if (s.results !== results || s.promptBehindStopHook !== null || s.turnEnded) return;
    const timer = setTimeout(() => {
      s.stopHookCancelTimer = null;
      if (this.sessions.get(sessionId) !== s || s.results !== results || s.turnEnded) return;
      this.endCutTurn(sessionId, s);
    }, this.stopHookCancelResultMs);
    (timer as unknown as { unref?: () => void }).unref?.();
    s.stopHookCancelTimer = timer;
  }

  /**
   * The slash commands this session's CLI will actually honour, or `null` when
   * there is no live query to ask (an ended session, or one this process never
   * ran). The route treats `null` as its cue to answer from the filesystem
   * catalog alone — see spec 2026-09-20-composer-design § Server.
   *
   * Cached per session and thrown away with it. The cache is also *replaced*
   * whenever the CLI pushes a new list (`system/commands_changed` in
   * `pump()`), which is what keeps a skill discovered mid-session from needing
   * a re-ask.
   */
  async commands(sessionId: string): Promise<SessionCommand[] | null> {
    const s = this.sessions.get(sessionId);
    if (!s) return null;
    if (s.commands) return s.commands;
    const generator = s.generator;
    // A CLI too old to know the control request answers "unknown", not an error.
    if (!generator?.supportedCommands) return null;
    let raw: unknown[];
    try {
      raw = await generator.supportedCommands();
    } catch {
      return null;
    }
    if (!Array.isArray(raw)) return null;
    const shaped = shapeCommands(raw);
    // A push that landed while this request was in flight is newer than it, so
    // it keeps the cache; and the session may have ended in the meantime.
    const still = this.sessions.get(sessionId);
    if (still && !still.commands) still.commands = shaped;
    return still?.commands ?? shaped;
  }

  /**
   * `stopHookNotice` names the live notice whose Cancel was pressed: the
   * interrupt then cancels those hooks or, once that notice is down or names
   * hooks of another event, does nothing — by then it would stop whatever
   * runs next, the message that waited behind them, say. Only a `Stop`
   * hook's row offers Cancel; any other hook runs inside the turn, and
   * stopping it is the Stop button's (canvas `Feature - Stop hook` 1e).
   */
  async interrupt(sessionId: string, opts: { stopHookNotice?: string } = {}): Promise<void> {
    const running = this.sessions.get(sessionId);
    const hooksOnly = running !== undefined && running.hookNotice !== null && running.hookNoticeCancellable &&
      this.onlyStopHooksRun(running);
    if (opts.stopHookNotice !== undefined && (!hooksOnly || running?.hookNotice !== opts.stopHookNotice)) return;
    if (running && hooksOnly) {
      await this.cancelStopHooks(sessionId, running);
      return;
    }
    // Nothing is auto-answered on the user's behalf: an interrupted ask
    // is a denied one, and its card locks unanswered.
    this.settleParked(sessionId, { behavior: 'deny', message: 'The user interrupted.' });
    const s = this.sessions.get(sessionId);
    if (s) {
      // A Stop hook the user stopped reads as one (`stopHookCancelled`).
      if (s.stopHooks.size > 0) s.stopHookCancelled = true;
      this.endHooks(sessionId, s);
      s.promptBehindStopHook = null;
    }
    await s?.generator?.interrupt?.();
    if (s) {
      this.endCutTurn(sessionId, s);
    } else {
      this.setStatus(sessionId, 'needs_input');
      this.armSleepTimer(sessionId);
    }
  }

  /** Ends a turn an interrupt cut short, without waiting for a `result`. */
  private endCutTurn(sessionId: string, s: ManagedSession): void {
    // The turn the user cut short is over whatever the stream says next, so
    // the mark goes down here rather than waiting for a `result` that an
    // interrupt may never produce.
    s.turnEnded = true;
    // A call the interrupt cut off before its result stays on the client's
    // screen until the transcript is read again — see `danglingCall`.
    if (s.openToolUses.size > 0) {
      s.openToolUses.clear();
      s.danglingCall = 'left';
    }
    // Only the turn stops: what it left running in the background keeps
    // running (adr the-composers-stop-spares-background-work), and keeps the
    // session `working` as it would after any other turn — and unslept, since
    // sleeping stops the process and the tasks with it.
    if (this.hasLiveBackgroundWork?.(sessionId) === true) {
      this.settleStatus(sessionId);
    } else {
      this.setStatus(sessionId, 'needs_input');
      this.armSleepTimer(sessionId);
    }
    // A turn the user cut short did not end on a lost login, whatever it ran into.
    s.designLoginLost = false;
    s.designCalls.clear();
    this.onTurnEnd?.(sessionId, { loginLost: false, designLoginLost: false });
    this.onTurnBoundary?.(sessionId, true);
  }

  /**
   * Asks the CLI to stop one task — a background task or a subagent, the
   * SDK's `stopTask` takes any task id. The task's own `task_notification`
   * then ends it; nothing here does. False when this Runner holds no live
   * query for the session to send it on.
   */
  async stopTask(sessionId: string, taskId: string): Promise<boolean> {
    const generator = this.sessions.get(sessionId)?.generator;
    if (!generator?.stopTask) return false;
    await generator.stopTask(taskId);
    return true;
  }

  /**
   * The full `/context` breakdown of a session this Runner holds a live query
   * for, asked on the side (`askContextReport`): no turn, no message, nothing
   * in the transcript.
   */
  async contextReport(sessionId: string): Promise<TakenContextReport> {
    const generator = this.sessions.get(sessionId)?.generator;
    if (!generator) return { error: 'not_running' };
    return askContextReport(generator, CONTEXT_REPORT_TIMEOUT_MS);
  }

  /** The `Bash`/`Monitor` call with this `tool_use` id, as this session's stream carried it. */
  launchingCall(sessionId: string, toolUseId: string): LaunchingCall | undefined {
    return this.sessions.get(sessionId)?.launchingCalls.get(toolUseId);
  }

  /**
   * Changes the model for this session's next turn. The SDK keeps the
   * conversation — only what serves it changes — which is why the UI can
   * promise "context is kept".
   */
  async setModel(sessionId: string, model: string): Promise<void> {
    const s = this.sessions.get(sessionId);
    if (!s) throw new Error(`session ${sessionId} is not active`);
    await s.generator?.setModel?.(model);
  }

  /**
   * Changes the permission mode of a running session. Unlike a model switch
   * it applies at once — the CLI consults the mode on the next tool call,
   * mid-turn included. `attempt.permissionMode` follows, because `decide()`
   * reads it to wave permission asks through under `bypassPermissions`.
   */
  async setPermissionMode(sessionId: string, mode: PermissionMode): Promise<void> {
    const s = this.sessions.get(sessionId);
    if (!s) throw new Error(`session ${sessionId} is not active`);
    await s.generator?.setPermissionMode?.(mode);
    s.attempt.permissionMode = mode;
  }

  /** The session this Runner runs, or the `setModel` error for one it does not. */
  private activeSession(sessionId: string): ManagedSession {
    const s = this.sessions.get(sessionId);
    if (!s) throw new Error(`session ${sessionId} is not active`);
    return s;
  }

  /** The live query's MCP control `name`, or an error when this CLI has none — never a silent no-op. */
  private mcpControl<K extends keyof McpControl>(sessionId: string, name: K): NonNullable<McpControl[K]> {
    const generator = this.activeSession(sessionId).generator;
    const method = generator?.[name];
    if (!generator || typeof method !== 'function') {
      throw new Error(`this session's CLI cannot ${name}`);
    }
    return (method as (...args: never[]) => unknown).bind(generator) as NonNullable<McpControl[K]>;
  }

  /**
   * The session's MCP servers as the `/mcp` dialog lists them (spec
   * 2026-10-01-mcp-servers-in-the-session-design § Runner). Asked live; the
   * `system/init` snapshot answers only when the CLI has no
   * `mcpServerStatus` at all. A call that throws or outlasts
   * `MCP_STATUS_TIMEOUT_MS` is an error — the snapshot would show a session
   * that stopped answering as fine.
   */
  async mcpServers(sessionId: string, timeoutMs = MCP_STATUS_TIMEOUT_MS): Promise<McpServerRow[]> {
    const s = this.activeSession(sessionId);
    const config = this.mcpConfig?.(s.attempt.cwd, sessionId);
    const generator = s.generator;
    if (!generator?.mcpServerStatus) {
      if (!s.mcpSnapshot) throw new Error("this session's CLI cannot list its MCP servers yet");
      return shapeMcpServers(s.mcpSnapshot, config);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new McpStatusTimeoutError(`the session did not answer within ${timeoutMs / 1000} s`)),
        timeoutMs,
      );
    });
    try {
      const raw = await Promise.race([generator.mcpServerStatus(), timeout]);
      return shapeMcpServers(raw, config);
    } finally {
      clearTimeout(timer);
    }
  }

  async reconnectMcpServer(sessionId: string, name: string): Promise<void> {
    await this.mcpControl(sessionId, 'reconnectMcpServer')(name);
  }

  /**
   * Switches one MCP server on or off. The CLI persists it for the whole
   * project (adr the-mcp-toggle-is-project-wide). Orbital's own server is
   * refused here, not only hidden in the UI: without it a session cannot
   * spawn sessions.
   */
  async toggleMcpServer(sessionId: string, name: string, enabled: boolean): Promise<void> {
    if (name === ORBITAL_MCP_SERVER) throw new Error(`the ${ORBITAL_MCP_SERVER} MCP server cannot be switched`);
    await this.mcpControl(sessionId, 'toggleMcpServer')(name, enabled);
  }

  /**
   * Starts the login of a server that needs one and answers the URL the user
   * finishes it at. The CLI catches the browser's callback itself, so the
   * server connects without Orbital in the loop; a login that would need
   * Orbital to relay the callback is refused, not half-started.
   */
  async mcpLogin(sessionId: string, name: string): Promise<{ authUrl: string }> {
    const answer = await this.mcpControl(sessionId, 'mcpAuthenticate')(name);
    return { authUrl: mcpLoginUrl(answer) };
  }

  /** Makes the running session connect a server just added to its config (spec § Verify first, 2). */
  async reloadMcpConfig(sessionId: string): Promise<void> {
    await this.mcpControl(sessionId, 'reloadPlugins')();
  }

  /**
   * Stops the session's `claude` process — for the user's End and Clear, and
   * for the sleep timer. Only the process: whether the session is over is
   * the `ended_at` stamp the routes write, not anything the Runner knows
   * (spec 2026-09-24-sessions-end-only-by-hand-design § 2).
   */
  // Same as `start`: `Promise<void>` is this method's published shape, and the
  // routes await it alongside `setModel`, which genuinely is asynchronous.
  // eslint-disable-next-line @typescript-eslint/require-await
  async stop(sessionId: string): Promise<void> {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    // Before the input stream closes, so the CLI is unblocked while it can
    // still read the answer to the question it is parked on.
    this.settleParked(sessionId, { behavior: 'deny', message: 'The session ended.' });
    this.enqueue(sessionId, null); // close the input stream
    this.release(sessionId, s);
  }

  /**
   * Stops the session and waits for its `claude` process to be gone — what a
   * rewind needs before it starts another process on the same transcript
   * (spec 2026-09-29-rewind-design § Runner). `stop()` alone closes the input
   * and lets go without waiting. Also waits out a process a sleep or an End
   * stopped a moment ago that is still draining.
   *
   * A turn in flight is interrupted first, so the CLI is not left finishing
   * it after its input closed. A process that has not exited within half the
   * timeout is closed outright; one still running at the timeout throws,
   * rather than racing it.
   */
  async stopAndWait(sessionId: string, timeoutMs = REWIND_STOP_TIMEOUT_MS): Promise<void> {
    const exit = this.exits.get(sessionId);
    if (!exit) return;
    const s = this.sessions.get(sessionId);
    const generator = s?.generator ?? null;
    const within = (p: Promise<unknown>, ms: number) =>
      new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), ms);
        (timer as unknown as { unref?: () => void }).unref?.();
        p.then(() => {
          clearTimeout(timer);
          resolve(true);
        }, () => {
          clearTimeout(timer);
          resolve(true);
        });
      });
    if (s && s.status === 'working' && generator?.interrupt) {
      await within(generator.interrupt().catch(() => {}), timeoutMs / 4);
    }
    await this.stop(sessionId);
    if (await within(exit, timeoutMs / 2)) return;
    (generator as { close?: () => void } | null)?.close?.();
    if (await within(exit, timeoutMs / 2)) return;
    throw new Error(`the session's claude process did not exit within ${timeoutMs / 1000} s`);
  }

  private noteSentTurn(s: ManagedSession, uuid: string, text: string, attachments: string[] | undefined, inFlight: boolean): ChatMessage {
    const images = (attachments ?? []).flatMap((ref) => this.images?.entry(ref) ?? []);
    const row: ChatMessage = {
      id: `${QUEUED_TURN_PREFIX}${uuid}`,
      role: 'user',
      text,
      timestamp: new Date().toISOString(),
      uuid,
      ...(images.length > 0 ? { images } : {}),
    };
    s.sentTurns.set(uuid, { row, due: s.results + (inFlight ? 2 : 1) });
    while (s.sentTurns.size > SENT_TURNS_KEPT) s.sentTurns.delete(s.sentTurns.keys().next().value as string);
    return row;
  }

  /**
   * The messages sent to a running session that its transcript has not
   * written yet, oldest first, as `user` rows under `QUEUED_TURN_PREFIX`
   * ids; empty for a session this Runner does not hold. `inFile` names the
   * uuids the file already holds: those are forgotten, and the rest returned.
   */
  sentTurns(sessionId: string, inFile: (uuid: string) => boolean): ChatMessage[] {
    const s = this.sessions.get(sessionId);
    if (!s) return [];
    for (const uuid of [...s.sentTurns.keys()]) if (inFile(uuid)) s.sentTurns.delete(uuid);
    // One the file holds was delivered: it no longer waits behind a hook.
    s.messagesBehindHooks = s.messagesBehindHooks.filter((uuid) => s.sentTurns.has(uuid));
    s.messagesBehindStop = s.messagesBehindStop.filter((uuid) => s.sentTurns.has(uuid));
    return [...s.sentTurns.values()].map((t) => t.row);
  }

  /**
   * The live notice a client opening the session should draw — the running
   * hooks' while it is up — or null. The topic carries only its changes.
   */
  liveNotice(sessionId: string): ChatMessage | null {
    const s = this.sessions.get(sessionId);
    if (!s || s.hookNotice === null) return null;
    const hook = this.describeHooks(s, Date.now());
    return hook ? hookRunningNotice(s.hookNotice, hook) : null;
  }

  /**
   * The status of a session this Runner holds a process for, and `undefined`
   * for every other — one it never ran and one whose process has stopped
   * alike, so `statusOf` can read the rest off the row.
   */
  status(sessionId: string): SessionStatus | undefined {
    return this.sessions.get(sessionId)?.status;
  }

  /** The permission mode a running session is in right now, `undefined` when it is not running. */
  permissionModeOf(sessionId: string): PermissionMode | undefined {
    return this.sessions.get(sessionId)?.attempt.permissionMode;
  }

  /**
   * Whether this Runner has ever started a session under this id, running or
   * not. The launch route's collision check needs the stopped ones too: their
   * transcript still sits on disk under that name, even where the row is
   * gone.
   */
  hasRun(sessionId: string): boolean {
    return this.ran.has(sessionId);
  }

  /**
   * True when this session is `working` only because of what it launched:
   * its own turn is over, and a subagent or a background task is still out
   * there. The name predates the tasks; the label the UI builds from it
   * says which (spec 2026-09-28-background-tasks-design § 3).
   *
   * The distinction the status alone cannot carry. `working` is the honest
   * answer either way — nothing here wants the human — but "it is thinking"
   * and "it is waiting for an agent" are different things to look at on a
   * map, so the UI gets to say which (`WAITING FOR AGENT`). False for every
   * session this Runner does not own, terminal ones included: nobody can read
   * a main loop's turn boundaries off a transcript.
   */
  awaitingSubagents(sessionId: string): boolean {
    const s = this.sessions.get(sessionId);
    if (!s || s.status !== 'working' || !s.turnEnded) return false;
    // Past its `result`, the CLI stays `running` only for the agents it waits on.
    return s.cliState === 'running' || this.hasLiveBackgroundWork?.(sessionId) === true;
  }

  active(): string[] {
    return [...this.sessions.keys()];
  }

  /**
   * Whether a message `send()` handed to the CLI has not had its own turn's
   * `result` yet: one sent during a turn waits behind it, and the session can
   * read as not working between the two. Stopping the process then would drop
   * a message the client was told was sent (spec
   * 2026-12-08-move-a-session-to-another-folder-design § Moving a session by hand).
   */
  hasDueTurns(sessionId: string): boolean {
    const s = this.sessions.get(sessionId);
    if (!s) return false;
    for (const turn of s.sentTurns.values()) if (turn.due > s.results) return true;
    return false;
  }

  /**
   * True while stopping this session's process would cut something off: a
   * turn running, or a decision waiting for the user. What the MCP restart
   * refuses, and what an update counts (`busyCount`).
   */
  busy(sessionId: string): boolean {
    return this.status(sessionId) === 'working' || this.pendingDecision(sessionId) !== null;
  }

  /** How many sessions this Runner holds are `busy`: what an update of this server would cut off. */
  busyCount(): number {
    return this.active().filter((id) => this.busy(id)).length;
  }
}
