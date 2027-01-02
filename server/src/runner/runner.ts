import { randomUUID } from 'node:crypto';
import type { Hub } from '../api/hub.js';
import type { PermissionMode, SessionStatus, ChatMessage, McpServerRow } from '../types.js';
import type { TurnEndInfo } from '../login/service.js';
import type { McpConfigSnapshot } from '../mcp/claudeJson.js';
import type { McpjsonFingerprints } from '../mcp/mcpjson.js';
import type { TranscriptEntry } from '../transcript/parser.js';
import type { TaskEvent, SubagentTranscripts } from '../transcript/subagents.js';
import type { PermissionWait } from '../stats/compute.js';
import type { LaunchingCall } from '../transcript/backgroundTasks.js';
import { questionAnswersOf } from '../transcript/parser.js';
import { hookRunningNotice, loginLostNotice } from '../transcript/notices.js';
import type { EventUsage, RejectedLimit } from '../limits/logic.js';
import { failureMessage, type CompactionFailureRecord } from '../transcript/compaction.js';
import type { ImageStore } from '../images/store.js';
import type { IdeApprovals, IdeReviewVerdict } from '../ide/approvals.js';
import { ORBITAL_MCP_SERVER, type Spawner } from './spawnTool.js';
import type { SessionKeeper } from './sessionsTools.js';
import type { ControlCall } from './controlTools.js';
import type { Crossing } from '@orbital/shared/crossing';
import { DEFAULT_PROVIDER } from '@orbital/shared/providers';
import type { SenderSession } from '@orbital/shared/sessionMessages';
import type { ToolAction } from '@orbital/shared/toolActions';
import { VIEW_TOOL, echoViewResult, type ViewResult } from '@orbital/shared/views';
import { FolderMissingError } from '../relocation/relocation.js';
import { isExistingDirectory } from '../paths.js';
import { ProviderAvailability } from '../providers/availability.js';
import { ClaudeDriver } from '../providers/claude/driver.js';
import { startMode, type DriverModes } from '../providers/modes.js';
import { ProviderRegistry } from '../providers/registry.js';
import type { QueryFn } from '../providers/claude/sdk.js';
import type { SessionTools } from '../providers/tools.js';
import type { IssuedToolServer, IssueToolServer } from '../providers/toolServer.js';
import type {
  CompactionStep, DecisionKind, DecisionRequest, DecisionResult, DriverDelta, DriverEvent, DriverSession,
  DriverStart, Hold, McpControls, ProviderDriver, ResponseUsage, SessionCommand, SimulatedCompactionOutcome,
  TakenContextReport, UserTurn,
} from '../providers/types.js';
import { DeltaPacer } from './deltaPacer.js';

// What other modules and the tests know by this file, wherever it lives now.
export { compactTriggerOf } from '../providers/claude/compaction.js';
export {
  askContextReport, contextUsedFromAssistantUsage, contextUsedFromContextUsage,
} from '../providers/claude/contextUsage.js';
export { decisionKindFor } from '../providers/claude/decisions.js';
export { sdkToChatMessages } from '../providers/claude/messages.js';
export { rewindRefusal } from '../providers/claude/rewind.js';
export { McpStatusTimeoutError } from '../providers/types.js';
export type { DecisionKind, QueryFn, SessionCommand, SessionTools, SimulatedCompactionOutcome, TakenContextReport };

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
  /** Which agent reads it. */
  provider: string;
}

/**
 * What a session was started with that decides its tools and its appendix,
 * passed on every start, resumes included: a resume is not told again, so
 * the caller reads it from the session's row.
 */
export interface StartFacts {
  /** Started with a progress list (spec 2026-11-09-progress-list-design). */
  progressList: boolean;
  /** The provider whose agent starts. */
  provider: string;
  /** Where it starts. A new session has no row yet to read it from. */
  cwd: string;
}

/**
 * What a truncating resume tells whoever holds the pending rewind: the CLI
 * took it (`system/init` arrived — a refusal always comes before it), or it
 * refused, with the CLI's own words.
 */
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

/**
 * How long the `/mcp` dialog's list waits for the session to answer
 * `mcpServerStatus` before the route says it did not (504). A session that
 * stopped answering is not stood in for by its `init` snapshot (spec
 * 2026-10-01-mcp-servers-in-the-session-design § Runner).
 */
export const MCP_STATUS_TIMEOUT_MS = 10_000;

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

/** What a subagent that asked the human a question is told instead of an answer. */
const SUBAGENT_QUESTION_REFUSAL =
  'Orbital cannot relay a question asked from inside a subagent; ask the parent session instead.';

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
  /** What the call would do. Beside `toolName`, for the same kinds, but for a `view`. */
  action?: ToolAction;
  /** The bridge's full prompt sentence ("Claude wants to read foo.txt"). */
  title?: string;
  /** The bridge's short noun phrase for the action ("Read file"). */
  displayName?: string;
  /** The bridge's subtitle, when it wrote one. */
  description?: string;
  /** What of the ask lies outside the agent's sandbox, for an agent that has one. */
  crossing?: Crossing;
  /**
   * The ask must open on its decline option and offer no one-key approve
   * (the SDK's `defaultToNo`). Carried so the card cannot be approved by a
   * stray keystroke on the asks the CLI flagged as dangerous.
   */
  defaultToNo?: boolean;
  /** The agent takes a yes for the rest of the session too (`DecisionVerdict.forSession`). */
  offersSession?: boolean;
  /** No agent answers it, whoever asks it to (`askConsent`). */
  usersOnly?: true;
}

/**
 * The verdict a `permission` or `plan` decision is settled with — the other
 * half of `DecisionAnswer`, the question's `answers` map being the first.
 *
 * `message` is what the model reads back when `approved` is false: the
 * composer's "no, do this instead" text, or nothing at all for a bare refusal.
 * `forSession` widens a yes to the rest of the session, where the ask offered
 * it (`PendingDecision.offersSession`); on any other it is a plain yes.
 */
export interface DecisionVerdict {
  approved: boolean;
  message?: string;
  forSession?: boolean;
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

/** The key a view's sent value rides under in a settled `view` decision's `input`. */
const VIEW_VALUE_KEY = 'viewValue';
/** The key the composer's text rides under when it answers a waiting view instead. */
const VIEW_TYPED_KEY = 'typed';

/**
 * What a settled `view` decision comes to (spec
 * 2026-11-18-generated-views-design § The bridge): the value the page sent,
 * the words typed in the composer instead, or — any refusal: interrupted,
 * ended, superseded, closed — cancelled, with why.
 */
export function viewResultOf(viewId: string, result: DecisionResult): ViewResult {
  if (result.allowed) {
    const input = result.input ?? {};
    if (Object.prototype.hasOwnProperty.call(input, VIEW_VALUE_KEY)) return { viewId, outcome: 'sent', value: input[VIEW_VALUE_KEY] };
    if (typeof input[VIEW_TYPED_KEY] === 'string') return { viewId, outcome: 'answered', text: input[VIEW_TYPED_KEY] };
  }
  return { viewId, outcome: 'cancelled', reason: result.allowed ? '' : result.message };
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

interface ManagedSession {
  status: SessionStatus;
  /** The running agent, null only while it is being started. */
  agent: DriverSession | null;
  /** What its agent reaches Orbital's tools over (`DriverStart.issueToolServer`): ended with the session. */
  toolServers: IssuedToolServer[];
  /** Released, or its process gone. */
  over: boolean;
  /** The permission modes of its provider. */
  modes: DriverModes;
  /** The text streamed since its last publish. */
  deltas: DeltaPacer;
  /** The main loop has begun a message and not finished it. */
  streaming: boolean;
  /**
   * The decision this session's agent is blocked on, with the resolver of the
   * promise that block *is* (`DriverHost.decide`). One at a time: the model cannot ask
   * a second question while it waits on the first.
   */
  decision: {
    pending: PendingDecision;
    /** Settles the driver's promise and drops the abort listener with it. */
    settle: (result: DecisionResult) => void;
    /**
     * Abandons the editor's review of this decision, when one was opened —
     * which also drops the diff tab. Fired by `settleDecision`, so a verdict
     * reaching the decision by ANY route leaves no tab behind and no second
     * answer on its way (spec § Talking back to the editor).
     */
    review: AbortController | null;
  } | null;
  /**
   * A generated view waiting on the user (`parkView`), or a consent
   * (`askConsent`), in a slot of its own:
   * it may wait for hours, and a question, a plan or a subagent's permission
   * ask arriving meanwhile takes `decision` without cancelling it. The
   * snapshot and the hub show `decision` first, and the view again once that
   * settles.
   */
  viewWait: ManagedSession['decision'];
  /**
   * Whether the CLI's main loop has finished the turn it was last seen
   * running — the `result` edge, kept rather than acted on directly because
   * a finished turn is only *half* of "this session wants you". The other
   * half is whether anything it launched is still running; `settleStatus()`
   * is what puts the two together.
   */
  turnEnded: boolean;
  /**
   * The agent's own word that it is busy (Claude: `session_state_changed`);
   * for good false on a CLI that does not send them. It lasts until the main
   * loop AND the background agents it waits on are done, so it holds a
   * session `working` past the turn's end that sets `turnEnded` — the
   * agent's view, beside Orbital's own reading of the task events rather than
   * instead of it (`settleStatus()`).
   */
  agentBusy: boolean;
    sleepTimer: ReturnType<typeof setTimeout> | null;
  attempt: SessionAttempt;
  /**
   * The compaction running now, with the context reading it started from —
   * what a failure's mark reports as "unchanged". Cleared by its end, by the
   * turn ending, and with the session.
   */
  compacting: (CompactingState & { preTokens: number | null }) | null;
  /** The last compaction that succeeded in this process — the map's caption. */
  lastCompacted: LastCompacted | null;
  /**
   * The text of the user message that started the turn in flight, or `null`
   * between turns — what tells a `/compact` apart from an automatic one.
   */
  turnPrompt: string | null;
  /** Whoever waits to hear whether the agent took the rewind it was started with; null otherwise. */
  rewind: RewindHooks | null;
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
   * The `rejected` `rate_limit_event` seen during the turn in flight, or
   * null. Read and cleared when the turn ends (spec
   * 2026-10-03-usage-limits-design § Trigger).
   */
  limitRejected: RejectedLimit | null;
  /** What runs in the session beside its answer, as its driver last said, or null for nothing. */
  hold: Hold | null;
  /** The live notice last published, so an unchanged one is not sent again; null while none is up. */
  holdNoticeShown: string | null;
  /**
   * The uuids of the messages sent while something ran beside the turn,
   * oldest first: the notice says they wait, and the clients draw those rows
   * under it. Forgotten when nothing runs any more.
   */
  messagesBehindHold: string[];
  /** Those of them sent while the turn was held: the ones the row of what holds it says wait. */
  messagesBehindHeldTurn: string[];
  /**
   * The text of the first message sent while the turn is held: the agent
   * keeps it queued until what holds it ends, as the CLI does in a terminal,
   * and the live notice says so. Forgotten with the hold (`onHold`).
   */
  messageBehindHeldTurn: string | null;
  /**
   * The text of a message that waited behind a held turn since released. The
   * agent runs it as soon as the held turn's end lands, so that end opens its
   * turn instead of handing the session to the user.
   */
  promptBehindHeldTurn: string | null;
  /** A cancel of what holds the turn is on its way: a second press in the meantime does nothing. */
  holdCancelling: boolean;
  /** Ends the turn of a cancelled hold whose `result` does not come (`STOP_HOOK_CANCEL_RESULT_MS`). */
  holdCancelTimer: ReturnType<typeof setTimeout> | null;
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

export class Runner {
  private sessions = new Map<string, ManagedSession>();
  /** Every id this Runner has started, live or stopped — see `hasRun`. */
  private ran = new Set<string>();
  /**
   * Each session's exit (`DriverSession.exited`), by id, until its agent's
   * process is gone — which is after `release()` when the session was stopped. What `stopAndWait` awaits:
   * a stopped session's CLI can still be writing its transcript.
   */
  private exits = new Map<string, Promise<void>>();
  private seq = 0;
  private hub: Hub;
  /** The drivers, by the provider a session names. */
  readonly providers: ProviderRegistry;
  /** Which of them a session can be started on now. */
  readonly availability: ProviderAvailability;
  /** See the `folderExists` dep; the routes ask it before a revive. */
  readonly folderExists: (path: string) => boolean;
  /** Whether git is deleting the folder now: still on disk, but nothing may start in it. Set by the routes. */
  folderGoing: (path: string) => boolean = () => false;
  private newSessionId: () => string;
  private sleepAfterMs: number;
  private stopHookCancelResultMs: number;
  private onStatus?: (sessionId: string, status: SessionStatus) => void;
  private onOwnership?: (sessionId: string, status: SessionStatus | null) => void;
  private onTurnUsage?: (modelUsage: unknown) => void;
  private onUsage?: (sessionId: string, responses: ResponseUsage[]) => void;
  private onContextUsed?: (sessionId: string, usedTokens: number | null, compactWindow?: number) => void;
  private onInit?: (sessionId: string, model: string | null) => void;
  private onEntries?: (sessionId: string, entries: TranscriptEntry[]) => void;
  private onTaskEvent?: (sessionId: string, msg: TaskEvent) => void;
  private onToolUse?: (sessionId: string, toolName: string, toolInput: unknown, at: number, action?: ToolAction) => void;
  private hasLiveBackgroundWork?: (sessionId: string) => boolean;
  private keepsAwake?: (sessionId: string) => boolean;
  private sessionTools?: (sessionId: string, facts: StartFacts) => SessionTools | undefined;
  private autoAllow?: (sessionId: string, toolName: string, input: Record<string, unknown>) => boolean;
  private onTaskOutputPath?: (sessionId: string, toolUseId: string, path: string) => void;
  private onTurnBoundary?: (sessionId: string, ended: boolean) => void;
  private onDecision?: (sessionId: string) => void;
  private onRateLimit?: (sessionId: string, usage: EventUsage | null) => void;
  private onLimitHit?: (sessionId: string, rejected: RejectedLimit, turnError: string | null) => unknown;
  private isLimitWaiting?: (sessionId: string) => boolean;
  private onTurnEnd?: (sessionId: string, info: TurnEndInfo) => void;
  private accountEmailOf?: (claudeDirId: number) => string | null;
  private onProviderSession?: (sessionId: string, providerSessionId: string) => void;
  private onPermissionMode?: (sessionId: string, mode: PermissionMode) => void;
  private onPermissionWait?: (sessionId: string, wait: PermissionWait) => void;
  private onError?: (sessionId: string, err: unknown, attempt?: SessionAttempt) => void;
  private onCompaction?: (sessionId: string, event: CompactionEvent) => void;
  private readContextUsed?: (sessionId: string) => number | null;
  private images?: ImageStore;
  private subagentTranscripts?: SubagentTranscripts;
  private ide?: IdeApprovals;
  /** See the `appendix` dep. */
  private appendix?: (session: AppendixSession) => string | null;
  /** See the `mcpConfig` dep. */
  private mcpConfig?: (cwd: string, sessionId: string) => McpConfigSnapshot;
  /** See the `cwdOf` dep. */
  private cwdOf?: (sessionId: string, agentToolUseId: string | null) => string | null | undefined;
  /** See the `getDeviceName` dep. */
  private getDeviceName?: (id: string) => string | null;
  /** See the `labsOn` dep. */
  private labsOn?: (key: string) => boolean;
  private issueToolServer?: IssueToolServer;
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
     * Where each subagent's own rows are filed — keyed by the `Agent`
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
    /** What answers took, from a provider that tells it apart from its messages; each comes once in a run of the session. */
    onUsage?: (sessionId: string, responses: ResponseUsage[]) => void;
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
     *
     * `compactWindow` is the window the session compacts against; absent
     * where the provider did not say, which changes nothing known.
     */
    onContextUsed?: (sessionId: string, usedTokens: number | null, compactWindow?: number) => void;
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
    onToolUse?: (sessionId: string, toolName: string, toolInput: unknown, at: number, action?: ToolAction) => void;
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
     * The agent reported the plan's limits, whatever their status — the limits
     * view reads again, and keeps the use the report carries, if any.
     */
    onRateLimit?: (sessionId: string, usage: EventUsage | null) => void;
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
     * The provider gave the session's conversation an id of its own, or a new
     * one. Stored, it is what a resume names it by (`start`'s
     * `providerSessionId`). Never called for Claude, which takes Orbital's id.
     */
    onProviderSession?: (sessionId: string, providerSessionId: string) => void;
    /**
     * The session's permission mode is not the one it was given: an approved
     * plan left plan mode
     * (spec 2026-09-23-permission-and-plan-decisions-design), or the provider
     * does not have the mode asked for and the session started in its most
     * careful one. Whoever stores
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
     * Called from `onExited`, where the only record of a session dying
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
    /**
     * The `auto_compact_window` setting, read as each session starts (spec
     * 2026-12-30-auto-compact-window-design). Unwired, the CLI decides.
     */
    autoCompactSetting?: () => string | null | undefined;
    /** Look up a device's name by id for error messages in orbital tools (spec 2026-10-19-member-grants-design § 3). */
    getDeviceName?: (id: string) => string | null;
    /** Whether a Labs switch is on: the control catalog leaves out the operations of one that is off. */
    labsOn?: (key: string) => boolean;
    /** The context windows turns were measured to have (`onTurnUsage`), by the model's id. */
    contextWindows?: () => Record<string, number>;
    /** Serves a session's tools over HTTP, for the drivers whose agent takes none in-process. */
    issueToolServer?: IssueToolServer;
    /** Drivers beside Claude's. */
    drivers?: readonly ProviderDriver[];
  }) {
    this.hub = deps.hub;
    this.providers = new ProviderRegistry([new ClaudeDriver(deps), ...(deps.drivers ?? [])]);
    this.availability = new ProviderAvailability(this.providers, { contextWindows: deps.contextWindows });
    const exists = deps.folderExists ?? (deps.queryFn ? () => true : isExistingDirectory);
    this.folderExists = (path) => !this.folderGoing(path) && exists(path);
    this.newSessionId = deps.newSessionId ?? randomUUID;
    this.sleepAfterMs = deps.sleepAfterMs ?? SLEEP_AFTER_IDLE_MINUTES * 60_000;
    this.stopHookCancelResultMs = deps.stopHookCancelResultMs ?? STOP_HOOK_CANCEL_RESULT_MS;
    this.onStatus = deps.onStatus;
    this.onOwnership = deps.onOwnership;
    this.onTurnUsage = deps.onTurnUsage;
    this.onUsage = deps.onUsage;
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
    this.onProviderSession = deps.onProviderSession;
    this.onPermissionMode = deps.onPermissionMode;
    this.onPermissionWait = deps.onPermissionWait;
    this.onError = deps.onError;
    this.images = deps.images;
    this.subagentTranscripts = deps.subagentTranscripts;
    this.ide = deps.ide;
    this.onCompaction = deps.onCompaction;
    this.getDeviceName = deps.getDeviceName;
    this.labsOn = deps.labsOn;
    this.issueToolServer = deps.issueToolServer;
    this.readContextUsed = deps.readContextUsed;
    this.appendix = deps.appendix;
    this.mcpConfig = deps.mcpConfig;
    this.cwdOf = deps.cwdOf;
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
   * The agent's own word that it is busy (`agentBusy`) counts as busy too. It covers the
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
    const busy = !s.turnEnded || s.agentBusy || this.hasLiveBackgroundWork?.(sessionId) === true;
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
   * One turn as the driver takes it, or `null` when there is nothing to say.
   *
   * Base64 exists on exactly this hop: everything Orbital stores or puts on
   * its own wire is a ref, and only the message handed to the agent carries
   * bytes.
   *
   * A ref the store no longer holds is skipped without a word. The alternative
   * is failing a turn over a thumbnail the cache pruned, which is a worse
   * answer than sending the rest of what was typed.
   */
  private userTurn(text: string, attachments?: string[], uuid?: string): UserTurn | null {
    const images = (attachments ?? []).flatMap((ref) => this.images?.read(ref) ?? []);
    // "An empty prompt enqueues nothing" now reads "empty prompt *and* nothing
    // attached": a turn of only images is a real turn, a turn of neither is not.
    if (!text && images.length === 0) return null;
    return { text, images, uuid };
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
    this.settleParked(sessionId, { allowed: false, message: 'The session ended.' });
    if (state.sleepTimer) clearTimeout(state.sleepTimer);
    state.sleepTimer = null;
    // While the session is still this one's: the driver may hand on a row it
    // was holding back. A compaction itself dies with the session.
    state.agent?.close();
    state.over = true;
    this.revokeToolServers(state);
    state.compacting = null;
    this.clearHoldCancelTimer(state);
    state.deltas.dispose();
    // Gone before the release is announced, so whoever hears it and asks
    // `status()` already finds nobody holding the session.
    this.sessions.delete(sessionId);
    this.onOwnership?.(sessionId, null);
  }

  /** `issue` for one run of a session: what it gives is revoked with the run, and a run that is over gets none. */
  private toolServerFor(sessionId: string, state: ManagedSession, issue: IssueToolServer): DriverStart['issueToolServer'] {
    return (tools, opts) => {
      if (state.over) throw new Error(`session ${sessionId} is over`);
      const server = issue(sessionId, tools, opts);
      state.toolServers.push(server);
      return server;
    };
  }

  private revokeToolServers(state: ManagedSession): void {
    for (const server of state.toolServers.splice(0)) server.revoke();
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
    /** How hard the model thinks, in the provider's own word. */
    effort?: string;
    /** With `resume`: the provider's own id of the conversation, as `onProviderSession` told it. */
    providerSessionId?: string;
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
    /**
     * The provider the session belongs to. A session with a row passes its
     * row's: one there is no driver for is refused, never started on Claude.
     */
    provider?: string;
  }): Promise<string> {
    const driver = this.providers.driver(opts.provider ?? DEFAULT_PROVIDER, 'Starting an agent');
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
    const permissionMode = startMode(driver.modes, opts.permissionMode);
    const state: ManagedSession = {
      status: 'working', agent: null, toolServers: [], over: false, modes: driver.modes, sleepTimer: null,
      deltas: new DeltaPacer((delta) => this.publishDelta(sessionId, delta)),
      streaming: false,
      turnEnded: false, agentBusy: false,
      attempt: { cwd: opts.cwd, permissionMode, model: opts.model ?? null },
      decision: null, viewWait: null,
      compacting: null, lastCompacted: null,
      turnPrompt: opts.prompt,
      rewind: opts.rewind ?? null,
      openToolUses: new Set(), danglingCall: 'none',
      limitRejected: null, designLoginLost: false,
      hold: null, holdNoticeShown: null, messagesBehindHold: [], messagesBehindHeldTurn: [],
      messageBehindHeldTurn: null, promptBehindHeldTurn: null, holdCancelling: false, holdCancelTimer: null,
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
    // The row must not go on claiming a mode the session does not run in.
    if (permissionMode !== opts.permissionMode) this.onPermissionMode?.(sessionId, permissionMode);

    const facts: StartFacts = { progressList: opts.progressList === true, provider: driver.id, cwd: opts.cwd };
    state.agent = driver.start({
      sessionId, cwd: opts.cwd, permissionMode, model: opts.model,
      resume: opts.resume, fork: forks,
      ...(opts.effort !== undefined ? { effort: opts.effort } : {}),
      ...(opts.resume && opts.providerSessionId ? { providerSessionId: opts.providerSessionId } : {}),
      ...(opts.resume && opts.resumeSessionAt
        ? { rewind: { at: opts.resumeSessionAt, dropsTurn: opts.resumeDropsTurn } }
        : {}),
      claudeDirId: opts.claudeDirId,
      appendix: this.appendix?.({ sessionId, ...facts }) ?? null,
      tools: {
        spawn: this.spawner, keeper: this.sessionKeeper, control: this.control,
        extra: this.sessionTools?.(sessionId, facts),
        getDeviceName: this.getDeviceName, labsOn: this.labsOn,
      },
      ...(this.issueToolServer ? { issueToolServer: this.toolServerFor(sessionId, state, this.issueToolServer) } : {}),
    }, {
      emit: (event) => this.onEvent(sessionId, state, event),
      decide: (request) => this.decide(sessionId, request),
      nextSeq: () => ++this.seq,
      turnPrompt: () => state.turnPrompt,
      images: this.images,
    });
    const exit = state.agent.exited;
    this.exits.set(sessionId, exit);
    void exit.then(() => {
      state.over = true;
      this.revokeToolServers(state);
      if (this.exits.get(sessionId) === exit) this.exits.delete(sessionId);
    });

    // An empty prompt with nothing attached (e.g. clear+startNew) means "start
    // the session but wait for the caller's first send()" — enqueueing an empty
    // user turn would otherwise burn a turn on nothing (I6). Nothing reaches
    // the CLI until then, so it stays parked on stdin, which is exactly
    // `needs_input`.
    const first = this.userTurn(opts.prompt, opts.attachments, opts.promptUuid);
    if (first) {
      state.agent.send(first);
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

  /**
   * What the driver tells about a session, acted on before it returns. The
   * driver stops telling once the session is released (`DriverSession.close`),
   * so an event is about the session this id holds — except after a wait at a
   * turn's end. The limit's wait checks for that, the context measurement does
   * not (fix a-stopped-process-can-still-touch-the-session-that-followed-it).
   */
  private onEvent(sessionId: string, state: ManagedSession, event: DriverEvent): void | Promise<void> {
    const topic = `session:${sessionId}`;
    switch (event.type) {
      case 'ready': {
        const { rewind } = state;
        state.rewind = null;
        if (rewind) {
          try {
            rewind.started();
          } catch (err) {
            console.warn('orbital: failed to record a sent rewind:', err);
          }
        }
        this.onInit?.(sessionId, event.model);
        return;
      }
      case 'rewindRefused':
        this.refuseRewind(state, event.message);
        return;
      case 'providerSession':
        this.onProviderSession?.(sessionId, event.id);
        return;
      case 'exited':
        this.onExited(sessionId, state, event.failure);
        return;
      case 'turnRunning':
        this.turnRuns(sessionId, state);
        return;
      case 'answering':
        // The message's turn runs; a cancelled turn that never sent its
        // `result` must not leave the hand-over for the message's own result
        // to take as its end.
        state.messageBehindHeldTurn = null;
        this.handOverPastHold(state);
        return;
      case 'messageTaken':
        state.sentTurns.delete(event.uuid);
        return;
      case 'busy':
        state.agentBusy = event.busy;
        this.settleStatus(sessionId);
        return;
      case 'held':
        this.onHold(sessionId, state, event.hold);
        return;
      case 'turnResult':
        this.clearHoldCancelTimer(state);
        state.results += 1;
        for (const [uuid, t] of state.sentTurns) if (t.due <= state.results) state.sentTurns.delete(uuid);
        this.hub.publish(topic, { event: 'turn_result', usage: event.usage });
        this.onTurnUsage?.(event.modelUsage);
        return;
      case 'turnEnded':
        return this.onTurnOver(sessionId, state, event);
      case 'stream':
        state.deltas.flush(event.agent);
        if (event.agent === null && event.at !== 'blockEnd') state.streaming = event.at === 'start';
        return;
      case 'delta':
        // Held for a moment and published as coalesced `delta` events
        // (spec: 2026-09-24-streaming-output-design § 3).
        state.deltas.add(event);
        return;
      case 'message':
        // Every delta of a block goes out before the block itself, so
        // the client never sees a complete row grow afterwards.
        state.deltas.flush(event.agent);
        if (event.agent === null) this.publishMainRows(sessionId, event.rows);
        else this.publishSubagentRows(sessionId, event.agent, event.rows);
        return;
      case 'notice':
        this.hub.publish(topic, { event: 'message', message: event.row });
        return;
      case 'entry':
        this.onEntries?.(sessionId, [event.entry]);
        return;
      case 'toolCalls':
        for (const id of event.opened) state.openToolUses.add(id);
        for (const id of event.settled) state.openToolUses.delete(id);
        return;
      case 'task':
        this.onTaskEvent?.(sessionId, event.event);
        // After the forward, never before: `hasLiveBackgroundWork` reads the very
        // store the line above just fed, and this message may be the one
        // that empties it — the last background agent reporting back, or the
        // last background shell exiting, is what finally makes a turn-ended
        // session `needs_input`.
        this.settleStatus(sessionId);
        return;
      case 'taskOutput':
        this.onTaskOutputPath?.(sessionId, event.toolUseId, event.path);
        return;
      case 'contextUsed':
        this.onContextUsed?.(sessionId, event.tokens, event.compactWindow);
        return;
      case 'usage':
        this.onUsage?.(sessionId, event.responses);
        return;
      case 'compaction':
        this.onCompactionStep(sessionId, state, event);
        return;
      case 'limit':
        // A `rejected` one is remembered for the turn's end, which decides
        // whether it makes a wait; every one asks the limits view to read again.
        if (event.rejected) state.limitRejected = event.rejected;
        this.onRateLimit?.(sessionId, event.usage);
        return;
      case 'loginLost': {
        if (event.kind === 'design') state.designLoginLost = true;
        const claudeDirId = this.claudeDirOf(sessionId) ?? null;
        const email = claudeDirId === null ? null : (this.accountEmailOf?.(claudeDirId) ?? null);
        const row = loginLostNotice(
          `${sessionId}:${++this.seq}:0`, event.text, { kind: event.kind, claudeDirId, email }, event.timestamp,
        );
        this.hub.publish(topic, { event: 'message', message: { ...row, ...(event.uuid ? { uuid: event.uuid } : {}) } });
      }
    }
  }

  /** The agent's process is gone: on its own, by `stop()`, or by failing. */
  private onExited(sessionId: string, state: ManagedSession, failure: { error: unknown } | null): void {
    // A process that exits non-zero after stop() let go of it — a rewind's
    // "Stop and rewind" interrupting a turn, then closing the process — is
    // the stop working, not the session failing.
    if (this.sessions.get(sessionId) !== state) return;
    if (failure) {
      // Both, deliberately: the terminal keeps saying it, and the browser
      // finally gets to. A reporter that throws must not stop `release()`
      // below from running — a session that failed twice is still a session
      // whose process is gone.
      console.warn('orbital: runner pump error:', failure.error);
      try {
        this.onError?.(sessionId, failure.error, state.attempt);
      } catch (reportErr) {
        console.warn('orbital: failed to record runner error:', reportErr);
      }
    }
    this.release(sessionId, state);
  }

  /** The main loop's complete rows: on the session's own topic, its tool calls to the recent tools too. */
  private publishMainRows(sessionId: string, rows: ChatMessage[]): void {
    const now = Date.now();
    for (const row of rows) {
      if (row.role === 'tool_use' && typeof row.toolName === 'string') {
        this.onToolUse?.(sessionId, row.toolName, row.toolInput, now, row.action);
      }
    }
    for (const message of this.withCwd(sessionId, null, rows)) {
      this.hub.publish(`session:${sessionId}`, { event: 'message', message });
    }
  }

  /** A subagent's complete rows: in its own buffer and on its own topic, never on the session's. */
  private publishSubagentRows(sessionId: string, agent: string, rows: ChatMessage[]): void {
    const chats = this.withCwd(sessionId, agent, rows);
    // The buffer only ever holds complete messages.
    this.subagentTranscripts?.append(sessionId, agent, chats);
    // Read AFTER the append, so it already counts whatever this
    // frame just evicted. `droppedCount` rides every increment and
    // not just the REST response (spec § 3: "`droppedCount` rides
    // the REST response and the WS increments") — without it a
    // panel that was opened before the buffer overflowed would
    // never learn it had, and its TRUNCATED chip would stay hidden
    // while the transcript above it silently lost its head.
    const droppedCount = this.subagentTranscripts?.get(sessionId, agent)?.droppedCount ?? 0;
    for (const message of chats) {
      this.hub.publish(`subagent:${sessionId}:${agent}`, { event: 'message', message, droppedCount });
    }
  }

  /**
   * The turn is over — but whether the SESSION is waiting for the human
   * depends on what it left running behind it, which is `settleStatus`'s call
   * to make.
   */
  private async onTurnOver(
    sessionId: string,
    state: ManagedSession,
    { error, loginLost }: Extract<DriverEvent, { type: 'turnEnded' }>,
  ): Promise<void> {
    // A turn that ended on the plan's limit becomes a wait before the
    // status settles, so the session goes straight to `idle` rather than
    // through NEEDS INPUT.
    const rejected = state.limitRejected;
    state.limitRejected = null;
    const { designLoginLost } = state;
    state.designLoginLost = false;
    if (rejected && this.onLimitHit) {
      try {
        await this.onLimitHit(sessionId, rejected, error);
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
    // The message waiting behind what held this turn runs now: its turn
    // starts here, the way a `send()` after the end would start it, so the
    // session stays `working` rather than asking for what it already has.
    // To whoever listens for turn edges the two are one turn, below.
    const handedOver = this.handOverPastHold(state);
    // The turn after an interrupt has put its prompt in the file, which
    // takes the interrupted call off the live branch; the client still
    // holds it from the stream, so it reads the transcript again.
    if (state.danglingCall === 'resetAtTurnEnd') {
      state.danglingCall = 'none';
      this.hub.publish(`session:${sessionId}`, { event: 'transcript_reset' });
    }
    this.settleStatus(sessionId);
    // Not a turn end: the user's message carries the turn on, so a harness
    // does not spend its step on it, and the edge the message's own result
    // fires stays paired with the start that came before both.
    if (handedOver) {
      // The status stays `working`, so `settleStatus` said nothing; a client
      // heard the `turn_result` above, and only a `working` tells it a turn
      // runs again, whose crash it must catch.
      this.hub.publish(`session:${sessionId}`, { event: 'status', status: 'working' });
      return;
    }
    this.onTurnEnd?.(sessionId, { loginLost, designLoginLost });
    this.onTurnBoundary?.(sessionId, true);
  }

  /**
   * Applies `promptBehindHeldTurn`, if one is waiting: the turn in flight is
   * the message's from here. True when there was one.
   */
  private handOverPastHold(state: ManagedSession): boolean {
    if (state.promptBehindHeldTurn === null) return false;
    state.turnEnded = false;
    state.turnPrompt = state.promptBehindHeldTurn;
    state.promptBehindHeldTurn = null;
    return true;
  }

  /**
   * What runs beside the session's answer changed. A turn no longer held —
   * what held it ended, on its own or cancelled — hands the message waiting
   * behind it to the turn's end (`promptBehindHeldTurn`), so the `result`
   * that follows starts its turn rather than ending one.
   */
  private onHold(sessionId: string, state: ManagedSession, hold: Hold | null): void {
    if (state.hold?.turn === true && hold?.turn !== true) {
      state.promptBehindHeldTurn ??= state.messageBehindHeldTurn;
      state.messageBehindHeldTurn = null;
      state.messagesBehindHeldTurn = [];
    }
    if (hold === null) {
      state.messagesBehindHold = [];
      state.messagesBehindHeldTurn = [];
    }
    state.hold = hold;
    this.publishHoldNotice(sessionId, state);
  }

  /** The live row of what runs beside the answer, with the messages that wait for it, or null while there is none. */
  private holdNoticeOf(state: ManagedSession): ChatMessage | null {
    const notice = state.hold?.notice;
    if (!notice) return null;
    const waiting = notice.hook.cancellable ? state.messagesBehindHeldTurn : state.messagesBehindHold;
    return hookRunningNotice(notice.id, { ...notice.hook, messagesWaiting: waiting.length, waiting: [...waiting] });
  }

  /** Publishes the live notice, or that it is down, unless that is what was said last. */
  private publishHoldNotice(sessionId: string, state: ManagedSession): void {
    const row = this.holdNoticeOf(state);
    const shown = row && JSON.stringify(row);
    if (shown === state.holdNoticeShown) return;
    state.holdNoticeShown = shown;
    this.hub.publish(`session:${sessionId}`, { event: 'live_notice', message: row });
  }

  private clearHoldCancelTimer(state: ManagedSession): void {
    if (state.holdCancelTimer) clearTimeout(state.holdCancelTimer);
    state.holdCancelTimer = null;
  }

  /**
   * The main loop has finished its answer and only what holds the turn runs
   * (Claude's `Stop` hooks): no call waits for a result, nothing streams,
   * nothing is parked. A message now waits for it to end, as in the CLI.
   */
  private onlyHeld(s: ManagedSession): boolean {
    return (
      s.hold?.turn === true && !s.turnEnded && s.openToolUses.size === 0 && s.decision === null && s.viewWait === null &&
      !s.streaming && s.compacting === null
    );
  }

  /** The agent refused the session's rewind; tells whoever holds it, once. */
  private refuseRewind(state: ManagedSession, message: string): void {
    const { rewind } = state;
    state.rewind = null;
    if (!rewind) return;
    try {
      rewind.refused(message);
    } catch (err) {
      console.warn('orbital: failed to record a refused rewind:', err);
    }
  }

  /** One edge of a compaction (spec 2026-09-28-context-compaction-design § Live state). */
  private onCompactionStep(sessionId: string, state: ManagedSession, step: CompactionStep): void {
    if (step.step === 'started') {
      state.compacting = {
        startedAt: step.at, trigger: step.trigger, preTokens: this.readContextUsed?.(sessionId) ?? null,
      };
      this.onCompaction?.(sessionId, { type: 'started' });
      return;
    }
    const started = state.compacting;
    state.compacting = null;
    if (step.step === 'succeeded') {
      if (step.sizes) {
        // Set before the republish below, so the map's caption and the drained
        // arc arrive in the same snapshot.
        state.lastCompacted = { at: Date.now(), ...step.sizes };
        this.onContextUsed?.(sessionId, step.sizes.postTokens);
      }
      this.onCompaction?.(sessionId, { type: 'succeeded' });
      return;
    }
    const failure: CompactionFailureRecord = {
      id: `compaction:${randomUUID()}`,
      at: Date.now(),
      error: step.error,
      preTokens: started ? started.preTokens : (this.readContextUsed?.(sessionId) ?? null),
      trigger: step.trigger,
      durationMs: step.durationMs,
    };
    this.hub.publish(`session:${sessionId}`, { event: 'message', message: failureMessage(failure) });
    this.onCompaction?.(sessionId, { type: 'failed', failure });
  }

  /**
   * Plays a compaction as the session's agent would report one, for the dev
   * route (spec 2026-09-28-context-compaction-design § Dev simulation).
   * `false` when this Runner does not hold the session, or its provider has
   * no simulation.
   */
  simulateCompaction(sessionId: string, outcome: SimulatedCompactionOutcome, seconds: number): boolean {
    const state = this.sessions.get(sessionId);
    if (!state?.agent?.simulateCompaction) return false;
    const preTokens = state.compacting ? state.compacting.preTokens : (this.readContextUsed?.(sessionId) ?? null);
    state.agent.simulateCompaction(outcome, seconds, preTokens);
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

  /** A main-loop frame came: its turn is running, whoever started it. */
  private turnRuns(sessionId: string, state: ManagedSession): void {
    const began = state.turnEnded;
    state.turnEnded = false;
    this.settleStatus(sessionId);
    // Only on the edge: every later frame of the same turn changes
    // nothing, and a republish per streamed block is a firehose.
    if (began) this.onTurnBoundary?.(sessionId, false);
  }

  /**
   * Publishes one row's text. A subagent's goes to its own topic and carries
   * the buffer's `droppedCount`, as its `message` events do, so a panel
   * learns of an overflow from either.
   */
  private publishDelta(sessionId: string, { agent, id, role, offset, text, model }: DriverDelta): void {
    this.hub.publish(agent === null ? `session:${sessionId}` : `subagent:${sessionId}:${agent}`, {
      event: 'delta', id, role, offset, text,
      ...(model ? { model } : {}),
      ...(agent === null ? {} : { droppedCount: this.subagentTranscripts?.get(sessionId, agent)?.droppedCount ?? 0 }),
    });
  }

  /**
   * What the agent blocks on while it waits for a human (Claude: the SDK's
   * `canUseTool`). An unsettled promise blocks the tool forever — nothing
   * gives it a park deadline — so every path out of here settles exactly once.
   *
   * Three kinds ride one envelope (`DecisionRequest`): the question card, the
   * permission prompt, and the plan approval. Only the surface the browser
   * draws differs; the parking, the hub events, the `needs_input` status and
   * the settle-exactly-once guarantee are the same machinery for all three.
   */
  private decide(sessionId: string, request: DecisionRequest): Promise<DecisionResult> {
    const { kind, toolName, input, action, signal } = request;
    const s = this.sessions.get(sessionId);
    if (!s) {
      return Promise.resolve({ allowed: false, message: `session ${sessionId} is not active` });
    }
    // A question from inside a subagent is refused, not
    // parked: the only surface that shows it is the read-only subagent panel,
    // so a card for it would be a promise nobody can keep — and parking it
    // would also supersede whatever the parent itself is waiting on. A
    // subagent's permission ask is unaffected: the parent's card answers it
    // (adr: a-subagents-question-is-refused-not-relayed).
    if (kind === 'question' && request.agent) {
      return Promise.resolve({ allowed: false, message: SUBAGENT_QUESTION_REFUSAL });
    }
    // A mode that never asks is the user saying "do not ask me". The agent normally
    // honours that before the callback is reached, but a rule or a safety
    // check can still route one here — and a session launched to run
    // unattended must not stop on a card nobody is watching for. Questions and
    // plan approvals are not permission prompts and are unaffected: the model
    // asked the human something, and no mode answers that on their behalf.
    if (kind === 'permission' && s.attempt.permissionMode === s.modes.neverAsks) {
      return Promise.resolve({ allowed: true });
    }
    if (kind === 'permission' && this.autoAllow?.(sessionId, toolName, input) === true) {
      return Promise.resolve({ allowed: true });
    }
    // Defensive: the model is blocked on the first ask, so a second cannot
    // normally arrive. If one does, the older promise is settled rather than
    // dropped — an overwritten resolver is a permanently blocked tool. A
    // waiting view is not superseded: it keeps its own slot behind this ask.
    this.settleSlot(sessionId, 'decision', {
      allowed: false,
      message: 'Superseded by a newer request.',
    });
    const pending: PendingDecision = {
      id: request.id, kind, input, createdAt: Date.now(),
      // The agent's own prompt copy, only where there is a surface that draws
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
            action,
            ...(request.title !== undefined ? { title: request.title } : {}),
            ...(request.displayName !== undefined ? { displayName: request.displayName } : {}),
            ...(request.description !== undefined ? { description: request.description } : {}),
            ...(request.crossing ? { crossing: request.crossing } : {}),
            ...(request.defaultToNo ? { defaultToNo: true } : {}),
            ...(request.offersSession ? { offersSession: true } : {}),
          }),
    };
    return new Promise<DecisionResult>((resolve) => {
      // Already aborted: `addEventListener` would never fire, and parking a
      // decision nothing will ever answer is worse than denying it now.
      if (signal.aborted) {
        resolve({ allowed: false, message: 'The request was aborted.' });
        return;
      }
      const onAbort = () =>
        this.settleDecision(sessionId, { allowed: false, message: 'The request was aborted.' });
      signal.addEventListener('abort', onAbort, { once: true });
      s.decision = {
        pending,
        settle: (result) => {
          signal.removeEventListener('abort', onAbort);
          if (kind === 'permission') this.reportPermissionWait(sessionId, pending, toolName, request.agent, result);
          resolve(result);
        },
        review: null,
      };
      this.hub.publish(`session:${sessionId}`, { event: 'decision_pending', decision: pending });
      this.onDecision?.(sessionId);
      // No sleep timer is armed for this: a parked decision has no deadline,
      // mirroring the Claude SDK, whose promise has none either.
      this.setStatus(sessionId, 'needs_input');
      // AFTER the park, and only after: the browser's card is what owns this
      // decision, and the editor is offered as a second way to answer the
      // same one. Nothing below can stop the card from appearing, and
      // nothing here is awaited.
      this.offerReview(sessionId, pending, request);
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
    { action, input }: DecisionRequest,
  ): void {
    const ide = this.ide;
    const s = this.sessions.get(sessionId);
    // Only an ordinary permission ask. A question is the model asking the
    // human something and a plan is not a file, so neither is a diff.
    if (!ide || !s || pending.kind !== 'permission') return;
    const cwd = s.attempt.cwd;
    if (!ide.offers(cwd, action, input)) return;

    const controller = new AbortController();
    // Re-read rather than closing over `s.decision`: a settle may already
    // have happened between the park and here, in which case there is
    // nothing to attach the review to and nothing to open.
    const parked = s.decision;
    if (!parked || parked.pending.id !== pending.id) return;
    parked.review = controller;

    void ide
      .review({ cwd, action, input, decisionId: pending.id, signal: controller.signal })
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
        allowed: false,
        message: verdict.message || DENIED_MESSAGE,
        byUser: true,
        ...(verdict.message ? { reason: verdict.message } : {}),
      });
    } else {
      this.settleDecision(sessionId, {
        allowed: true,
        // Present only for a hand-edit in the diff tab. A plain approval
        // carries none, exactly as the browser's does: approving a tool must
        // not rewrite what it was asked to do.
        ...(verdict.updatedInput ? { input: verdict.updatedInput } : {}),
        byUser: true,
      });
    }
    this.resumeAfterAnswer(sessionId);
    return true;
  }

  /**
   * Hands a settled permission prompt to `onPermissionWait`. A user's refusal
   * is marked `byUser` on every route that has one; any other deny is the
   * prompt being cut short — an abort, an interrupt, the session ending.
   */
  private reportPermissionWait(
    sessionId: string,
    pending: PendingDecision,
    toolName: string,
    agent: DecisionRequest['agent'],
    result: DecisionResult,
  ): void {
    if (!this.onPermissionWait) return;
    const outcome =
      result.allowed
        ? 'allowed'
        : result.byUser
          ? 'denied'
          : 'aborted';
    try {
      this.onPermissionWait(sessionId, {
        toolUseId: pending.id,
        agentToolUseId: agent?.call() ?? null,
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
  private settleDecision(sessionId: string, result: DecisionResult): boolean {
    if (!this.settleSlot(sessionId, 'decision', result)) return false;
    // A view still waiting behind it is what every client shows again.
    const view = this.sessions.get(sessionId)?.viewWait;
    if (view) this.hub.publish(`session:${sessionId}`, { event: 'decision_pending', decision: view.pending });
    return true;
  }

  /** Settles this session's waiting view, if it has one, as `settleDecision` does a decision. */
  private settleView(sessionId: string, result: DecisionResult): boolean {
    return this.settleSlot(sessionId, 'viewWait', result);
  }

  /** Settles both: what an interrupt, a stop or the session's end does to whatever is parked. */
  private settleParked(sessionId: string, result: DecisionResult): void {
    // The view first, so the decision's settle finds no view to show again.
    this.settleView(sessionId, result);
    this.settleDecision(sessionId, result);
  }

  private settleSlot(sessionId: string, slot: 'decision' | 'viewWait', result: DecisionResult): boolean {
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
      parked.pending.kind === 'question' && result.allowed
        ? questionAnswersOf(result.input)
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
    this.settleView(sessionId, { allowed: false, message: 'Superseded by a newer request.' });
    const pending: PendingDecision = {
      id: toolUseId,
      kind: 'view',
      input: { viewId: view.viewId, title: view.title },
      createdAt: Date.now(),
      toolName: VIEW_TOOL,
      // The view's own name: every client builds its sentence around it.
      title: view.title,
    };
    return this.parkBehind(sessionId, s, pending, signal).then((result) => viewResultOf(view.viewId, result));
  }

  /**
   * Asks the user whether one of Orbital's own tools may go on, on the
   * permission card of its call, in every permission mode: a mode answers for
   * what the agent does, not for what the user keeps to themselves. It waits
   * as a view does, behind any other ask and cancelled by none, and no agent
   * answers it (`usersOnly`).
   */
  askConsent(
    sessionId: string,
    ask: { id: string; toolName: string; title: string; description: string; input: Record<string, unknown>; signal?: AbortSignal },
  ): Promise<DecisionResult> {
    const s = this.sessions.get(sessionId);
    if (!s) return Promise.resolve({ allowed: false, message: 'The session is not running.' });
    if (s.viewWait) return Promise.resolve({ allowed: false, message: 'Something else of yours already waits for the user.' });
    const { signal, ...shown } = ask;
    return this.parkBehind(sessionId, s, { ...shown, kind: 'permission', action: { kind: 'other' }, usersOnly: true, createdAt: Date.now() }, signal);
  }

  /** Parks in the slot behind the session's decision (`viewWait`), until it is answered or `signal` is aborted. */
  private parkBehind(sessionId: string, s: ManagedSession, pending: PendingDecision, signal?: AbortSignal): Promise<DecisionResult> {
    return new Promise((resolve) => {
      if (signal?.aborted) {
        resolve({ allowed: false, message: 'The request was aborted.' });
        return;
      }
      const onAbort = () => this.settleView(sessionId, { allowed: false, message: 'The request was aborted.' });
      signal?.addEventListener('abort', onAbort, { once: true });
      s.viewWait = {
        pending,
        settle: (result) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(result);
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

  /** The generated view or the consent this session waits on, or `null`, whether or not a decision is parked in front of it. */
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
        allowed: true,
        // A map that happens to hold one `value` key is still a map of answers here.
        input: { ...input, answers: answer },
      });
      this.resumeAfterAnswer(sessionId);
      return true;
    }

    if (!isDecisionVerdict(answer)) return false;
    if (!answer.approved) {
      const reason = answer.message?.trim();
      this.settleDecision(sessionId, {
        allowed: false,
        message: reason || DENIED_MESSAGE,
        byUser: true,
        ...(reason ? { reason } : {}),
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
      allowed: true,
      byUser: true,
      ...(answer.forSession === true && parked.pending.offersSession ? { forSession: true } : {}),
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
    if (this.waitingView(sessionId)?.kind === 'permission') {
      if (!isDecisionVerdict(answer)) return false;
      const reason = answer.message?.trim();
      this.settleView(sessionId, answer.approved
        ? { allowed: true, byUser: true }
        : { allowed: false, message: reason || DENIED_MESSAGE, byUser: true, ...(reason ? { reason } : {}) });
      this.resumeAfterAnswer(sessionId);
      return true;
    }
    if (isViewValue(answer)) {
      this.settleView(sessionId, { allowed: true, input: { [VIEW_VALUE_KEY]: answer.value } });
    } else if (isDecisionVerdict(answer) && !answer.approved) {
      const words = answer.message?.trim();
      this.settleView(
        sessionId,
        words
          ? { allowed: true, input: { [VIEW_TYPED_KEY]: answer.message } }
          : { allowed: false, message: 'The user closed the view without sending anything.' },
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
    if (!s?.modes.plan || s.attempt.permissionMode !== s.modes.plan.mode) return;
    const { approvedInto } = s.modes.plan;
    void s.agent?.setMode?.(approvedInto).catch(() => {});
    s.attempt.permissionMode = approvedInto;
    this.onPermissionMode?.(sessionId, approvedInto);
  }

  /**
   * Sends one turn, or settles the parked decision with it. Returns the uuid
   * the turn's entry is written under — a rewind names the turn by it before
   * the file is read again — and null when no turn was started. `by` is a
   * message from another session, under the uuid its sender is recorded by.
   */
  send(sessionId: string, text: string, attachments?: string[], by?: { uuid: string; from: SenderSession }): string | null {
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
    // Another session's words are not the user's answer to what only they answer: they wait as a message.
    const consentWaits = by !== undefined && !s.decision && s.viewWait?.pending.usersOnly === true;
    if (parked && text && !consentWaits) {
      if (parked.pending.kind === 'question') {
        // Every question gets the same text — the web client routes per
        // question before it ever posts here, and this is the fallback for
        // the race and for the API.
        const answers: Record<string, string> = {};
        for (const question of decisionQuestions(parked.pending.input)) answers[question] = text;
        this.settleDecision(sessionId, {
          allowed: true,
          input: { ...parked.pending.input, answers },
        });
      } else if (parked.pending.kind === 'view') {
        // A waiting view is answered in words as a question is: the text
        // becomes the tool's result (spec 2026-11-18-generated-views-design
        // § The bridge).
        this.settleView(sessionId, { allowed: true, input: { [VIEW_TYPED_KEY]: text } });
      } else {
        // The CLI's own "No, and tell Claude what to do differently". Typing
        // instead of clicking approve is a refusal with a reason in it, never
        // an approval — the one reading under which a stray keystroke cannot
        // authorise anything (spec § Answering).
        const refusal: DecisionResult = { allowed: false, message: text, byUser: true, reason: text };
        if (parked === s.decision) this.settleDecision(sessionId, refusal);
        else this.settleView(sessionId, refusal);
      }
      // The settle resumes the turn the ask paused — same mark as the send
      // below.
      s.turnEnded = false;
      this.resumeAfterAnswer(sessionId);
      return null;
    }
    const uuid = by?.uuid ?? randomUUID();
    const turn = this.userTurn(text, attachments, uuid);
    // Nothing to say: leave the session exactly as it was. Flipping it to
    // `working` first would strand it there — no turn is running, so no
    // `result` is coming to move it back.
    if (!turn) return null;
    if (s.danglingCall === 'left') s.danglingCall = 'resetAtTurnEnd';
    // Null the handle, not just clear it — a cleared-but-retained handle is a
    // dangling reference to a timer that can never fire again.
    if (s.sleepTimer) clearTimeout(s.sleepTimer);
    s.sleepTimer = null;
    // A turn is starting, and this is the one place that knows it before the
    // stream does. Without the mark, a task event landing in the gap before
    // the CLI's first frame would run `settleStatus` against a session that
    // still looked finished and snap it back to `needs_input`.
    const behindHeldTurn = this.onlyHeld(s);
    // Its own turn's result is then the one after the turn in flight.
    const inFlight = !s.turnEnded;
    // A turn is starting; the cancelled one's end is its `result`'s to make.
    this.clearHoldCancelTimer(s);
    s.turnEnded = false;
    s.turnPrompt = text;
    this.setStatus(sessionId, consentWaits ? 'needs_input' : 'working');
    s.agent?.send(turn);
    const sent = this.noteSentTurn(s, uuid, text, attachments, inFlight, by?.from);
    // Held behind the turn in flight, it reaches every open client now, from
    // whichever path sent it — the control API's, a harness's, a limit
    // wait's — and not only once one reads the transcript again.
    if (inFlight) {
      this.hub.publish(`session:${sessionId}`, { event: 'message', message: { ...sent, id: `${SENT_TURN_PREFIX}${uuid}` } });
    }
    // The agent holds it until the turn is released; the notice says it waits.
    if (behindHeldTurn) s.messageBehindHeldTurn ??= text;
    if (inFlight && s.hold) {
      s.messagesBehindHold.push(uuid);
      if (behindHeldTurn) s.messagesBehindHeldTurn.push(uuid);
      this.publishHoldNotice(sessionId, s);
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
   * (`promptBehindHeldTurn`), which is no turn end to the callbacks.
   */
  private async cancelHold(sessionId: string, s: ManagedSession): Promise<void> {
    // A second press while the first is on its way could stop the turn
    // that follows.
    if (s.holdCancelling) return;
    s.holdCancelling = true;
    const results = s.results;
    try {
      await s.agent?.cancelHold?.();
    } finally {
      s.holdCancelling = false;
    }
    if (this.sessions.get(sessionId) !== s) return;
    if (s.results !== results || s.promptBehindHeldTurn !== null || s.turnEnded) return;
    const timer = setTimeout(() => {
      s.holdCancelTimer = null;
      if (this.sessions.get(sessionId) !== s || s.results !== results || s.turnEnded) return;
      this.endCutTurn(sessionId, s);
    }, this.stopHookCancelResultMs);
    (timer as unknown as { unref?: () => void }).unref?.();
    s.holdCancelTimer = timer;
  }

  /**
   * The slash commands this session's CLI will actually honour, or `null` when
   * there is no live query to ask (an ended session, or one this process never
   * ran). The route treats `null` as its cue to answer from the filesystem
   * catalog alone — see spec 2026-09-20-composer-design § Server.
   */
  async commands(sessionId: string): Promise<SessionCommand[] | null> {
    const s = this.sessions.get(sessionId);
    if (!s) return null;
    return (await s.agent?.commands?.()) ?? null;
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
    const notice = running?.hold?.notice;
    const heldOnly = running !== undefined && notice?.hook.cancellable === true && this.onlyHeld(running);
    if (opts.stopHookNotice !== undefined && (!heldOnly || notice?.id !== opts.stopHookNotice)) return;
    if (running && heldOnly) {
      await this.cancelHold(sessionId, running);
      return;
    }
    // Nothing is auto-answered on the user's behalf: an interrupted ask
    // is a denied one, and its card locks unanswered.
    this.settleParked(sessionId, { allowed: false, message: 'The user interrupted.' });
    const s = this.sessions.get(sessionId);
    if (s) {
      // What waited behind a held turn is dropped with it, not handed over.
      s.messageBehindHeldTurn = null;
      s.promptBehindHeldTurn = null;
    }
    await s?.agent?.interrupt();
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
    return (await this.sessions.get(sessionId)?.agent?.stopTask?.(taskId)) ?? false;
  }

  /**
   * The full `/context` breakdown of a session this Runner holds a live query
   * for, asked on the side (`SessionControls.contextReport`): no turn, no message, nothing
   * in the transcript.
   */
  async contextReport(sessionId: string): Promise<TakenContextReport> {
    const agent = this.sessions.get(sessionId)?.agent;
    if (!agent) return { error: 'not_running' };
    return (await agent.contextReport?.()) ?? { error: 'unsupported' };
  }

  /** The `Bash`/`Monitor` call with this `tool_use` id, as this session's stream carried it. */
  launchingCall(sessionId: string, toolUseId: string): LaunchingCall | undefined {
    return this.sessions.get(sessionId)?.agent?.launchingCall?.(toolUseId);
  }

  /**
   * Changes the model for this session's next turn. The SDK keeps the
   * conversation — only what serves it changes — which is why the UI can
   * promise "context is kept".
   */
  async setModel(sessionId: string, model: string, effort?: string): Promise<void> {
    const s = this.sessions.get(sessionId);
    if (!s) throw new Error(`session ${sessionId} is not active`);
    await s.agent?.setModel?.(model, effort);
  }

  /**
   * Changes the permission mode of a running session. Unlike a model switch
   * it applies at once — the CLI consults the mode on the next tool call,
   * mid-turn included. `attempt.permissionMode` follows, because `decide()`
   * reads it to wave permission asks through under a mode that never asks.
   */
  async setPermissionMode(sessionId: string, mode: PermissionMode): Promise<void> {
    const s = this.sessions.get(sessionId);
    if (!s) throw new Error(`session ${sessionId} is not active`);
    await s.agent?.setMode?.(mode);
    s.attempt.permissionMode = mode;
  }

  /** The session this Runner runs, or the `setModel` error for one it does not. */
  private activeSession(sessionId: string): ManagedSession {
    const s = this.sessions.get(sessionId);
    if (!s) throw new Error(`session ${sessionId} is not active`);
    return s;
  }

  /** The MCP controls of a session this Runner runs, or an error — never a silent no-op. */
  private mcpOf(sessionId: string): McpControls {
    const mcp = this.activeSession(sessionId).agent?.mcp;
    if (!mcp) throw new Error('this session has no MCP servers to control');
    return mcp;
  }

  /**
   * The session's MCP servers as the `/mcp` dialog lists them (spec
   * 2026-10-01-mcp-servers-in-the-session-design § Runner). A call that
   * throws or outlasts `MCP_STATUS_TIMEOUT_MS` is an error.
   */
  async mcpServers(sessionId: string, timeoutMs = MCP_STATUS_TIMEOUT_MS): Promise<McpServerRow[]> {
    const s = this.activeSession(sessionId);
    const config = this.mcpConfig?.(s.attempt.cwd, sessionId);
    return this.mcpOf(sessionId).servers(config, timeoutMs);
  }

  async reconnectMcpServer(sessionId: string, name: string): Promise<void> {
    await this.mcpOf(sessionId).reconnect(name);
  }

  /**
   * Switches one MCP server on or off. The CLI persists it for the whole
   * project (adr the-mcp-toggle-is-project-wide). Orbital's own server is
   * refused here, not only hidden in the UI: without it a session cannot
   * spawn sessions.
   */
  async toggleMcpServer(sessionId: string, name: string, enabled: boolean): Promise<void> {
    if (name === ORBITAL_MCP_SERVER) throw new Error(`the ${ORBITAL_MCP_SERVER} MCP server cannot be switched`);
    await this.mcpOf(sessionId).toggle(name, enabled);
  }

  /**
   * Starts the login of a server that needs one and answers the URL the user
   * finishes it at. The CLI catches the browser's callback itself, so the
   * server connects without Orbital in the loop; a login that would need
   * Orbital to relay the callback is refused, not half-started.
   */
  async mcpLogin(sessionId: string, name: string): Promise<{ authUrl: string }> {
    return this.mcpOf(sessionId).login(name);
  }

  /** Makes the running session connect a server just added to its config (spec § Verify first, 2). */
  async reloadMcpConfig(sessionId: string): Promise<void> {
    await this.mcpOf(sessionId).reload();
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
    this.settleParked(sessionId, { allowed: false, message: 'The session ended.' });
    this.release(sessionId, s); // closes the input stream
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
    const agent = s?.agent ?? null;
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
    if (s && s.status === 'working' && agent) {
      await within(agent.interrupt({ stopping: true }).catch(() => {}), timeoutMs / 4);
    }
    await this.stop(sessionId);
    if (await within(exit, timeoutMs / 2)) return;
    agent?.kill();
    if (await within(exit, timeoutMs / 2)) return;
    throw new Error(`the session's process did not exit within ${timeoutMs / 1000} s`);
  }

  /** Whether the session was let go and its process is still there. */
  isExiting(sessionId: string): boolean {
    return this.exits.has(sessionId) && !this.sessions.has(sessionId);
  }

  private noteSentTurn(s: ManagedSession, uuid: string, text: string, attachments: string[] | undefined, inFlight: boolean, from?: SenderSession): ChatMessage {
    const images = (attachments ?? []).flatMap((ref) => this.images?.entry(ref) ?? []);
    const row: ChatMessage = {
      id: `${QUEUED_TURN_PREFIX}${uuid}`,
      role: 'user',
      text,
      timestamp: new Date().toISOString(),
      uuid,
      ...(from ? { fromSession: from } : {}),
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
    s.messagesBehindHold = s.messagesBehindHold.filter((uuid) => s.sentTurns.has(uuid));
    s.messagesBehindHeldTurn = s.messagesBehindHeldTurn.filter((uuid) => s.sentTurns.has(uuid));
    return [...s.sentTurns.values()].map((t) => t.row);
  }

  /**
   * The live notice a client opening the session should draw — the running
   * hooks' while it is up — or null. The topic carries only its changes.
   */
  liveNotice(sessionId: string): ChatMessage | null {
    const s = this.sessions.get(sessionId);
    return s ? this.holdNoticeOf(s) : null;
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
    return s.agentBusy || this.hasLiveBackgroundWork?.(sessionId) === true;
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

  /** How many sessions this Runner holds, or those among them `of` picks, are `busy`: what an update of this server would cut off. */
  busyCount(of: (sessionId: string) => boolean = () => true): number {
    return this.active().filter((id) => this.busy(id) && of(id)).length;
  }
}
