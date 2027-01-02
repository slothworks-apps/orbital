import { limitsAccountKey } from '@orbital/shared/limits';
import { asksForHuman } from '@orbital/shared/parked';
import { AUTO_COMPACT_COMMAND, AUTO_COMPACT_KEY, isAutoCompactCommand } from '@orbital/shared/autoCompact';
import { TAGS_TOPIC, type TagsChangedFrame } from '@orbital/shared/tags';
import type { ContextReportAnswer } from '@orbital/shared/contextReport';
import { isSharedSetting } from '@orbital/shared/sharedSettings';
import { UPDATE_CHANNEL_KEY } from '@orbital/shared/updateChannel';
import { PROGRESS_TOOL } from '@orbital/shared/progress';
import {
  CODEX_ENABLED_KEY, CODEX_PATH_KEY, DEFAULT_PROVIDER, HISTORY_UNAVAILABLE, INVALID_EFFORT, PROVIDER_UNAVAILABLE, STILL_OPEN,
  type Capabilities, type Capability, type LastUsed,
} from '@orbital/shared/providers';
import type { SenderSession } from '@orbital/shared/sessionMessages';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { and, desc, eq, inArray, ne, notInArray, or, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { derivedTitle } from '../transcript/parser.js';
import { UNOWNED_CLAUDE_DIR_ID } from '../claudeDirs/paths.js';
import { TranscriptReader } from '../transcript/reader.js';
import { presentBranch, withSentRewinds, type BranchRead } from '../transcript/rewind.js';
import { RewindStore, type PendingRewind } from '../rewind/store.js';
import { effectiveTagIds, regenerateRuleTags, matchRule } from '../tags/rules.js';
import { registerForkRoutes } from '../fork/routes.js';
import type { HandoffOutcome } from '../fork/summary.js';
import { findTranscript, type TranscriptStaging } from '../fork/transcript.js';
import { GitCommands } from '../worktree/git.js';
import { deleteTag } from '../tags/sharedTags.js';
import { expandHome, isExistingDirectory } from '../paths.js';
import {
  NamedPathCache, readFilePreview, readImageFile, readInSandboxes, resolveForSession, sessionTranscriptFiles,
} from '../files/preview.js';
import type { WorkingTrees } from '../git/workingTrees.js';
import { completeFilePath } from '../files/complete.js';
import { findByName, ListingCache } from '../files/findByName.js';
import { isBareFileName } from '@orbital/shared/paths';
import { createDirectory, directoryState, listDirs } from '../files/directory.js';
import { locateOnDisk } from '../media/items.js';
import { SubagentMedia, sessionMedia, type SessionMediaContext } from '../media/sessionMedia.js';
import { VIEWS_CDN_HOSTS_KEY, VIEWS_ENABLED_KEY, VIEW_SEND_MAX_BYTES, readCdnHosts, viewValueBytes } from '@orbital/shared/views';
import { ARMED_ALERTS_ENABLED_KEY } from '@orbital/shared/alerts';
import { viewMediaItems, type ViewsService } from '../views/service.js';
import { registerViewRoutes } from '../views/routes.js';
import { registerNoteRoutes } from '../notes/routes.js';
import type { NotesService } from '../notes/service.js';
import { mergeAlertRows, type AlertsService } from '../alerts/service.js';
import { registerAlertRoutes } from '../alerts/routes.js';
import { OpenTabsReader } from '../files/openTabs.js';
import { collectCommands, findCommandFile, type CatalogCommand } from '../commands/catalog.js';
import type { OrbitalDb } from '../db/database.js';
import {
  compactionFailures,
  crewMembers,
  sessionColumns,
  sessions,
  sessionTags,
  settings as settingsTable,
  tagColumns,
  tagRuleColumns,
  tagRules,
  tags,
} from '../db/schema.js';
import {
  SENT_TURN_PREFIX,
  decisionQuestions,
  type DecisionAnswer,
  type Runner,
  type SimulatedCompactionOutcome,
} from '../runner/runner.js';
import type { ArchiveOutcome, ListedSession } from '../runner/sessionsTools.js';
import { memberSpawnNote, unknownTagMessage, type SpawnApplied, type Spawner } from '../runner/spawnTool.js';
import { beforeCut, mergeCompactionFailures, type CompactionFailureRecord } from '../transcript/compaction.js';
import { RETENTION_KEY, deleteSessions } from '../retention.js';
import { keepContextReport, keptContextReport } from '../contextReport/store.js';
import type { LiveSessions } from '../watcher/registry.js';
import { endCli, type EndCliOutcome } from '../watcher/endCli.js';
import type { Hub } from './hub.js';
import { harnessGateOf, shapingMany, sourceOf, statusOf, toApiSession, type ApiSession } from './shape.js';
import type { GitStore } from '../git/store.js';
import { LINES_SETTING, PR_SETTING, type BranchStatusStore } from '../git/branchStatusStore.js';
import type { DeliveryStore } from '../git/deliveryStore.js';
import { DELIVERY_SETTING } from '@orbital/shared/delivery';
import type { IdeStore } from '../ide/store.js';
import type { SubagentStore, SubagentTranscripts } from '../transcript/subagents.js';
import type { BackgroundTaskStore } from '../transcript/backgroundTasks.js';
import { OUTPUT_TAIL_BYTES, readOutputTail } from '../files/taskOutput.js';
import { SESSION_TIPS } from '../runner/sessionInstructions.js';
import type { ChatMessage, ErrorKind, PermissionMode, SessionPurpose, SessionRow, TagRule } from '../types.js';
import type { ModelCatalog, SettingsStore } from '../models/catalog.js';
import type { ErrorLog } from '../errors/log.js';
import type { ImageStore } from '../images/store.js';
import type { FileStore } from '../files/store.js';
import { NAME_SESSIONS_KEY, type SessionTitler } from '../titler/titler.js';
import type { HarnessService } from '../harness/service.js';
import { MessageSenders } from '../messages/senders.js';
import type { HiddenSessions } from '../providers/hidden.js';
import { PROGRESS_LIST_ENABLED_KEY, type ProgressService } from '../progress/service.js';
import { refusedBody, registerHarnessRoutes, type CarryHarness, type LaunchHarness } from './harness.js';
import type { KeptSessionStats } from '../stats/keptStats.js';
import { registerStatsRoutes } from './stats.js';
import { registerMcpRoutes } from './mcp.js';
import { registerGalaxyRoutes } from './galaxies.js';
import { GalaxyService } from '../galaxies/service.js';
import { CREW_ENABLED_KEY, CREW_ORBITAL, type CrewTemplateBody } from '@orbital/shared/crew';
import { STANDING_ENABLED_KEY } from '@orbital/shared/standing';
import { notARound } from '../standing/hidden.js';
import { addRoundTree } from '../standing/trees.js';
import type { StandingService } from '../standing/service.js';
import { registerStandingRoutes } from './standing.js';
import { CrewRefusal, type CrewService } from '../crew/service.js';
import { agentFiles, type CrewTemplates } from '../crew/templates.js';
import { CREW_MEMBER_REFUSAL, pickedTemplate, registerCrewRoutes } from './crew.js';
import { HOUSTON_PROJECTS, HOUSTON_SESSIONS_READ, registerHoustonRoutes, type AskHouston } from '../houston/routes.js';
import { registerTerminalRoutes } from './terminals.js';
import { registerLoginRoutes } from './logins.js';
import { registerWorktreeRoutes } from './worktree.js';
import { registerRelocationRoutes } from './relocation.js';
import { PendingMoves } from '../relocation/relocation.js';
import { FOLDER_MISSING_MESSAGE } from '@orbital/shared/relocation';
import { LaunchReplays, type LaunchAnswer } from './launchReplays.js';
import { WorktreeService, type BranchNamer, type LaunchCheck } from '../worktree/service.js';
import { SetupFailure, SetupService, SetupStore, firstPhaseOf } from '../worktree/setup.js';
import { repoOfWorktreeDir, type EndSessionResult, type LaunchHarnessPlan, type SetupActionRefusal, type SetupHarness, type SetupLaunchSettings } from '@orbital/shared/worktree';
import type { LoginService } from '../login/service.js';
import type { TerminalStore } from '../terminal/store.js';
import { recordDecisions, serverFile, undecidedServers, type McpjsonDecisions } from '../mcp/mcpjson.js';
import { dbFingerprints } from '../mcp/approvals.js';
import type { McpConfig } from '../mcp/config.js';
import { registerRemoteRoutes } from './remoteRoutes.js';
import { memberHasGrant, memberRefusal, parseGrants } from '../remote/grants.js';
import { DEVICE_HEADER, callerSession, isControlRequest } from '../remote/inject.js';
import type { DeliveryOutcome } from './delivery.js';
import type { Presence } from '../remote/presence.js';
import type { RemoteService } from '../remote/service.js';
import { buildWalkthrough } from '../walkthrough/spine.js';
import { readSubagentMessages, subagentDirOf } from '../walkthrough/subagents.js';
import { StampedCache, dirStamp, fileStamp } from '../transcript/stampedCache.js';
import { buildNarrateDigest } from '../walkthrough/digest.js';
import { narrationFields } from '../walkthrough/narration.js';
import type { Narrator } from '../walkthrough/narrator.js';
import type { Spine, Walkthrough } from '../walkthrough/types.js';
import type { LimitsService } from '../limits/service.js';
import { registerSharedSettingsRoutes, type SharedSettingsSync } from '../settings/sharedSettings.js';
import { createIssue, ghLogin, MAX_BODY_CHARS, MAX_TITLE_CHARS, type IssueResult } from '../issues/github.js';
import { hasBrew } from '../git/branchStatus.js';
import { hostOsVersion } from '../remote/osVersion.js';
import { findSimilarIssues, type SimilarIssue } from '../issues/similar.js';
import type { DuplicateCheck } from '../issues/duplicates.js';
import { AUTO_CONTINUE_KEY, CONTINUE_TEXT_KEY } from '../limits/logic.js';
import type { BrowserBridge } from '../browser/bridge.js';
import { BROWSER_BRIDGE_SETTING } from '../browser/protocol.js';
import { DICTATION_SETTING } from '@orbital/shared/dictation';
import type { Dictation } from '../dictation/routes.js';
import {
  NOTIFICATION_SETTING_KEYS, NOTIFICATIONS_TIP_ENDED, NOTIFICATIONS_TIP_KEY,
} from '@orbital/shared/notifications';
import { keepBooks } from '../conversation/bookkeeping.js';
import { ProviderConversations, conversationSources } from '../conversation/provider.js';
import { choiceRefusal, effortOn } from './launchChoice.js';
import { childMode } from '../providers/modes.js';
import { launchMode, resumeOn } from './launchMode.js';
import { refusalBody, registerProviderGuard, sessionRefusal, turnNeed } from './providerGuard.js';
import {
  LAST_CLAUDE_DIR_KEY,
  lastProfileKey,
  providerOfDefaultKey,
  isClaudes,
  type ClaudeDirContext,
  type ClaudeDirsService,
} from '../claudeDirs/service.js';

export interface RouteContext {
  /** Crews; absent, there are none. */
  crew?: CrewService;
  crewTemplates?: CrewTemplates;
  /** Standing agents; absent, there are none. */
  standing?: StandingService;
  /** Who sent the messages other sessions wrote; absent, this device is in no group. */
  senders?: MessageSenders;
  /** The sessions no client is shown; absent, there are none. */
  hidden?: Pick<HiddenSessions, 'providers'>;
  /** The conversations providers keep; absent, the routes' own. */
  conversations?: ProviderConversations;
  /** Counts what the stats of their sessions still lack. */
  keptStats?: Pick<KeptSessionStats, 'catchUp'>;
  db: OrbitalDb;
  /** The learned model → context-window map, as `ShapeContext` takes it. */
  contextWindows?: () => Record<string, number>;
  registry: LiveSessions;
  runner: Runner;
  /**
   * The configured Claude directories and each one's running context (spec
   * 2026-10-04-multiple-claude-directories-design). A directory's path is
   * where the command catalog's user and plugin halves live (spec
   * 2026-09-20-composer-design § Command catalog); its context holds its
   * model catalog.
   */
  claudeDirs: ClaudeDirsService<RouteClaudeDirContext>;
  /** A session's transcript file, under its own Claude directory's `projects/`. */
  transcriptPath(sessionId: string, projectDir: string, claudeDirId: number): string;
  hub: Hub;
  /** Content-addressed transcript image store + the directory it serves
   * from (spec: 2026-09-18-transcript-images-design). */
  images: ImageStore;
  imagesDir: string;
  /** Composer attachments that are not images, read by the agent by path
   * (spec: 2026-10-01-file-attachments-design). */
  files: FileStore;
  subagents: SubagentStore;
  /** Git readings per working tree, cached and watched (spec
   * 2026-09-22-git-location-indicator-design). Read through `toApiSession`. */
  git: GitStore;
  /** Line changes and the PR per working tree, for trees a window has open
   * (spec 2026-09-30-branch-pr-and-line-changes-design). Read through
   * `toApiSession`. */
  branchStatus: BranchStatusStore;
  /** The pull request beside DONE (spec 2026-12-30-done-says-pull-request-design). Read through `toApiSession`. */
  delivery?: DeliveryStore;
  /** `update_channel` changed: a headless server writes it for the root updater; absent elsewhere. */
  updateChannelChanged?: () => void;
  /** The providers' settings changed: a switch, a path. */
  providersChanged?: () => void;
  /** Crew was switched on or off: members leave the lists, or come back to them. */
  crewSwitched?: () => void;
  /** The editors open on this machine, per workspace (spec
   * 2026-09-23-ide-bridge-design). Read through `toApiSession`, and directly
   * by the open-files route. */
  ide: IdeStore;
  /** The browser extension's bridge (spec 2026-11-05-browser-bridge-design); its switch is a setting. */
  browser?: BrowserBridge;
  /** Voice dictation (`dictation/routes.ts`); its own routes register apart, this follows the switch. */
  dictation?: Pick<Dictation, 'settingsChanged'>;
  /** The listings `GET /api/files/find` searches; a test injects its own lister. One of the routes' own without. */
  fileListings?: ListingCache;
  /** Every subagent's own transcript, keyed the same way `subagents` is — see
   * `SubagentTranscripts` (spec `2026-09-22-subagent-transcript-panel-design.md`
   * § 3). The panel's one read model. */
  subagentTranscripts: SubagentTranscripts;
  /** Every session's background tasks, with the output path each one's
   * output route may read (spec 2026-09-28-background-tasks-design §§ 2, 4). */
  backgroundTasks: BackgroundTaskStore;
  /** The user's own shells, per session (spec 2026-10-05-embedded-terminal-design). */
  terminals: TerminalStore;
  /** Every session's recent tool calls — the last 30 per session, fed from
   * tool_use blocks in the runner stream and transcript tails (spec
   * 2026-10-01-map-themes-design § 5). */
  recentTools: import('../transcript/recentTools.js').RecentToolsStore;
  errors: ErrorLog;
  /** Names a session from its own contents; here, only ever on demand. */
  titler: SessionTitler;
  /** The walkthrough's narrate queries and their stored rows (spec 2026-09-30-narrate-out-of-band-design). */
  narrator: Narrator;
  /** Harness templates and session checklists (spec 2026-09-30-session-harness-design). */
  harness: HarnessService;
  /** The mobile remote (spec 2026-09-30-mobile-remote-design § 3): its routes, and the settings hook. */
  remote: RemoteService;
  /** Whether the user is at the Mac, as the desktop app reports it. */
  presence?: Presence;
  /** Whether a session is another group member's: its composer's uploads are stored here, then sent on. */
  foreign?: (sessionId: string) => boolean;
  settings: { get(key: string): string; set(key: string, value: string): void };
  /** MCP config through `claude mcp`, and the read of `.claude.json` the edit form needs, for
   * one Claude directory (spec 2026-10-01-mcp-servers-in-the-session-design § Config). */
  mcpFor(claudeDirId: number): McpConfig;
  /**
   * The retention sweep (spec 2026-09-21-settings-sections-design § 4).
   * Injected rather than called directly because the sweep has to publish a
   * `remove` per deleted session, and `buildServer` is what owns the hub and
   * the tombstone ordering against the indexer.
   */
  retention: {
    /** Runs the stored policy now, returning the ids it removed. */
    sweep(): string[];
    /** What a candidate policy WOULD remove, for the confirmation. */
    preview(value: string): number;
  };
  /**
   * Whether the dev-only routes are registered — the compaction simulation
   * (spec 2026-09-28-context-compaction-design § Dev simulation). Off unless
   * the server runs from `npm run dev`; never on in the packaged app.
   */
  devTools?: boolean;
  /** Files an issue on Orbital's repository through `gh`; `createIssue` when absent. Tests swap it. */
  createIssue?: (issue: { title: string; body: string }) => Promise<IssueResult>;
  /** The GitHub account `gh` would file as; `ghLogin` when absent. Tests swap it. */
  ghLogin?: () => Promise<string | null>;
  /** Ends a terminal CLI for Take over; `endCli` when absent. Tests swap it, so none signals a real pid. */
  endCli?: (pid: number) => Promise<EndCliOutcome>;
  /** Issues on Orbital's repository like a title; `findSimilarIssues` when absent. Tests swap it. */
  findSimilarIssues?: (title: string) => Promise<SimilarIssue[] | null>;
  /** Houston's model call (`houston/ask.ts`), built in `index.ts` where the SDK is; absent, there is no `POST /api/command`. */
  askHouston?: AskHouston;
  /** A model's reading of which filed issues the draft repeats; built in `index.ts`, where the SDK is. */
  checkDuplicates?: (draft: { title: string; body: string }, model: string) => Promise<DuplicateCheck>;
  /**
   * How long a rewind waits for a stopped session's process to exit
   * (`Runner.stopAndWait`). Tests shorten it; the Runner's default otherwise.
   */
  rewindStopTimeoutMs?: number;
  /**
   * Usage limits: the probe's snapshot and the waits (spec
   * 2026-10-03-usage-limits-design). Absent, the limits routes are not
   * registered and no message is ever held for a reset.
   */
  limits?: LimitsService;
  /**
   * Logging a profile in from Orbital, and the sessions that continue once
   * it is back (spec 2026-10-21-log-in-from-orbital-design). Absent, the
   * login routes are not registered.
   */
  logins?: LoginService;
  /**
   * The key a session's orbital MCP tools carry into these routes
   * (`CONTROL_HEADER`). Absent, no request counts as a session's.
   */
  controlKey?: string;
  /**
   * Where each session works now (spec 2026-10-07-live-working-tree-design).
   * Absent, every session works in its home, and a file request's `cwd` is
   * never accepted.
   */
  trees?: WorkingTrees;
  /**
   * The progress lists (spec 2026-11-09-progress-list-design). Absent, no
   * session carries a figure.
   */
  progress?: ProgressService;
  /**
   * Generated views (spec 2026-11-18-generated-views-design). Absent, their
   * routes are not registered and the media list carries none.
   */
  views?: ViewsService;
  /**
   * Session notes (spec 2026-12-12-session-notes-design). Absent, their
   * routes are not registered and no session carries a note count.
   */
  notes?: NotesService;
  /**
   * Armed alerts (spec 2026-12-21-armed-alert-design). Absent, their routes
   * are not registered and no session carries a bell.
   */
  alerts?: AlertsService;
  /**
   * The settings the group shares (spec 2026-10-24-group-shared-settings-design):
   * a local change of one is stamped and pushed, and members read and push
   * them on `/api/settings/shared`. Absent, nothing is shared and those routes do not exist.
   * A session's own change (`CONTROL_HEADER`) stays on this device: it is neither stamped nor pushed.
   */
  sharedSettings?: Pick<
    SharedSettingsSync,
    'partner' | 'heardFrom' | 'grantsChanged' | 'list' | 'listTags' | 'receive' | 'changedLocally' | 'tagChangedLocally' | 'tagDeletedLocally'
  >;
  /**
   * Work in a worktree (spec 2026-11-02-work-in-a-worktree-design). Absent,
   * one is built over this context, naming branches with `nameBranch`.
   */
  worktrees?: WorktreeService;
  /** The launch's branch naming call; absent, every unnamed branch gets the temporary name. */
  nameBranch?: BranchNamer;
  /**
   * The setups of worktree launches (spec
   * 2026-11-09-worktree-setup-in-background-design), loaded at boot. Absent,
   * one is read from the db here.
   */
  setups?: SetupStore;
  /**
   * The moves waiting for their session's turn to end (spec
   * 2026-12-08-move-a-session-to-another-folder-design), told of every
   * status edge by the server. Absent, one is made here.
   */
  pendingMoves?: PendingMoves;
  /** `POST /api/sessions` on a group member, for `spawn_session`'s `machine` (spec 2026-10-19-member-grants-design § 3). */
  spawnOnMember?: (machine: string, body: Record<string, unknown>) => Promise<{ status: number; body: unknown }>;
  /**
   * Fork and handoff (spec 2026-11-29-fork-and-handoff-design): the handoff's
   * helper query, a fork sent to a member with its transcript, and where a
   * member's transcript is staged.
   */
  fork?: {
    writeHandoff: (sessionId: string, opts: { cwd: string; model: string | null; instructions: string }) => Promise<HandoffOutcome>;
    /** Why a member cannot start a session on a provider; null when it can. */
    memberRefuses?: (machine: string, provider: string) => Promise<{ status: number; body: unknown } | null>;
    forkOnMember?: (machine: string, transcript: Uint8Array, body: Record<string, unknown>) => Promise<{ status: number; body: unknown }>;
    staging: TranscriptStaging;
  };
}

/** What the routes use of one Claude directory's running context. */
export interface RouteClaudeDirContext extends ClaudeDirContext {
  models: Pick<ModelCatalog, 'list' | 'learnedContextWindows' | 'validate' | 'refresh'>;
}

/**
 * What a change of these settings sets off beyond the write, wherever the
 * change came from: a PATCH here, or a shared value taken from a member.
 */
export function settingsChangedEffects(
  keys: Iterable<string>,
  ctx: {
    db: OrbitalDb;
    limits?: Pick<LimitsService, 'settingsChanged'>;
    branchStatus: Pick<BranchStatusStore, 'settingsChanged'>;
    delivery?: Pick<DeliveryStore, 'settingsChanged'>;
    updateChannelChanged?: () => void;
    browser?: Pick<BrowserBridge, 'settingsChanged'>;
    alerts?: Pick<AlertsService, 'settingsChanged'>;
    dictation?: Pick<Dictation, 'settingsChanged'>;
    providersChanged?: () => void;
    crewSwitched?: () => void;
    standing?: Pick<StandingService, 'tick'>;
  },
): void {
  const changed = new Set(keys);
  // Turned off, every armed set is cleared without ringing (spec 2026-12-21-armed-alert-design § 11).
  if (changed.has(ARMED_ALERTS_ENABLED_KEY)) ctx.alerts?.settingsChanged();
  // A headless server points its apt source at the group's channel (spec
  // 2026-11-02-experimental-release-channel-design § On the Linux server).
  if (changed.has(UPDATE_CHANNEL_KEY)) ctx.updateChannelChanged?.();
  if (changed.has(AUTO_CONTINUE_KEY) || changed.has(CONTINUE_TEXT_KEY)) ctx.limits?.settingsChanged();
  // Without a reload: a switch turned off drops the field from the open
  // sessions, one turned on starts reading and fills it.
  if (changed.has(PR_SETTING) || changed.has(LINES_SETTING)) ctx.branchStatus.settingsChanged();
  if (changed.has(DELIVERY_SETTING)) ctx.delivery?.settingsChanged();
  // Turned off, the browser bridge drops every extension connected.
  if (changed.has(BROWSER_BRIDGE_SETTING)) ctx.browser?.settingsChanged();
  // Turned off, the transcriber stops at once rather than after its idle wait.
  if (changed.has(DICTATION_SETTING.enabled)) ctx.dictation?.settingsChanged();
  if (changed.has(CREW_ENABLED_KEY)) ctx.crewSwitched?.();
  // Turned off, the rounds stop now rather than at the next look.
  if (changed.has(STANDING_ENABLED_KEY)) void ctx.standing?.tick();
  if (changed.has(CODEX_ENABLED_KEY) || changed.has(CODEX_PATH_KEY)) ctx.providersChanged?.();
  // What sessions compacted against was measured under the old value; each
  // one's next turn says it again (spec 2026-12-30-auto-compact-window-design § The gauge).
  if (changed.has(AUTO_COMPACT_KEY)) ctx.db.update(sessions).set({ compactWindow: null }).run();
}

/** Whether a `views_cdn_hosts` value is a list `readCdnHosts` reads back unchanged; empty is none. */
export function cdnHostsRoundTrip(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  if (value.trim() === '') return true;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return false;
  }
  return JSON.stringify(readCdnHosts(value)) === JSON.stringify(parsed);
}

const SIMULATED_OUTCOMES = new Set<string>(['success', 'success_no_post_tokens', 'failed', 'failed_no_error']);

/** The longest compaction the simulation will play, in seconds. */
const SIMULATION_MAX_SECONDS = 600;

/**
 * Dev-only: plays a compaction on a running session through the Runner's own
 * message handler, so the UI can be exercised without a real failure. It sends
 * nothing to the CLI.
 */
function registerDevRoutes(app: FastifyInstance, ctx: RouteContext): void {
  app.post('/api/dev/sessions/:id/simulate-compaction', (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { outcome?: unknown; seconds?: unknown };
    const outcome = body.outcome ?? 'success';
    if (typeof outcome !== 'string' || !SIMULATED_OUTCOMES.has(outcome)) {
      return reply.code(400).send({ error: `outcome must be one of ${[...SIMULATED_OUTCOMES].join(', ')}` });
    }
    const seconds = body.seconds === undefined ? 5 : Number(body.seconds);
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > SIMULATION_MAX_SECONDS) {
      return reply.code(400).send({ error: `seconds must be between 0 and ${SIMULATION_MAX_SECONDS}` });
    }
    if (!ctx.runner.simulateCompaction(id, outcome as SimulatedCompactionOutcome, seconds)) {
      return reply.code(409).send({ error: 'session is not running in this server' });
    }
    return reply.code(202).send({ ok: true, outcome, seconds });
  });
}

/**
 * `/rewind`, which Orbital answers itself: the composer opens pick mode on it
 * and never sends it (spec 2026-09-29-rewind-design § Behaviour 1). Listed
 * for every session whatever the CLI reports, as the built-in it stands in
 * for; the catalog has no badge of Orbital's own.
 */
const REWIND_COMMAND: CatalogCommand = {
  name: 'rewind',
  description: 'Take the conversation back to before one of your messages',
  source: 'built-in',
};

/**
 * `/mcp`, which opens the MCP dialog and is never sent: the CLI has no
 * interactive `/mcp` under the SDK (spec
 * 2026-10-01-mcp-servers-in-the-session-design § Where it lives). Listed the
 * same way as `/rewind`.
 */
const MCP_COMMAND: CatalogCommand = {
  name: 'mcp',
  description: 'Servers for this session',
  source: 'built-in',
};

/**
 * The settings key holding the built-ins the CLI listed the last time a
 * session was live (ADR built-in-commands-are-remembered-across-restarts).
 */
const BUILT_IN_COMMANDS_KEY = 'cli_built_in_commands';

/**
 * Keeps a live list's built-ins for the times nothing is live. Orbital's own
 * commands are left out — they are added to every answer anyway, with
 * Orbital's descriptions. Written only when the list changed, because this
 * runs on every catalog fetch.
 */
function rememberBuiltIns(settings: SettingsStore, commands: CatalogCommand[]): void {
  const own = new Set(ORBITAL_COMMANDS.map((c) => c.name));
  const value = JSON.stringify(commands.filter((c) => c.source === 'built-in' && !own.has(c.name)));
  if (settings.get(BUILT_IN_COMMANDS_KEY) !== value) settings.set(BUILT_IN_COMMANDS_KEY, value);
}

/** The remembered built-ins; nothing when none were stored or the row is unreadable. */
function rememberedBuiltIns(settings: SettingsStore): CatalogCommand[] {
  const raw = settings.get(BUILT_IN_COMMANDS_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((c): c is CatalogCommand => typeof c?.name === 'string' && c.name !== '')
      : [];
  } catch {
    return [];
  }
}

/** The commands Orbital answers itself. */
const ORBITAL_COMMANDS = [REWIND_COMMAND, MCP_COMMAND];

/** What a session needs for each of Orbital's own commands to be listed. */
const ORBITAL_COMMAND_NEEDS: Record<string, Capability> = { [REWIND_COMMAND.name]: 'rewind', [MCP_COMMAND.name]: 'mcp' };

/** A session's command list with Orbital's own commands it can take, Orbital's descriptions winning. */
function withOrbitalCommands<T extends { name: string }>(commands: T[], capabilities: Capabilities): Array<T | CatalogCommand> {
  const own = new Set(ORBITAL_COMMANDS.map((c) => c.name));
  return [...commands.filter((c) => !own.has(c.name)), ...ORBITAL_COMMANDS.filter((c) => capabilities[ORBITAL_COMMAND_NEEDS[c.name]])]
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * A command list without what the CLI has and Orbital answers with a setting
 * (spec 2026-12-30-auto-compact-window-design § `/autocompact`). Left out of
 * the answer rather than of what is remembered: older lists hold it already.
 */
function offered<T extends { name: string }>(commands: T[]): T[] {
  return commands.filter((c) => c.name !== AUTO_COMPACT_COMMAND);
}

/** The only kinds `POST /api/errors` will accept, mirroring `ErrorKind`. */
const ERROR_KINDS = new Set<string>([
  'session_failed',
  'api_request',
  'render_crash',
  'transcript_gap',
]);

/** Served type per stored extension (the store writes `jpg`, never `jpeg`). */
export const IMAGE_CONTENT_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

/**
 * A v4 UUID in the one spelling `randomUUID()` produces: lowercase hex, `4`
 * opening the third group, `8`/`9`/`a`/`b` opening the fourth.
 *
 * This is the only shape the CLI accepts as `options.sessionId`
 * (`docs/decisions/runner-pins-the-session-id.md`), and it is what the server
 * has always minted — so a client-supplied id is held to exactly the same
 * standard rather than being trusted as an opaque string. Uppercase is
 * rejected too: `crypto.randomUUID()` never emits it in either runtime, and
 * the id goes on to be a primary key, a WS topic and a filename, each of
 * which would treat the two spellings as two different sessions.
 */
const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * Longest id `POST /api/models/validate` will spawn a CLI for. Real ids are
 * a few dozen characters; the cap only keeps arbitrary text off the CLI's
 * command line.
 */
const MODEL_ID_MAX_LENGTH = 100;

/**
 * An image store ref, the same shape `GET /api/images/:ref` serves: 64
 * lowercase hex characters and a whitelisted extension. A composer attachment
 * is named by the client, so it is held to exactly this — nothing else can
 * traverse, and nothing else could have been written by the store.
 */
export const IMAGE_REF_RE = /^[a-f0-9]{64}\.(png|jpg|gif|webp)$/;

/**
 * The ceiling on one composer attachment.
 *
 * 5 MB rather than the canvas's 10: the Anthropic API caps an image source at
 * roughly this, so a larger upload would be accepted here and then fail a turn
 * later inside the SDK, where nothing can explain it. Refusing at intake is the
 * honest server fact — see the spec's Deviations.
 */
export const ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;

/**
 * The ceiling on one attachment that rides by path instead (spec:
 * 2026-10-01-file-attachments-design). The agent opens it itself and never
 * reads it whole into the context, so the limit is only what one upload
 * should hold in memory.
 */
export const FILE_ATTACHMENT_MAX_BYTES = 100 * 1024 * 1024;

/** The media types the image store takes — what rides as an `image` block. */
const IMAGE_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/**
 * How many sessions' parsed transcripts (and, separately, walkthroughs) the
 * server keeps. A count rather than bytes, and a small one: the parsed form
 * of the largest transcripts runs to hundreds of megabytes of heap, and what
 * the cache is for is the session being paged through right now.
 */
export const TRANSCRIPT_CACHE_SESSIONS = 3;

/** How often one transcript is read whole again for pictures the image store dropped. */
const RESTORE_EVERY_MS = 10 * 60_000;

/**
 * How many (session, path) answers of "did the transcript name it" the file
 * viewer keeps. Each is a stamp and a boolean, so the cap can be generous:
 * it only has to outlast the paths of the sessions the user is reading.
 */
const NAMED_PATH_CACHE_ENTRIES = 512;

/**
 * How many distinct directories `GET /api/projects` answers. Generous on
 * purpose: the phone's New Session picker has no file system to browse, so
 * this list is every place it can start a session without typing a path.
 */
export const PROJECTS_LIMIT = 500;

/**
 * How many session rows `GET /api/projects` reads to find `PROJECTS_LIMIT`
 * directories. A bound on the scan, not on the answer: many sessions share
 * a directory, so the answer is usually far shorter than the scan.
 */
export const PROJECTS_SCAN_ROWS = 5000;

/**
 * How many distinct models `GET /api/models` lists as the directory's recent
 * ones — more than the widest row of cards holds (spec
 * 2026-11-27-recent-model-cards-design § How many cards).
 */
export const RECENT_MODELS_LIMIT = 8;
/** Sessions read, newest first, to find `RECENT_MODELS_LIMIT` distinct models. */
export const RECENT_MODELS_SCAN_ROWS = 500;

/**
 * A query parameter that bounds a read (`?limit=`, `?maxBytes=`): a positive
 * whole number, or null when it is absent or anything else — a bound the
 * caller got wrong is ignored rather than refused, so the read stays what it
 * is without one.
 */
function positiveIntParam(raw: unknown): number | null {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * Whether a body's `attachments` is anything other than a list of refs the
 * image store could have written. Absent is fine — most turns have none.
 *
 * Held to `IMAGE_REF_RE` here rather than trusted and handed on: the refs come
 * from the client, and the Runner turns each one into a filesystem read.
 */
function invalidAttachments(raw: unknown): boolean {
  if (raw === undefined || raw === null) return false;
  if (!Array.isArray(raw)) return true;
  return raw.some((ref) => typeof ref !== 'string' || !IMAGE_REF_RE.test(ref));
}

/**
 * The New Session question's answers (spec 2026-10-08-mcpjson-approval-design
 * § Server), or null when they are malformed: two arrays of non-empty names,
 * no name in both. `undefined` and `null` are absent — a client from before
 * the question — and read as no answers.
 */
function parseMcpjsonDecisions(raw: unknown): McpjsonDecisions | undefined | null {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { allow, deny } = raw as { allow?: unknown; deny?: unknown };
  const names = (v: unknown): v is string[] =>
    Array.isArray(v) && v.every((n) => typeof n === 'string' && n.trim() !== '');
  if (!names(allow) || !names(deny)) return null;
  if (allow.some((n) => deny.includes(n))) return null;
  return { allow, deny };
}

/**
 * `POST /api/sessions`'s `worktree`: undefined when absent, null when
 * malformed. An empty `branch` is absent: Orbital names it.
 */
function parseWorktreeRequest(raw: unknown): { base: string; branch?: string } | undefined | null {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { base, branch } = raw as { base?: unknown; branch?: unknown };
  if (typeof base !== 'string' || !base.trim()) return null;
  if (branch !== undefined && branch !== null && typeof branch !== 'string') return null;
  return typeof branch === 'string' && branch.trim() ? { base: base.trim(), branch: branch.trim() } : { base: base.trim() };
}

/** A rewind could not stop the process holding its session; the route answers 504. */
class RewindStopError extends Error {}

export function registerRoutes(app: FastifyInstance, ctx: RouteContext): void {
  const { db } = ctx;
  registerProviderGuard(app, { db, providers: () => ctx.runner.providers });
  const mcpjsonFingerprints = dbFingerprints(db);
  if (ctx.devTools) registerDevRoutes(app, ctx);
  registerRemoteRoutes(app, ctx.remote, ctx.presence, ctx.settings, (id) => ctx.sharedSettings?.grantsChanged(id));
  /**
   * One reader for the whole server, because its whole job is to hold a tab
   * list still for a moment across the burst of requests one `@` produces
   * (spec 2026-09-23-ide-bridge-design § Open files, for `@` completion).
   */
  const openTabs = new OpenTabsReader(ctx.ide);
  /** Sandbox listings for `GET /api/files/find`, held a moment across a press, a pick and a right-click. */
  const listings = ctx.fileListings ?? new ListingCache({
    onFailure: (dir, during, err) => {
      const message = err instanceof Error ? err.message : String(err);
      ctx.errors.record({
        source: 'server',
        kind: 'file_listing_failed',
        message: during === 'git'
          ? `git could not list ${dir} for a file name lookup; the directory was walked instead: ${message}`
          : `${dir} could not be listed for a file name lookup: ${message}`,
        detail: [err instanceof Error ? err.stack : null, (err as { stderr?: unknown })?.stderr]
          .filter((part): part is string => typeof part === 'string' && part !== '')
          .join('\n\n') || null,
        context: { dir, during },
      });
    },
  });
  /** Publishes one session's snapshot on `sessions`; nothing for an unknown id. */
  const publishSession = (id: string): void => {
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as SessionRow | undefined;
    if (row) ctx.hub.publish('sessions', { event: 'upsert', session: toApiSession(ctx, row) });
  };
  /** The groups of sessions (spec 2026-12-29-galaxy-design). */
  const galaxies = new GalaxyService({
    db,
    setting: (key) => ctx.settings.get(key),
    isOpen: (row) => statusOf(ctx, row) !== 'ended'
      && !ctx.hidden?.providers().includes(row.provider) && ctx.claudeDirs.shows(row.provider, row.claude_dir_id),
    branchOf: (row) => {
      const git = ctx.git.locate(row.cwd);
      return git && !git.detached && !git.defaultBranch ? git.ref : null;
    },
  });
  /** Parsed transcripts by path, so neither paging back nor a new message reads a file whole again. */
  const transcripts = new TranscriptReader(TRANSCRIPT_CACHE_SESSIONS, ctx.images);
  /** Pending and sent rewinds (spec 2026-09-29-rewind-design § Pending rewind). */
  const rewindStore = new RewindStore(db);
  /** Walkthrough spines by transcript path; selecting a session asks for one. */
  const spines = new StampedCache<Spine>(TRANSCRIPT_CACHE_SESSIONS);
  /** Which outside-cwd paths a session's transcripts named, for the file viewer. */
  const namedPaths = new NamedPathCache(NAMED_PATH_CACHE_ENTRIES);
  /** The file viewer's named-path check for one session row. */
  const namedBy = (id: string, row: SessionRow) =>
    namedPaths.forSession(id, ctx.transcriptPath(id, row.project_dir, row.claude_dir_id));
  /** Where a file request for this session is confined, in order; the home alone without a reader. */
  const sandboxesOf = (row: SessionRow, cwd: string | undefined): string[] =>
    ctx.trees?.sandboxes(row, cwd) ?? [row.cwd];
  /** The tree the session works in now; its home without a reader. */
  const workingDirOf = (row: SessionRow): string => ctx.trees?.workingDir(row) ?? row.cwd;
  /** The ids of the Claude directories configured now; a session of any other is hidden. */
  const configuredDirIds = () => ctx.claudeDirs.list().map((d) => d.id);
  /** A directory's path; one no longer configured reads as the one of Claude's that stands in for it. */
  const claudeDirPathOf = (id: number): string => (ctx.claudeDirs.get(id) ?? ctx.claudeDirs.claudesFor(id))?.path ?? '';
  /** A session's own directory while it is configured, else the one of Claude's that stands in for it — what a launch runs under. */
  const launchDirOf = (id: number): number =>
    ctx.claudeDirs.has(id) ? id : ctx.claudeDirs.claudesFor(id)?.id ?? ctx.claudeDirs.defaultId();
  /** Where a Claude session of no directory of its own goes: the default one, while that is Claude's. */
  const claudesDefaultId = (): number => ctx.claudeDirs.claudesFor(ctx.claudeDirs.defaultId())?.id ?? ctx.claudeDirs.defaultId();
  /** The provider of a session with a row. */
  const providerOf = (id: string | undefined): string | undefined =>
    id === undefined ? undefined : db.select({ provider: sessions.provider }).from(sessions).where(eq(sessions.id, id)).get()?.provider;
  /** The provider a new session under this directory runs on. */
  const providerOfDir = (id: number): string => ctx.claudeDirs.get(id)?.provider ?? DEFAULT_PROVIDER;
  /** The mode a sleeping session goes on in: its row's word, which the Runner checks and corrects on the row. */
  const modeOfRow = (row: SessionRow): PermissionMode => row.permission_mode ?? launchMode(ctx, row.provider, null);
  /** Whether a provider keeps its sessions' conversations itself, and so belongs to no directory of Claude's kind. */
  const keepsHistory = (provider: string): boolean => ctx.runner.providers.historyOf(provider) !== null;
  /**
   * The directory a new session of `provider` belongs to: `id` where that is
   * one of its own, else its default, else none, which a provider that keeps
   * its conversations itself can do without.
   */
  const dirFor = (provider: string, id: number): number =>
    ctx.claudeDirs.profileOf(provider, id)?.id ?? (keepsHistory(provider) ? UNOWNED_CLAUDE_DIR_ID : id);
  /** The sessions of a provider that is not switched off. */
  const ofShownProvider = () => notInArray(sessions.provider, ctx.hidden?.providers() ?? []);
  /** A crew's members are read from their lead, and listed nowhere. */
  const outsideCrews = () => ctx.crew?.isEnabled() ? notInArray(sessions.id, db.select({ id: crewMembers.sessionId }).from(crewMembers)) : undefined;
  /**
   * The sessions that are shown (`ClaudeDirsService.shows`): those of a
   * configured directory, and those that belong to none where their provider
   * has no profiles, one this Orbital does not know included.
   */
  const isShown = () => {
    const withProfiles = [...new Set([DEFAULT_PROVIDER, ...ctx.claudeDirs.list().map((d) => d.provider)])];
    return and(ofShownProvider(), outsideCrews(), notARound(), or(
      inArray(sessions.claudeDirId, configuredDirIds()),
      and(eq(sessions.claudeDirId, UNOWNED_CLAUDE_DIR_ID), notInArray(sessions.provider, withProfiles)),
    ));
  };
  /**
   * Whether a session can be started on `provider` with this model and
   * effort, or the refusal. Asked before anything is written or made.
   */
  const launchRefusal = async (provider: string, choice: { model?: string; effort?: string }):
    Promise<{ status: number; error: string; message: string } | null> => {
    const known = await ctx.runner.availability.of(provider);
    if (!known) return { status: 422, error: PROVIDER_UNAVAILABLE, message: `This version of Orbital does not know the provider "${provider}".` };
    if (known.status !== 'ready') {
      return { status: 422, error: PROVIDER_UNAVAILABLE, message: known.message ?? `${known.name} is not available.` };
    }
    const refusal = choiceRefusal(known, choice);
    return refusal && { status: 400, ...refusal };
  };
  /** Tags by their exact names, or the first name no tag has. */
  const tagsByName = (names: string[]):
    { ok: true; ids: number[]; names: string[] } | { ok: false; unknown: string } => {
    const wanted = [...new Set(names)];
    const found = wanted.length === 0 ? [] : db.select({ id: tags.id, name: tags.name }).from(tags)
      .where(inArray(tags.name, wanted)).all();
    const byName = new Map(found.map((t) => [t.name, t.id]));
    const unknown = wanted.find((n) => !byName.has(n));
    if (unknown !== undefined) return { ok: false, unknown };
    return { ok: true, ids: wanted.map((n) => byName.get(n)!), names: wanted };
  };
  /**
   * A configured profile by its exact name; `id` is absent when none has it.
   * Two providers can each have one of the name: `provider`'s comes first.
   */
  const profileByName = (name: string, provider: string = DEFAULT_PROVIDER): { id?: number } => {
    const named = ctx.claudeDirs.list().filter((d) => d.name === name);
    const dir = named.find((d) => d.provider === provider) ?? named[0];
    return dir ? { id: dir.id } : {};
  };
  /**
   * The hand-picked tags of `from` on `to`, and the rule tags taken off by
   * hand kept off; the rule tags themselves follow from the folder. What
   * Clear, a fork and a handoff carry over.
   */
  const copyManualTags = (from: string, to: string): void => {
    db.insert(sessionTags)
      .select(
        db
          .select({
            sessionId: sql<string>`${to}`.as('sessionId'),
            tagId: sessionTags.tagId,
            origin: sessionTags.origin,
          })
          .from(sessionTags)
          .where(and(eq(sessionTags.sessionId, from), inArray(sessionTags.origin, ['manual', 'manual_removed']))),
      )
      .onConflictDoNothing()
      .run();
    regenerateRuleTags(db);
  };
  /** Clear's harness carry-over, set once the harness routes are registered (at the end). */
  let carry: CarryHarness | null = null;
  /** A launch's harness (spec 2026-11-09-harness-from-new-session-design), set with `carry`. */
  let harnessLaunch: LaunchHarness | null = null;
  const launchReplays = new LaunchReplays();
  // Set on the context, so every session shape built over it carries `setup`.
  const setupStore = ctx.setups ??= new SetupStore(db);
  setupStore.onChange = publishSession;
  const senders = ctx.senders ?? new MessageSenders(db);
  const worktrees = ctx.worktrees ?? new WorktreeService({
    ctx, trees: ctx.trees, settings: ctx.settings, nameBranch: ctx.nameBranch, errors: ctx.errors,
    inSetup: (id) => setupStore.pending(id),
    isHidden: (row) => ctx.hidden?.providers().includes(row.provider) === true,
  });
  // A removal End left running finishes before the server goes: `preClose`,
  // since `onClose` hooks run last-registered-first, after the db is closed.
  app.addHook('preClose', () => worktrees.settled());
  ctx.runner.folderGoing = (path) => worktrees.isDeleting(path);
  /**
   * The worktree launches' setups, run after the launch has answered. The
   * session starts the way any launch does, in the worktree; the queue goes
   * in the way the composer's messages do, once its first turn has ended.
   */
  const setups = new SetupService({
    store: setupStore, worktrees, errors: ctx.errors,
    start: async (rec, cwd) => {
      if (rec.mcpjson) {
        try {
          recordDecisions(cwd, rec.mcpjson, { fingerprints: mcpjsonFingerprints });
        } catch (err) {
          throw new SetupFailure('The .mcp.json answers could not be saved in the worktree.', err instanceof Error ? err.message : String(err));
        }
      }
      // The mode and model as the row has them now: either can be changed while the worktree is made.
      const row = db.select({ permissionMode: sessions.permissionMode, model: sessions.model, effort: sessions.effort, purpose: sessions.purpose })
        .from(sessions).where(eq(sessions.id, rec.sessionId)).get();
      const effort = row?.effort ?? rec.launch.effort;
      // A harness launch's first turn is its kickoff, attached at the launch;
      // one the user removed during the setup is not run, and the session
      // starts on their own words instead.
      const { harness: launchedHarness, progressList, progressListChoice } = rec.launch;
      const harness = launchedHarness && ctx.harness.get(rec.sessionId) ? launchedHarness : undefined;
      try {
        await launchSession({
          cwd, prompt: rec.prompt,
          permissionMode: row?.permissionMode ?? rec.launch.permissionMode,
          model: row?.model ?? rec.launch.model, ...(effort ? { effort } : {}), sessionId: rec.sessionId, claudeDirId: rec.launch.claudeDirId,
          ...(rec.attachments.length ? { attachments: rec.attachments } : {}),
          ...(rec.title ? { title: rec.title } : {}),
          ...(harness ? { harness: { plan: harness, text: harness.text } } : {}),
          ...(rec.launch.from ? { from: rec.launch.from } : {}),
          progressList, progressListChoice,
          ...(row?.purpose ? { purpose: row.purpose } : {}),
          launched: true,
        });
      } catch (err) {
        if (ctx.runner.active().includes(rec.sessionId)) await ctx.runner.stop(rec.sessionId);
        throw new SetupFailure('The session could not be started in the worktree.', err instanceof Error ? err.message : String(err));
      }
    },
    deliver: async (id, message) => {
      const attachments = message.attachments?.length ? message.attachments : undefined;
      // Past the setup guard: this is the queue the guard keeps, going in.
      const delivery = await deliverNow(id, message.text, attachments, message.from);
      if (delivery.uuid) publishSentTurn(id, delivery.uuid, message.text, attachments, message.from);
      return delivery.outcome;
    },
    turnOf: (id) => {
      const row = db.select({ endedAt: sessions.endedAt }).from(sessions).where(eq(sessions.id, id)).get();
      if (!row || row.endedAt !== null) return 'gone';
      // A harness decides at each turn's end whether to send the next step,
      // and a message landing between the end and that decision would take
      // the step's place: a harness session takes the queue into its running
      // turn instead, as a message typed during it would go.
      if (ctx.harness.get(id)) return 'over';
      return ctx.runner.busy(id) ? 'running' : 'over';
    },
    toLimitWait: (id, message) => ctx.limits?.queue(id, message.text, message.attachments, message.from) ?? false,
    stop: (id) => ctx.runner.stop(id),
  });
  setups.recover();
  // Before the db closes: what a run is in the middle of is left to the next boot.
  app.addHook('preClose', () => setups.close());

  /**
   * Discards a session that never started (spec § Discard): its setup is
   * stopped and rolled back on the server, and the session is gone from
   * every client at once. False when the session is not in setup.
   */
  function discardSession(id: string): boolean {
    if (!setups.discard(id)) return false;
    // The harness a launch attached before its setup: the session never ran it.
    if (ctx.harness.get(id)) {
      ctx.alerts?.forgetLaunch(id);
      harnessLaunch?.discard(id);
    }
    // What `endSession` lets go of for the user's End, for a session that never ran.
    ctx.harness.sessionEnded(id);
    ctx.limits?.drop(id);
    ctx.logins?.forget(id);
    ctx.views?.forget([id]);
    ctx.terminals.closeSession(id);
    // The setup's row stays while its rollback runs: `discard` deletes it after.
    deleteSessions(db, [id], { keepSetup: true });
    ctx.hub.publish('sessions', { event: 'remove', sessionId: id });
    return true;
  }

  app.get('/api/sessions', (req) => {
    const q = req.query as Record<string, string>;
    const limit = Math.min(Number(q.limit ?? 50), 200);
    const offset = Number(q.offset ?? 0);
    let rows = db
      .select(sessionColumns)
      .from(sessions)
      // A removed directory's sessions are hidden, not deleted (spec
      // 2026-10-04-multiple-claude-directories-design § 1).
      .where(isShown())
      // Pinned rows first, in pin order, then the rest by recency. In the SQL
      // rather than a re-sort afterwards because this route over-fetches and
      // then slices a page out: a pinned row that sorted below the fetch
      // window would never reach the client at all, and the sidebar's
      // `offset: visible.length` arithmetic only stays valid while client
      // accumulation matches server order (spec
      // 2026-09-20-pinned-sessions-design § Server).
      .orderBy(sql`${sessions.pinnedAt} IS NULL`, sessions.pinnedAt, desc(sessions.lastAt))
      .limit(limit * 4 + offset) // over-fetch, filter, then page
      .all() as SessionRow[];
    // A harness drafting conversation that has ended is gone from everywhere
    // (spec 2026-10-02-harness-redesign-design § Overruled); an open one rides
    // along, marked by `purpose`, for the map alone.
    rows = rows.filter((r) => !(r.purpose === 'harness_draft' && r.ended_at !== null));
    if (q.source) rows = rows.filter((r) => r.source === q.source);
    if (q.q) rows = rows.filter((r) => r.title.toLowerCase().includes(q.q.toLowerCase()));
    const shaping = shapingMany(ctx);
    let sessionsOut = rows.map((r) => toApiSession(shaping, r));
    if (q.tag) {
      const tagIds = q.tag.split(',').map((t) => Number(t));
      sessionsOut = sessionsOut.filter((s) => s.tagIds.some((id) => tagIds.includes(id)));
    }
    // The phone's list asks for the ENDED fold apart, when it is opened: an
    // ended session the user pinned is not in the fold and stays in the list.
    // Without `ended`, everything, as the desktop and older phones expect.
    const folded = (s: ApiSession) => s.status === 'ended' && s.pinnedAt === null;
    if (q.ended === 'only') sessionsOut = sessionsOut.filter(folded);
    if (q.ended === 'exclude') {
      // What `ended=only` with the same paging would return, so the fold's
      // header can count it before it is opened.
      const fold = sessionsOut.filter(folded).slice(offset, offset + limit);
      const latestAt = fold.reduce<number | null>((max, s) => (s.lastAt !== null && (max === null || s.lastAt > max) ? s.lastAt : max), null);
      const listed = sessionsOut.filter((s) => !folded(s));
      return { sessions: listed.slice(offset, offset + limit), ended: { count: fold.length, latestAt } };
    }
    return { sessions: sessionsOut.slice(offset, offset + limit) };
  });

  // The trash's label needs the whole index's size, and `GET /api/sessions`
  // only ever returns a page — so the total is its own tiny endpoint rather
  // than a reshaping of the list response every consumer already parses
  // (spec 2026-09-18-tag-clusters-design § 4).
  app.get('/api/sessions/count', () => {
    const row = db.select({ total: sql<number>`COUNT(*)` }).from(sessions)
      .where(isShown()).get() as {
      total: number;
    };
    return { total: row.total };
  });

  // A tap on the relay's push names its session only by the wake token (spec 2026-11-26-push-tap-opens-the-session-design).
  app.get('/api/wake/:tag', (req, reply) => {
    const { tag } = req.params as { tag: string };
    const sessionId = /^[0-9a-f]{32}$/i.test(tag) ? ctx.remote.sessionForWake(tag) : null;
    if (!sessionId) return reply.code(404).send({ error: 'not_found' });
    return { sessionId };
  });

  app.get('/api/sessions/:id', (req, reply) => {
    const { id } = req.params as { id: string };
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as
      | SessionRow
      | undefined;
    if (!row) return reply.code(404).send({ error: 'not found' });
    return { session: toApiSession(ctx, row, undefined, { history: true }) };
  });

  /** The conversations with no transcript file: their provider is asked for them. */
  const conversations = ctx.conversations ?? new ProviderConversations(conversationSources(db, ctx.runner.providers));
  const keptBooks = keepBooks({
    db, hub: ctx.hub,
    keeps: (id) => conversations.keeps(id),
    onChange: (id) => conversations.changed(id),
    onRows: (id, rows) => ctx.harness.feed(id, rows),
    republish: (id) => {
      const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as SessionRow | undefined;
      if (row) ctx.hub.publish('sessions', { event: 'upsert', session: toApiSession(ctx, row) });
    },
  });
  // Before the database closes, which is in `onClose`.
  app.addHook('preClose', (done) => { keptBooks(); done(); });

  /** A provider that did not hand over a conversation: not an empty one. */
  const historyUnavailable = (err: unknown) => ({
    error: HISTORY_UNAVAILABLE,
    message: `The conversation could not be read: ${err instanceof Error ? err.message : String(err)}`,
  });

  /**
   * Of a route that reads the whole conversation at once: has a provider that
   * keeps it asked first, since that takes a while and the reading does not.
   */
  const readFirst = async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    try {
      await conversations.load((req.params as { id: string }).id);
    } catch (err) {
      await reply.code(503).send(historyUnavailable(err));
      return;
    }
    await warmTranscript((req.params as { id: string }).id);
  };

  /**
   * A session's transcript as messages, or `null` when the id itself is
   * unknown — the one case that is a 404.
   *
   * Two different "missing"s, and only one of them is a 404. A row that exists
   * with no file behind it is the ordinary state of a session Orbital has just
   * launched: the row goes in with `project_dir: ''` and the CLI writes the
   * transcript a moment later. A session with nothing written yet has an empty
   * transcript, not a missing one, so it comes back as no messages rather than
   * 404ing every launch.
   *
   * Reading from disk rather than from anything held in memory is what makes
   * this work for every session Orbital knows, including the terminal ones it
   * only ever watches.
   */
  function readBranchOf(id: string): BranchRead | null {
    const row = db
      .select({ project_dir: sessions.projectDir, claude_dir_id: sessions.claudeDirId, provider: sessions.provider })
      .from(sessions)
      .where(eq(sessions.id, id))
      .get();
    if (!row) return null;
    // As `readFirst` read it for this request: the provider is asked, not a file.
    if (keepsHistory(row.provider)) {
      return { messages: conversations.whole(id).messages, targets: new Map(), order: new Map(), forks: [] };
    }
    const path = ctx.transcriptPath(id, row.project_dir, row.claude_dir_id);
    // Cached as finished wire messages rather than raw entries, so a page
    // also skips `entriesToMessages` and the image decoding inside it. Only
    // the live branch: a rewind's abandoned turns and an interrupt's dangling
    // call stay in the file (spec 2026-09-29-rewind-design § Reading the live
    // branch). What the rewind feature reads off the branch — the pickable
    // messages, the forks — comes from the same read.
    const empty: BranchRead = { messages: [], targets: new Map(), order: new Map(), forks: [] };
    try {
      return transcripts.read(path);
    } catch {
      return empty;
    }
  }

  /** Reads a session's file ahead of `readBranchOf`, letting other requests in meanwhile: a large one takes a second. */
  async function warmTranscript(id: string): Promise<void> {
    const path = transcriptFileOf(id);
    // A file that is not there, or cannot be read: `readBranchOf` answers for it.
    if (path) await transcripts.warm(path).catch(() => {});
  }

  function transcriptFileOf(id: string): string | null {
    const row = db
      .select({ project_dir: sessions.projectDir, claude_dir_id: sessions.claudeDirId, provider: sessions.provider })
      .from(sessions)
      .where(eq(sessions.id, id))
      .get();
    return row && !keepsHistory(row.provider) ? ctx.transcriptPath(id, row.project_dir, row.claude_dir_id) : null;
  }

  /** When each transcript was last read whole for a picture the store had dropped. */
  const restored = new Map<string, number>();

  /**
   * The image store has a cap and drops its oldest files. A page that names a
   * dropped one has the transcript read whole, which stores it again under the same
   * name. Not more often than `RESTORE_EVERY_MS`, as a session whose
   * own images pass the cap would never be done.
   */
  async function restoreImages(id: string, page: readonly ChatMessage[]): Promise<void> {
    const path = transcriptFileOf(id);
    if (!path || Date.now() - (restored.get(path) ?? -Infinity) < RESTORE_EVERY_MS) return;
    if (!page.some((m) => m.images?.some((image) => ctx.images.entry(image.ref) === null))) return;
    restored.set(path, Date.now());
    transcripts.forget(path);
    await warmTranscript(id);
  }

  const compactionFailuresOf = (id: string) =>
    db.select().from(compactionFailures).where(eq(compactionFailures.sessionId, id)).all() as CompactionFailureRecord[];

  /**
   * Failed compactions live in the database, not the file, so they are
   * merged in at their timestamp on every read rather than cached with it
   * (spec 2026-09-28-context-compaction-design § Failure). Those at or past
   * a rewind's cut went with the turns it hid.
   */
  function withCompactionFailures(id: string, messages: ChatMessage[], cutAt: string | null): ChatMessage[] {
    const failures = beforeCut(compactionFailuresOf(id), cutAt);
    return failures.length ? mergeCompactionFailures(messages, failures) : messages;
  }

  // A view's calls are read off the same parsed transcript.
  ctx.views?.readMessagesWith((id) => readBranchOf(id)?.messages ?? null, (id) => conversations.load(id));

  function readTranscriptMessages(id: string): ChatMessage[] | null {
    const read = readBranchOf(id);
    return read && withCompactionFailures(id, read.messages, null);
  }

  /**
   * The transcript as the panel shows it: the live branch with a divider at
   * every rewind, cut before a pending rewind's target (spec
   * 2026-09-29-rewind-design § Pending rewind). See `presentBranch`.
   */
  function presentTranscript(id: string): ChatMessage[] | null {
    const read = readBranchOf(id);
    if (!read) return null;
    if (conversations.keeps(id)) {
      const shown = withSentRewinds(read.messages, rewindStore.sent(id), { from: -Infinity, until: Infinity });
      return marked(id, withAlertRows(id, withCompactionFailures(id, shown, null), null));
    }
    const { messages, cutAt } = presentBranch(read, {
      pendingTarget: rewindStore.pending(id)?.targetUuid ?? null,
      sent: rewindStore.sent(id),
    });
    return marked(id, withAlertRows(id, withCompactionFailures(id, messages, cutAt), cutAt));
  }

  /**
   * The armed alerts' ORBITAL rows live in the database, merged in at their
   * time on every read like failed compactions (spec 2026-12-21-armed-alert-design
   * § 10). Those at or past a rewind's cut went with the turns it hid.
   */
  function withAlertRows(id: string, messages: ChatMessage[], cutAt: string | null): ChatMessage[] {
    if (!ctx.alerts) return messages;
    const entries = beforeCut(ctx.alerts.log(id), cutAt);
    return entries.length ? mergeAlertRows(messages, entries) : messages;
  }

  /**
   * Marks the user entries Orbital sent on a harness's account, known by the
   * uuids recorded at delivery, so the panel draws them as Orbital's rows and
   * not the user's bubbles (spec 2026-10-02-harness-redesign-design § 3).
   * Read per request, not cached with the file: the record lives in the database.
   */
  function withHarnessMessages(id: string, messages: ChatMessage[]): ChatMessage[] {
    const ours = ctx.harness.messagesOf(id);
    if (ours.size === 0) return messages;
    return messages.map((m) => {
      const mark = m.role === 'user' && m.uuid ? ours.get(m.uuid) : undefined;
      return mark ? { ...m, harnessMessage: mark } : m;
    });
  }

  /** The user entries that are not the user's: a harness's, and other sessions'. */
  const marked = (id: string, messages: ChatMessage[]): ChatMessage[] => senders.attach(id, withHarnessMessages(id, messages));

  /**
   * One page of a conversation its provider keeps, and Orbital's own rows of
   * the time it covers. A page never begins with one of those, since the page
   * before it is asked for by its first row; the newest carries what the
   * other kind of page does.
   */
  async function providerPage(id: string, before: string | undefined, limit: number) {
    const page = await conversations.page(id, { ...(before ? { before } : {}), limit });
    const from = page.start ? -Infinity : Date.parse(page.messages.find((m) => m.timestamp)?.timestamp ?? '');
    const until = page.until === null ? Infinity : Date.parse(page.until);
    const ofPage = <T extends { at: number }>(kept: T[]) => (page.messages.length ? kept.filter(({ at }) => at >= from && at < until) : []);
    const rewound = withSentRewinds(page.messages, page.messages.length ? rewindStore.sent(id) : [], { from, until });
    const failures = ofPage(compactionFailuresOf(id));
    const rows = failures.length ? mergeCompactionFailures(rewound, failures) : rewound;
    const rung = ofPage(ctx.alerts?.log(id) ?? []);
    const messages = marked(id, rung.length ? mergeAlertRows(rows, rung) : rows);
    if (before) return { messages };
    return {
      messages,
      queued: marked(id, ctx.runner.sentTurns(id, (uuid) => page.uuids.has(uuid))),
      liveNotice: ctx.runner.liveNotice(id),
    };
  }

  app.get('/api/sessions/:id/messages', async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = req.query as Record<string, string>;
    const limit = Math.min(Number(q.limit ?? 100), 500);
    if (conversations.keeps(id)) {
      try {
        return await providerPage(id, q.before, limit);
      } catch (err) {
        return reply.code(503).send(historyUnavailable(err));
      }
    }
    await warmTranscript(id);
    const messages = presentTranscript(id);
    if (!messages) return reply.code(404).send({ error: 'not found' });
    // A `before` cursor this transcript does not contain is answered with an
    // empty page, never with the tail. The cursor is whatever the client holds
    // oldest, and for a session Orbital launched that is a message the file
    // never had: a live row (`<session>:<seq>:<i>`, see `sdkToChatMessages`)
    // or the optimistic `local:` first prompt. Everything the client holds
    // there arrived live from the launch on, so nothing is older than it.
    // Answering with the tail instead handed back the whole transcript under
    // file ids the client's dedupe cannot match, and "load older" printed the
    // session a second time above itself.
    const end = q.before ? messages.findIndex((m) => m.id === q.before) : messages.length;
    if (end === -1) return { messages: [] };
    const page = messages.slice(Math.max(0, end - limit), end);
    await restoreImages(id, page);
    if (q.before) return { messages: page };
    // The newest page also carries what the file cannot: the messages sent
    // that the CLI holds and has not written yet, and the live notice the
    // topic published before this client listened. Fields of their own, so a
    // client that does not know them draws exactly what it did.
    // A message the CLI folded into a running turn is in the file under
    // another uuid, the one it was sent under riding as `sentUuid`. Built
    // only when the runner holds a sent turn to ask about.
    let inFile: Set<string> | null = null;
    const holds = (uuid: string) => {
      inFile ??= new Set(messages.flatMap((m) => [m.uuid, m.sentUuid].filter((u): u is string => typeof u === 'string')));
      return inFile.has(uuid);
    };
    return {
      messages: page,
      queued: marked(id, ctx.runner.sentTurns(id, holds)),
      liveNotice: ctx.runner.liveNotice(id),
    };
  });

  /**
   * The progress tool's calls and their results, oldest first: what the
   * client folds its list from, without paging the whole transcript back
   * (spec 2026-11-09-progress-list-design § Where the state comes from).
   * Filtered from the transcript the messages route presents, so a message
   * here is the same message, under the same id, that a page carries, and
   * the read is the one that route caches per file stamp.
   */
  app.get('/api/sessions/:id/progress-calls', { preHandler: readFirst }, (req, reply) => {
    const { id } = req.params as { id: string };
    const messages = presentTranscript(id);
    if (!messages) return reply.code(404).send({ error: 'not found' });
    const calls = new Set(
      messages.filter((m) => m.role === 'tool_use' && m.toolName === PROGRESS_TOOL).map((m) => m.toolUseId),
    );
    return {
      messages: messages.filter((m) =>
        (m.role === 'tool_use' || m.role === 'tool_result') && m.toolUseId !== undefined && calls.has(m.toolUseId)),
    };
  });

  /** Subagents' media candidates, per subagent file (spec 2026-10-13-session-media-more-design § Performance). */
  const subagentMedia = new SubagentMedia(ctx.images);
  /** What `sessionMedia` reads one session's media through. */
  const mediaCtx: SessionMediaContext = {
    row: (id) => db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get(),
    presentTranscript,
    locate: (id, row) => locateOnDisk((cwd) => sandboxesOf(row, cwd), namedBy(id, row)),
    subagents: (id, row) => subagentMedia.read(ctx.transcriptPath(id, row.project_dir, row.claude_dir_id)),
    views: viewMediaItems,
  };

  // Every image and PDF of the session and its subagents, oldest first (specs
  // 2026-10-09-session-media-design § Data, 2026-10-13-session-media-more-design):
  // built from the transcript the route above presents, so an item's message
  // is one the panel can scroll to. A path a reply named or a call wrote is
  // located within the file routes' bounds; one the session may not show is
  // left out.
  //
  // `?views=1`: the client reads view items (spec 2026-11-18-generated-views-design
  // § Phone) — a shipped phone would take one for an image. Listed only while
  // the Labs switch is on, as the transcript draws them only then.
  app.get('/api/sessions/:id/media', { preHandler: readFirst }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const views = (req.query as { views?: unknown }).views === '1' && ctx.views !== undefined
      && ctx.settings.get(VIEWS_ENABLED_KEY) === 'true';
    const items = await sessionMedia(mediaCtx, id, { views });
    if (!items) return reply.code(404).send({ error: 'not found' });
    return { items };
  });

  /**
   * A subagent's own transcript — the panel's read (spec
   * `2026-09-22-subagent-transcript-panel-design.md` § 9). Keyed by
   * `toolUseId`, not `SubagentInfo.id`: that is the same key
   * `SubagentTranscripts` buffers under (see its class comment), and the
   * only key an `Agent` tool_use in the parent transcript could ever join
   * back to. An agent whose `toolUseId` is absent — `feed()`'s
   * transcript-only path never learns one — can never be named by this
   * route, which is fine: such an agent has no live buffer to show anyway.
   *
   * Three answers, not two, and the middle one is the one worth getting
   * wrong:
   *
   * 1. `toolUseId` names no agent `SubagentStore` knows for this session →
   *    404, STREAM LOST. This is the server-restarted case: `SubagentStore`
   *    and `SubagentTranscripts` are both in-memory and die together, so a
   *    session that used to have this agent but no longer does really has
   *    lost the stream. An ENDED agent is not that case — `all()` keeps it
   *    precisely so this check keeps answering "known" once its moon has
   *    left the map (subagent list spec § 5).
   * 2. The agent IS known but has never been appended to — it started and
   *    has not produced a message yet — → 200, `{ messages: [],
   *    droppedCount: 0 }`. This is deliberately NOT the same as case 1: a
   *    buffer is created lazily, on first append (see
   *    `SubagentTranscripts.append`), so "no buffer yet" is the ordinary
   *    state of a panel opened moments after the agent launched, and
   *    404-ing it would tell an honest, running agent's panel that its
   *    transcript was lost.
   * 3. The agent is known and has a buffer → 200 with its messages and
   *    `droppedCount`.
   *
   * `?limit=n` returns only the newest n, the rest counted in `droppedCount`
   * like the ones the buffer already let go: the phone asks for less so the
   * answer fits one relay frame (spec 2026-10-05-mobile-next-design § 3
   * Server).
   */
  app.get('/api/sessions/:id/subagents/:toolUseId/messages', (req, reply) => {
    const { id, toolUseId } = req.params as { id: string; toolUseId: string };
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get();
    if (!row) return reply.code(404).send({ error: 'not found' });
    const known = ctx.subagents.all(id).some((a) => a.toolUseId === toolUseId);
    if (!known) return reply.code(404).send({ error: 'not found' });
    const transcript = ctx.subagentTranscripts.get(id, toolUseId);
    if (!transcript) return { messages: [], droppedCount: 0 };
    const limit = positiveIntParam((req.query as { limit?: unknown }).limit);
    const left = limit === null ? 0 : Math.max(0, transcript.messages.length - limit);
    return { messages: transcript.messages.slice(left), droppedCount: transcript.droppedCount + left };
  });

  /**
   * Stops one task: a background task, or a subagent by its `task_id` — the
   * SDK's `stopTask` takes either (spec 2026-09-28-background-tasks-design
   * § 2 Stop). The route only sends the stop. The task's own
   * `task_notification` ends it, so a stop the CLI does not carry out leaves
   * the task honestly running.
   *
   * 404 for a task this session never had, or a session with no live query
   * to send it on; 409 for one that has already ended.
   */
  app.post('/api/sessions/:id/tasks/:taskId/stop', async (req, reply) => {
    const { id, taskId } = req.params as { id: string; taskId: string };
    const task = ctx.backgroundTasks.get(id, taskId);
    const agent = task ? undefined : ctx.subagents.all(id).find((a) => a.id === taskId);
    if (!task && !agent) return reply.code(404).send({ error: 'not found' });
    const ended = task ? task.state === 'ended' : agent!.state === 'ended';
    if (ended) return reply.code(409).send({ error: 'task_ended' });
    let sent: boolean;
    try {
      sent = await ctx.runner.stopTask(id, taskId);
    } catch (err) {
      // The CLI refused — most likely the task ended on its own a moment
      // before the stop reached it, and its notification is on the way.
      return reply.code(409).send({ error: err instanceof Error ? err.message : String(err) });
    }
    if (!sent) return reply.code(404).send({ error: 'session not running' });
    return reply.code(204).send();
  });

  /**
   * The tail of a shell's or monitor's output file (spec § 4 Reading). The
   * path comes only from the store's record for this task — the one the CLI
   * named — so no request can point this route at another file. `start` and
   * `end` are byte offsets of `text` in the file; the output topic's deltas
   * continue from `end`.
   *
   * 404 for an unknown task or one with no output file; 410 once the file is
   * gone (`/tmp` does not survive a reboot, and a finished task outlives it).
   *
   * `?maxBytes=n` reads a shorter tail, never a longer one than
   * `OUTPUT_TAIL_BYTES`: the phone's answer has to fit one relay frame (spec
   * 2026-10-05-mobile-next-design § 3 Server).
   */
  app.get('/api/sessions/:id/tasks/:taskId/output', (req, reply) => {
    const { id, taskId } = req.params as { id: string; taskId: string };
    const path = ctx.backgroundTasks.outputPath(id, taskId);
    if (!path) return reply.code(404).send({ error: 'not found' });
    const maxBytes = positiveIntParam((req.query as { maxBytes?: unknown }).maxBytes);
    const tail = readOutputTail(path, Math.min(maxBytes ?? OUTPUT_TAIL_BYTES, OUTPUT_TAIL_BYTES));
    if (!tail) return reply.code(410).send({ error: 'output_gone' });
    return tail;
  });

  /**
   * The session's `/context` report, for the context read-out (spec
   * 2026-11-19-context-report-dialog-design § Opening it from the context
   * read-out). Never a `/context` turn: nothing goes into the transcript.
   *
   * - A session Orbital runs now is asked for a fresh one on the side
   *   (`Runner.contextReport`), which is kept as its latest and answered
   *   `{ report, takenAt, fresh: true }`; its `contextReportAt` is republished.
   * - Any other — ended, asleep, still starting, held by a terminal — answers
   *   its kept report, the newer of a typed `/context` and one taken here
   *   (`contextReport/store.ts`), as `{ report, takenAt, fresh: false }`.
   *
   * `takenAt` is an ISO time. Refusals name why: 404 `not_found`, a session
   * nobody knows; 404 `no_report`, one that is not running and has none
   * kept. Taking a fresh one can fail with 504 `timeout`, 502 `failed` (the
   * CLI refused or answered with nothing readable) or 409 `unsupported` (a
   * query without the control request); those carry the kept report as
   * `earlier` when there is one. A session that stopped or ended while it
   * counted answers its kept report instead, and a `failed` is recorded in
   * the error log. The answer's type is `ContextReportAnswer` (`shared/`).
   */
  app.get('/api/sessions/:id/context-report', async (req, reply) => {
    const { id } = req.params as { id: string };
    const known = () => db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, id)).get() !== undefined;
    if (!known()) return reply.code(404).send({ error: 'not_found' } satisfies ContextReportAnswer);
    const kept = () => {
      const k = keptContextReport(db, id);
      return k ? { report: k.report, takenAt: new Date(k.takenAt).toISOString() } : null;
    };
    const keptAnswer = () => {
      const earlier = kept();
      return earlier
        ? ({ ...earlier, fresh: false } satisfies ContextReportAnswer)
        : reply.code(404).send({ error: 'no_report' } satisfies ContextReportAnswer);
    };
    const running = () => !ctx.registry.get(id) && ctx.runner.status(id) !== undefined;
    const answer = running() ? await ctx.runner.contextReport(id) : null;
    if (answer && 'report' in answer) {
      const takenAt = Date.now();
      // The retention sweep may have deleted the session while it counted: a
      // row kept for it now would never be deleted, and there is nothing to
      // publish.
      if (!known()) return reply.code(404).send({ error: 'not_found' } satisfies ContextReportAnswer);
      if (keepContextReport(db, id, { report: answer.report, takenAt, origin: { kind: 'readout' } })) publishSession(id);
      return { report: answer.report, takenAt: new Date(takenAt).toISOString(), fresh: true } satisfies ContextReportAnswer;
    }
    // Not running, no live query after all (still starting, just stopped), or
    // a session that stopped or ended while it counted: the kept one.
    if (!answer || answer.error === 'not_running' || !running()) return keptAnswer();
    if (answer.error === 'failed') {
      // The control answer is the CLI's undocumented format: a refusal or an
      // answer this reader cannot read is kept (adr errors-are-recorded-not-announced).
      console.warn(`orbital: context report for ${id} failed: ${answer.message}`);
      ctx.errors.record({
        source: 'server', kind: 'context_report_failed', sessionId: id,
        message: answer.message, detail: answer.detail,
      });
    }
    const code = answer.error === 'timeout' ? 504 : answer.error === 'failed' ? 502 : 409;
    const earlier = kept();
    return reply.code(code).send({ error: answer.error, ...(earlier ? { earlier } : {}) } satisfies ContextReportAnswer);
  });

  // Transcript images, served straight from the content-addressed store.
  // The ref regex is the whole security story: 64 lowercase hex chars plus
  // a whitelisted extension can neither traverse nor name anything the
  // store did not write. The hash-as-name is also what makes `immutable`
  // honest — a ref's bytes can be pruned, never replaced.
  app.get('/api/images/:ref', (req, reply) => {
    const { ref } = req.params as { ref: string };
    const match = IMAGE_REF_RE.exec(ref);
    if (!match) return reply.code(404).send({ error: 'not found' });
    let bytes;
    try {
      bytes = readFileSync(join(ctx.imagesDir, ref));
    } catch {
      // Pruned from the cache — the web draws its NOT IN CACHE placeholder.
      return reply.code(404).send({ error: 'not found' });
    }
    reply.header('content-type', IMAGE_CONTENT_TYPES[match[1]]);
    reply.header('cache-control', 'public, max-age=31536000, immutable');
    return reply.send(bytes);
  });

  // The file viewer's read (spec 2026-09-19-file-viewer-design). The session
  // row's cwd is the sandbox, and `readFilePreview` owns the whole security
  // story — realpath before any check, so neither `..` nor a symlink names
  // anything outside it. Past the cwd it reads only an absolute path the
  // session's transcripts name (spec 2026-10-03-api-token-and-named-files-design
  // § 2). The path is taken verbatim: a `:line` suffix never travels here,
  // the client keeps it for scrolling.
  //
  // `cwd` is the transcript entry's the link came from. It replaces the
  // sandbox only when the session's transcripts recorded it; otherwise the
  // tree the session works in now is tried, then the home (spec
  // 2026-10-07-live-working-tree-design § 4, `fileSandboxes`).
  app.get('/api/files', (req, reply) => {
    const q = req.query as Record<string, string>;
    if (!q.session || !q.path) return reply.code(400).send({ error: 'missing_params' });
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, q.session)).get() as
      | SessionRow
      | undefined;
    if (!row) return reply.code(404).send({ error: 'not_found' });
    const named = namedBy(q.session, row);
    const result = readInSandboxes(sandboxesOf(row, q.cwd), (cwd) => readFilePreview(cwd, q.path, named));
    switch (result.kind) {
      case 'ok':
        return {
          content: result.content, size: result.size,
          mtimeMs: result.mtimeMs, lines: result.lines,
        };
      case 'not_found':
        return reply.code(404).send({ error: 'not_found' });
      case 'outside':
        return reply.code(403).send({ error: 'outside_cwd' });
      case 'too_large':
        return reply.code(413).send({ error: 'too_large', size: result.size });
      case 'binary':
        return reply
          .code(415)
          .send({ error: 'binary', size: result.size, mediaType: result.mediaType });
    }
  });

  // An image or a PDF a prose path names, for the lightbox — the same sandbox as the
  // read above, `cwd` included (`readImageFile` confines through `resolveForSession`). Not
  // cached: unlike `/api/images/:ref` the file on disk can change under the
  // same path. An SVG is served sandboxed, so opening this URL directly
  // cannot run a script it carries on Orbital's origin.
  app.get('/api/files/image', (req, reply) => {
    const q = req.query as Record<string, string>;
    if (!q.session || !q.path) return reply.code(400).send({ error: 'missing_params' });
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, q.session)).get() as
      | SessionRow
      | undefined;
    if (!row) return reply.code(404).send({ error: 'not_found' });
    const named = namedBy(q.session, row);
    const result = readInSandboxes(sandboxesOf(row, q.cwd), (cwd) => readImageFile(cwd, q.path, named));
    switch (result.kind) {
      case 'ok':
        reply.header('content-type', result.contentType);
        reply.header('cache-control', 'no-cache');
        reply.header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
        reply.header('x-content-type-options', 'nosniff');
        return reply.send(result.bytes);
      case 'not_found':
        return reply.code(404).send({ error: 'not_found' });
      case 'outside':
        return reply.code(403).send({ error: 'outside_cwd' });
      case 'too_large':
        return reply.code(413).send({ error: 'too_large', size: result.size });
      case 'not_image':
        return reply.code(415).send({ error: 'not_image' });
    }
  });

  // Where a path a session names lies on disk — the file `/api/files/image`
  // would read, found through the same sandboxes, without reading it. The
  // media viewer's Copy path and Show in Finder ask it (spec
  // 2026-10-26-media-viewer-context-menu-design): a relative path resolves
  // against more than one tree, which only the server knows.
  app.get('/api/files/locate', (req, reply) => {
    const q = req.query as Record<string, string>;
    if (!q.session || !q.path) return reply.code(400).send({ error: 'missing_params' });
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, q.session)).get() as
      | SessionRow
      | undefined;
    if (!row) return reply.code(404).send({ error: 'not_found' });
    const named = namedBy(q.session, row);
    const result = readInSandboxes(sandboxesOf(row, q.cwd), (cwd) => resolveForSession(cwd, q.path, named));
    switch (result.kind) {
      case 'ok':
        return { path: result.path };
      case 'not_found':
        return reply.code(404).send({ error: 'not_found' });
      case 'outside':
        return reply.code(403).send({ error: 'outside_cwd' });
    }
  });

  // Where a bare file name a session wrote lies (spec
  // 2026-11-02-bare-file-names-and-path-menu-design § The server). Listed
  // only inside the sandboxes the reads above use, the first with a match
  // answering, the home directory never; `findByName` holds the rest.
  app.get('/api/files/find', async (req, reply) => {
    const q = req.query as Record<string, string>;
    if (!q.session || !q.name) return reply.code(400).send({ error: 'missing_params' });
    if (!isBareFileName(q.name)) return reply.code(400).send({ error: 'not_a_name' });
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, q.session)).get() as
      | SessionRow
      | undefined;
    if (!row) return reply.code(404).send({ error: 'not_found' });
    const transcript = ctx.transcriptPath(q.session, row.project_dir, row.claude_dir_id);
    return findByName(sandboxesOf(row, q.cwd), q.name, () => sessionTranscriptFiles(transcript), listings);
  });

  /**
   * The composer's `/` catalog (spec 2026-09-20-composer-design § Server).
   *
   * Two sources, and which one is the truth depends on whether anything is
   * listening: with a live SDK query the CLI's own list is definitive — it is
   * the only thing that knows about built-ins — and the filesystem scan is
   * demoted to attributing a `source` badge by name. Without one (an ended
   * session, a session after Orbital restarted, or the New Session dialog,
   * which has only a cwd) the scan is joined by the built-ins the CLI listed
   * last time anything was live (ADR
   * built-in-commands-are-remembered-across-restarts): sending to such a
   * session starts a query, so the CLI will be there to honour them.
   */
  /**
   * The cwd both catalog routes scan: the session's, or the New Session
   * dialog's hand-typed one. A string is the error to answer with.
   */
  /**
   * The Claude directory whose user and plugin commands are listed: a
   * session's own, else `?claudeDir=<id>` — the New Session dialog's choice —
   * else the default. Its path and the provider asked about, or the error to answer with.
   */
  function catalogCwd(q: Record<string, string>):
    { cwd: string; sessionId: string | null; claudeDir: string; provider: string } | 'not_found' | 'missing_params' | 'unknown_claude_dir' {
    if (q.session) {
      const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, q.session)).get() as
        | SessionRow
        | undefined;
      if (!row) return 'not_found';
      return { cwd: row.cwd, sessionId: q.session, claudeDir: claudeDirPathOf(row.claude_dir_id), provider: row.provider };
    }
    const dirId = ctx.claudeDirs.resolveId(q.claudeDir);
    if (dirId === null) return 'unknown_claude_dir';
    // The one door an unexpanded path comes through here, same as
    // `POST /api/sessions`: the dialog's directory field is hand-typed.
    if (q.cwd) return { cwd: expandHome(q.cwd), sessionId: null, claudeDir: claudeDirPathOf(dirId), provider: providerOfDir(dirId) };
    return 'missing_params';
  }

  app.get('/api/commands', async (req, reply) => {
    const where = catalogCwd(req.query as Record<string, string>);
    if (where === 'not_found') return reply.code(404).send({ error: 'not_found' });
    if (where === 'missing_params' || where === 'unknown_claude_dir') return reply.code(400).send({ error: where });
    const { cwd, sessionId, claudeDir, provider } = where;
    const capabilities = ctx.runner.providers.capabilitiesOf(provider);
    // The files and the remembered built-ins are Claude Code's, so they stand
    // in for nobody else's list: another provider's is what a live session says.
    const claudes = isClaudes({ provider });
    const scanned = claudes ? collectCommands({ claudeDir, cwd }) : [];
    const live = sessionId && capabilities.commands ? await ctx.runner.commands(sessionId) : null;
    if (!live) {
      const known = new Set(scanned.map((c) => c.name));
      const merged = [...scanned, ...(claudes ? rememberedBuiltIns(ctx.settings) : []).filter((c) => !known.has(c.name))]
        .sort((a, b) => a.name.localeCompare(b.name));
      return { commands: offered(sessionId ? withOrbitalCommands(merged, capabilities) : merged) };
    }
    const byName = new Map(scanned.map((c) => [c.name, c]));
    const commands = live
      .map((c) => {
        const match = byName.get(c.name);
        return {
          name: c.name,
          // The CLI answers `''` for plenty of commands it knows only by name;
          // the file it came from usually says more.
          description: c.description || match?.description || '',
          source: match?.source ?? c.source ?? 'built-in',
          // Same for the hint the composer ghosts after the slug.
          ...(c.argumentHint || match?.argumentHint
            ? { argumentHint: c.argumentHint || match?.argumentHint }
            : {}),
          ...(c.aliases ? { aliases: c.aliases } : {}),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    if (claudes) rememberBuiltIns(ctx.settings, commands);
    return { commands: offered(withOrbitalCommands(commands, capabilities)) };
  });

  /**
   * One command's file, for the composer's skill viewer (spec
   * 2026-09-30-skill-preview-design). `name` is matched against the catalog
   * scan, never joined onto a path, so this serves only what `/api/commands`
   * would list — a built-in, which has no file, is a 404 like any unknown.
   */
  app.get('/api/commands/content', async (req, reply) => {
    const q = req.query as Record<string, string>;
    const where = catalogCwd(q);
    if (where === 'not_found') return reply.code(404).send({ error: 'not_found' });
    if (where === 'unknown_claude_dir') return reply.code(400).send({ error: where });
    if (where === 'missing_params' || !q.name) return reply.code(400).send({ error: 'missing_params' });
    const found = !isClaudes(where) ? null : findCommandFile({ claudeDir: where.claudeDir, cwd: where.cwd }, q.name.replace(/^\//, ''));
    if (!found) return reply.code(404).send({ error: 'not_found' });
    return {
      name: found.name,
      source: found.source,
      path: found.path,
      description: found.description,
      body: found.body,
    };
  });

  /**
   * The composer's `@` completion. Confined to the tree the session works in
   * now (`workingDir` on its shape) by the same
   * helper the file viewer uses, and deliberately incapable of an error:
   * a popup fed by keystrokes asks about half-typed paths constantly, and
   * `{ entries: [] }` is the right answer to every one that names nothing.
   *
   * The editor's open tabs are ranked above the walk of the working tree when
   * there is an editor on this directory, and the answer is unchanged when
   * there is not (spec 2026-09-23-ide-bridge-design § Open files).
   */
  app.get('/api/files/complete', async (req, reply) => {
    const q = req.query as Record<string, string>;
    let cwd: string;
    if (q.session) {
      const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, q.session)).get() as
        | SessionRow
        | undefined;
      if (!row) return reply.code(404).send({ error: 'not_found' });
      // The tree the agent will read an `@` path from.
      cwd = workingDirOf(row);
    } else if (q.cwd) {
      cwd = expandHome(q.cwd);
    } else {
      return reply.code(400).send({ error: 'missing_params' });
    }
    return { entries: completeFilePath(cwd, q.prefix ?? '', await openTabs.read(cwd)) };
  });

  /**
   * Every editor window Orbital is connected to, for Settings → Editors
   * (spec 2026-12-01-editor-setup-hint-design). Changes follow on the `ide`
   * topic. Not on the phone's allowlist: installing an editor extension is a
   * thing done at the Mac.
   */
  app.get('/api/ide/editors', () => ({ editors: ctx.ide.connectedEditors() }));

  /**
   * The tabs open in the editor covering this session's workspace, in the
   * editor's own order (spec 2026-09-23-ide-bridge-design § Open files).
   *
   * Pulled on demand rather than pushed on the session shape: there can be
   * dozens, they change constantly, and only the `@` popup wants them.
   *
   * `404` is the answer to every kind of "no editor" there is — no lock, a
   * lock covering another project, a connection that never came up, an
   * extension without the tool. The caller has one thing to handle, and it is
   * the thing Orbital did before this feature existed.
   */
  app.get('/api/sessions/:id/ide/open-files', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as
      | SessionRow
      | undefined;
    if (!row) return reply.code(404).send({ error: 'not_found' });
    // The same workspace `ide` on the session shape names.
    const files = await ctx.ide.openFiles(workingDirOf(row));
    if (!files) return reply.code(404).send({ error: 'no_ide' });
    return { files };
  });

  /**
   * Reveals a path in the editor covering this session's workspace
   * (spec 2026-09-23-ide-bridge-design § Talking back to the editor).
   *
   * The same `404`-for-every-no as the open-files route, and for the same
   * reason: the caller has one thing to handle. A path outside the session's
   * `cwd` is among them — Orbital refuses to read one for a session, so it
   * does not ask an editor to open one on that session's behalf either.
   *
   * `204`, not the file: nothing came back and nothing is shown. The receipt
   * the browser draws is the request having succeeded.
   *
   * `editor`, an id from the session's `ides`, sends the file to that editor
   * rather than the last-used one, and makes it the last used; an editor that
   * is gone or does not have the workspace open is the same `404`.
   */
  app.post('/api/sessions/:id/ide/open-file', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { path?: unknown; line?: unknown; editor?: unknown };
    if (typeof body.path !== 'string' || body.path === '') {
      return reply.code(400).send({ error: 'missing_path' });
    }
    if (body.editor !== undefined && (typeof body.editor !== 'string' || body.editor === '')) {
      return reply.code(400).send({ error: 'invalid_editor' });
    }
    const line =
      typeof body.line === 'number' && Number.isSafeInteger(body.line) && body.line > 0
        ? body.line
        : null;
    const row = db
      .select({ cwd: sessions.cwd })
      .from(sessions)
      .where(eq(sessions.id, id))
      .get();
    if (!row) return reply.code(404).send({ error: 'not_found' });
    const opened = await ctx.ide.openFile(row.cwd, expandHome(body.path), line, body.editor);
    if (!opened) return reply.code(404).send({ error: 'no_ide' });
    return reply.code(204).send();
  });

  /**
   * The editor's own findings for this session's workspace — everything it
   * knows, or one file's worth when `path` names one
   * (spec § Talking back to the editor).
   *
   * What makes this worth a route at all: the editor's inspections are
   * things no test run reports, so they answer "did that edit break
   * anything" without a build. The same `404` covers every kind of no
   * editor.
   */
  app.get('/api/sessions/:id/ide/diagnostics', async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = req.query as { path?: string };
    const row = db
      .select({ cwd: sessions.cwd })
      .from(sessions)
      .where(eq(sessions.id, id))
      .get();
    if (!row) return reply.code(404).send({ error: 'not_found' });
    const diagnostics = await ctx.ide.diagnostics(
      row.cwd,
      q.path ? expandHome(q.path) : undefined,
    );
    if (!diagnostics) return reply.code(404).send({ error: 'no_ide' });
    return { diagnostics };
  });

  /**
   * One composer attachment, multipart, one file per request — the body of both
   * attachment routes.
   *
   * An image within `ATTACHMENT_MAX_BYTES` goes into the content-addressed
   * image store and answers an `ImageRefEntry`: it rides into the turn as an
   * `image` block, and nothing on Orbital's own wire ever carries base64.
   * Everything else — an `.xlsx`, an image too big for the API — goes into the
   * file store and answers a `FileEntry`, whose path the composer puts in the
   * turn's text (spec: 2026-10-01-file-attachments-design).
   *
   * `elsewhere`: the upload is for a session on another group member. Only an
   * image reaches it (its store takes the bytes with the message); a path
   * into this device's file store would name nothing there, so it is refused.
   */
  async function storeAttachment(req: FastifyRequest, reply: FastifyReply, elsewhere = false) {
    // Read past the ceiling but not without limit: the 413 names the size it
    // measured, and `truncated` says when even the wall was hit, so the size
    // in the body is never read as exact.
    const part = await req.file({
      limits: { fileSize: FILE_ATTACHMENT_MAX_BYTES + 1 },
      throwFileSizeLimit: false,
    });
    if (!part) return reply.code(400).send({ error: 'missing_file' });
    const bytes = await part.toBuffer();
    if (part.file.truncated || bytes.length > FILE_ATTACHMENT_MAX_BYTES) {
      return reply.code(413).send({
        error: 'too_large',
        size: bytes.length,
        ...(part.file.truncated ? { truncated: true } : {}),
      });
    }
    if (bytes.length === 0) return reply.code(400).send({ error: 'empty_file' });
    if (IMAGE_MEDIA_TYPES.has(part.mimetype) && bytes.length <= ATTACHMENT_MAX_BYTES) {
      const entry = ctx.images.putBytes(part.mimetype, bytes);
      if (entry) return reply.code(201).send(entry);
    }
    if (elsewhere) return reply.code(422).send({ error: 'attachment_not_on_device' });
    const entry = ctx.files.putBytes(part.filename, bytes);
    if (!entry) return reply.code(400).send({ error: 'empty_file' });
    return reply.code(201).send(entry);
  }

  /**
   * The same upload, before any session exists — what the New Session dialog
   * attaches through, since its session is not created until Launch and the
   * refs have to travel in that very request.
   *
   * It is the scoped route minus the session lookup, and the lookup is all it
   * is minus: the image store is content-addressed and GLOBAL — one directory,
   * keyed by the bytes' own sha, shared by every session — so a session id
   * neither scopes the write nor authorises it. The 404 on the route below
   * rejects nothing a caller could not simply post here instead; it is a
   * courtesy to a client that named a session that has gone away, not a guard.
   * What actually gates this port is the API token
   * ([[api-token-guards-the-local-port]]), the same umbrella that covers
   * `?cwd=` on `/api/commands` and `/api/files/complete`.
   */
  app.post('/api/attachments', async (req, reply) => {
    // A spawn on another member names it; this device's own name was taken off by the federation's preHandler.
    const { machine } = req.query as { machine?: unknown };
    return storeAttachment(req, reply, typeof machine === 'string' && machine !== ctx.remote.selfId());
  });

  app.post('/api/sessions/:id/attachments', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, id)).get();
    const elsewhere = !row && (ctx.foreign?.(id) ?? false);
    if (!row && !elsewhere) return reply.code(404).send({ error: 'not_found' });
    return storeAttachment(req, reply, elsewhere);
  });

  app.post('/api/sessions', async (req, reply) => {
    const body = req.body as {
      cwd: string; prompt: string; permissionMode: PermissionMode;
      tagId?: number; model?: string; resume?: string;
      sessionId?: string; attachments?: string[];
      /**
       * Answer 400 `no_such_directory` instead of launching when `cwd` is not
       * an absolute path to an existing directory. Opt-in: the phone sends it
       * because its user types the path blind; the desktop dialog has no
       * inline place for this error yet, and its tests launch in directories
       * that do not exist against a stubbed runner.
       */
      requireDirectory?: boolean;
      /** The Claude directory to run under; absent, `default_claude_dir`. */
      claudeDirId?: number;
      /**
       * The user's answer to the `.mcp.json` question, recorded before the
       * launch. Absent, nothing is recorded and the runner keeps every
       * undecided server out (spec 2026-10-08-mcpjson-approval-design).
       */
      mcpjson?: unknown;
      /**
       * Start in a new worktree made from `base`, on `branch` or on a branch
       * Orbital names (spec 2026-11-02-work-in-a-worktree-design § Launch).
       */
      worktree?: unknown;
      /**
       * `{ templateId, inputs, lucky }`: the session starts on that harness,
       * its kickoff the first turn and `prompt` a note appended to it (spec
       * 2026-11-09-harness-from-new-session-design § The server).
       */
      harness?: unknown;
      /**
       * Step ids of the harness template the user left lit to ring (spec
       * 2026-12-21-armed-alert-design § 1): armed with the harness. Read
       * only from the user's own request, never from a session's.
       */
      ringSteps?: unknown;
      /**
       * `{ templateId }` or `{ propose: true }`: the session leads a crew (spec
       * 2026-12-29-crew-design § Starting). Only the user starts one.
       */
      crew?: unknown;
      /**
       * Start with a progress list (spec 2026-11-09-progress-list-design):
       * only while `progress_list_enabled` is on, and never on a resume — a
       * resume keeps what its session was started with.
       */
      progressList?: unknown;
      /**
       * Tag names and a profile name, from another member's `spawn_session`
       * (spec 2026-12-16-orbital-mentions-in-the-composer-design §
       * `spawn_session`): looked up here by name. An unknown tag is refused;
       * an unknown profile starts the session under the default one. Either
       * sent, the answer says what was applied, as `applied`.
       */
      tags?: unknown;
      profile?: unknown;
      /**
       * The provider to run on (`GET /api/providers`); absent, the one of the
       * directory, which is Claude. A resume keeps its session's.
       */
      provider?: unknown;
      /** How hard the model is to think, one of its `efforts`; absent, its default. */
      effort?: unknown;
    };
    if (invalidAttachments(body.attachments)) {
      return reply.code(400).send({ error: 'invalid_attachment' });
    }
    const {
      mcpjson: rawMcpjson, worktree: rawWorktree, harness: rawHarness, progressList: rawProgressList,
      tags: rawTags, profile: rawProfile, tagId: pickedTag, ringSteps: rawRingSteps,
      provider: rawProvider, effort: rawEffort,
      prompt, model, resume, attachments,
    } = body;
    const askedProvider = rawProvider ?? undefined;
    if (askedProvider !== undefined && (typeof askedProvider !== 'string' || !askedProvider)) {
      return reply.code(400).send({ error: 'invalid_provider' });
    }
    const effort = rawEffort ?? undefined;
    if (effort !== undefined && (typeof effort !== 'string' || !effort)) {
      return reply.code(400).send({ error: INVALID_EFFORT });
    }
    // Named one by one: `launchSession` takes more than a client may ask for (a fork, a rewind).
    const launch = { prompt, model, resume, attachments, ...(effort !== undefined ? { effort } : {}) };
    if (rawTags !== undefined && (!Array.isArray(rawTags) || !rawTags.every((t) => typeof t === 'string'))) {
      return reply.code(400).send({ error: 'invalid_tags' });
    }
    if (rawProfile !== undefined && typeof rawProfile !== 'string') {
      return reply.code(400).send({ error: 'invalid_profile' });
    }
    const named = rawTags === undefined ? undefined : tagsByName(rawTags);
    if (named && !named.ok) return reply.code(400).send({ error: 'unknown_tag', tag: named.unknown });
    if (rawRingSteps !== undefined && rawRingSteps !== null
      && !(Array.isArray(rawRingSteps) && rawRingSteps.every((id) => typeof id === 'string'))) {
      return reply.code(400).send({ error: 'invalid_ring_steps' });
    }
    // An agent launching a session arms nothing (ADR an-armed-alert-may-be-loud).
    const ringSteps = Array.isArray(rawRingSteps) && !isControlRequest(req.headers, ctx.controlKey)
      ? rawRingSteps
      : [];
    if (rawProgressList !== undefined && rawProgressList !== null && typeof rawProgressList !== 'boolean') {
      return reply.code(400).send({ error: 'invalid_progress_list' });
    }
    const progressList = rawProgressList === true;
    // The New session dialog sends its switch, on or off, whenever it offers
    // one; that choice is what the dialog remembers per directory.
    const progressListChoice = typeof rawProgressList === 'boolean' && !body.resume ? rawProgressList : undefined;
    if (progressList && body.resume) return reply.code(400).send({ error: 'invalid_progress_list' });
    // A session follows a harness or a progress list, never both (spec
    // 2026-11-09-progress-list-design § Turning it on).
    if (progressList && rawHarness !== undefined && rawHarness !== null) {
      return reply.code(400).send({ error: 'invalid_progress_list' });
    }
    if (progressList && ctx.settings.get(PROGRESS_LIST_ENABLED_KEY) !== 'true') {
      return reply.code(403).send({ error: 'progress_list_disabled' });
    }
    const mcpjsonAnswers = parseMcpjsonDecisions(rawMcpjson);
    if (mcpjsonAnswers === null) return reply.code(400).send({ error: 'invalid_mcpjson' });
    const worktree = parseWorktreeRequest(rawWorktree);
    // A resume keeps the directory its transcript ran in.
    if (worktree === null || (worktree && body.resume)) return reply.code(400).send({ error: 'invalid_worktree' });
    // It would write to a member past its lead, in whatever mode was asked for.
    if (body.resume && ctx.crew?.hides(body.resume)) return reply.code(409).send(CREW_MEMBER_REFUSAL);
    // A resume runs under the session's own directory, whatever was sent: its
    // transcript and its login are there (spec § 3).
    const resumed = body.resume
      ? db.select({ claudeDirId: sessions.claudeDirId, provider: sessions.provider }).from(sessions).where(eq(sessions.id, body.resume)).get()
      : undefined;
    const profile = rawProfile === undefined || resumed ? undefined : profileByName(rawProfile, askedProvider);
    const askedDirId = resumed
      ? launchDirOf(resumed.claudeDirId)
      : profile ? profile.id ?? ctx.claudeDirs.defaultId() : ctx.claudeDirs.resolveId(body.claudeDirId);
    if (askedDirId === null) return reply.code(400).send({ error: 'unknown_claude_dir' });
    // Asked before anything is written or made for the launch.
    const provider = resumed?.provider ?? askedProvider ?? providerOfDir(askedDirId);
    const claudeDirId = resumed ? askedDirId : dirFor(provider, askedDirId);
    if (body.resume || askedProvider === undefined) {
      const need = body.resume ? turnNeed(prompt) : { operation: 'Starting a session' };
      const refusal = ctx.runner.providers.refusal(provider, need.operation, need.capability);
      if (refusal) return reply.code(refusal.statusCode).send(refusalBody(refusal));
    }
    const notNow = await launchRefusal(provider, { model: model || undefined, effort });
    if (notNow) return reply.code(notNow.status).send({ error: notNow.error, message: notNow.message });
    if (progressList) {
      const refusal = ctx.runner.providers.refusal(provider, 'A progress list', 'progressList');
      if (refusal) return reply.code(refusal.statusCode).send(refusalBody(refusal));
    }
    // The question is Claude's: another agent does not read the answers.
    const mcpjson = isClaudes({ provider }) ? mcpjsonAnswers : undefined;
    const permissionMode = launchMode(ctx, provider, body.permissionMode);
    // The hand-picked tags of the launch: the one the dialog picked, the ones a spawn named.
    const tagIds = [...(pickedTag != null ? [pickedTag] : []), ...(named?.ids ?? [])];
    // What the caller asked by name, confirmed: an older Orbital answers without it.
    const applied: SpawnApplied | undefined = named || rawProfile !== undefined
      ? {
        tags: named?.names ?? [],
        profile: ctx.claudeDirs.get(claudeDirId)?.name ?? '',
        // Also when a resume kept its own profile: the one named was not used.
        profileFallback: rawProfile !== undefined && ctx.claudeDirs.get(claudeDirId)?.name !== rawProfile,
      }
      : undefined;
    // The one door an unexpanded path comes through: every other cwd in this
    // file is read back from a row this line already wrote. Expanding before
    // both the runner and the insert keeps the spawn working *and* keeps one
    // directory from appearing twice in `/api/projects`, once per spelling.
    const cwd = expandHome(body.cwd);
    // The same test the session-spawning tool makes (`ctx.runner.spawner`
    // below), answered as a code the client words for itself.
    if (body.requireDirectory === true
      && !isExistingDirectory(cwd)) {
      return reply.code(400).send({ error: 'no_such_directory' });
    }
    // The browser may mint the id itself and subscribe to `session:<id>`
    // before it posts this, so the first turn cannot be published into a
    // topic nobody is in yet. Optional: `clear` with `startNew` and every
    // other internal caller still lets the server mint. `null` counts as
    // absent; an empty string does not — that is a client that meant to send
    // an id and sent nothing.
    const clientId = body.sessionId ?? undefined;
    // A repeat of a launch still running or just made — a phone whose
    // tunnel gave up on a slow worktree launch asks again — gets the same
    // answer rather than a second session.
    const replay = clientId !== undefined ? launchReplays.replay(clientId, req.body) : null;
    if (replay === 'mismatch') return reply.code(409).send({ error: 'session id is already taken' });
    if (replay) {
      const again = await replay;
      return reply.code(again.status).send(again.body);
    }
    const refused = clientIdRefusal(clientId);
    if (refused) return reply.code(refused.status).send({ error: refused.error });
    // Checked before anything is written: a launch the harness refuses leaves
    // no empty session behind, which is why the dialog does not launch and
    // then attach.
    let harnessPlan: LaunchHarnessPlan | null = null;
    if (rawHarness !== undefined && rawHarness !== null) {
      // A resumed session has a conversation already; its panel attaches one.
      if (body.resume) return reply.code(400).send({ error: 'a resumed session cannot start on a harness' });
      const checked = harnessLaunch?.check(rawHarness, cwd, provider) ?? { ok: false as const, status: 501, error: 'not available' };
      if (!checked.ok) return reply.code(checked.status).send(refusedBody(checked));
      harnessPlan = checked.plan;
    }
    let crewTemplate: CrewTemplateBody | null = null;
    const crewAsked = body.crew !== undefined && body.crew !== null;
    if (crewAsked) {
      if (body.resume || isControlRequest(req.headers, ctx.controlKey)) return reply.code(400).send({ error: 'invalid_crew' });
      if (!ctx.crew?.isEnabled() || !ctx.crewTemplates) return reply.code(403).send({ error: 'crew_off' });
      const refusal = ctx.runner.providers.refusal(provider, 'Leading a crew', 'crew');
      if (refusal) return reply.code(refusal.statusCode).send(refusalBody(refusal));
      const picked = pickedTemplate(body.crew, ctx.crewTemplates);
      if (!picked.ok) return reply.code(400).send({ error: 'invalid_crew', message: picked.error });
      crewTemplate = picked.value;
    }
    const userPrompt = typeof body.prompt === 'string' ? body.prompt : '';
    // A kickoff is the harness's own, whoever asked for it.
    const from = harnessPlan ? undefined : senderOf(req, (req.body as { from?: unknown }).from);
    const run = async (): Promise<LaunchAnswer> => {
      // What the dialog can still fix is answered now; the worktree itself
      // is made after the answer (spec 2026-11-09-worktree-setup-in-background-design).
      let check: LaunchCheck | null = null;
      if (worktree) {
        const result = await worktrees.checkLaunch({ cwd, base: worktree.base, branch: worktree.branch });
        if (!result.ok) return { status: result.status, body: { error: result.error, message: result.message } };
        check = result;
      }
      if (mcpjson) {
        // A settings file that cannot be parsed is left alone rather than
        // overwritten, and the launch waits: the user's answer would be lost.
        // In a worktree the answer holds for the worktree's own path too,
        // written there once it exists.
        try {
          recordDecisions(cwd, mcpjson, { fingerprints: mcpjsonFingerprints });
        } catch (err) {
          console.warn('orbital: could not record .mcp.json decisions:', err);
          return { status: 500, body: { error: 'mcpjson_not_recorded' } };
        }
      }
      // A harness is attached under the id before the session starts; a
      // worktree's setup is kept under it. With a harness, the first turn is
      // its kickoff with the prompt as a note after it: one message, so the
      // agent has the checklist before it starts on anything (§ The first message).
      const launchId = clientId ?? (check || harnessPlan || crewAsked ? randomUUID() : undefined);
      let harness: { plan: LaunchHarnessPlan; text: string } | undefined;
      if (harnessPlan) {
        const attached = harnessLaunch!.attach(launchId!, harnessPlan, userPrompt);
        if (!attached.ok) return { status: attached.status, body: { error: attached.error } };
        harness = { plan: harnessPlan, text: attached.text };
        if (ringSteps.length > 0) ctx.alerts?.armAtLaunch(launchId!, ringSteps);
      }
      // Before the start, which tells its agent whom it leads.
      if (crewAsked) ctx.crew!.beginLaunch(launchId!, crewTemplate);
      let sessionId: string;
      try {
        sessionId = check
          // The setup keeps the user's own words, which name the branch and
          // prefill Without a worktree; the harness's first turn goes with it.
          ? beginWorktreeLaunch(check, {
            ...launch, permissionMode, cwd, sessionId: launchId!, claudeDirId, provider, from, mcpjson: mcpjson ?? null, progressList, progressListChoice, tagIds,
            ...(harness ? { harness: { ...harness.plan, text: harness.text } } : {}),
          })
          : await launchSession({ ...launch, permissionMode, cwd, sessionId: launchId, claudeDirId, provider, progressList, progressListChoice, harness, from, tagIds });
      } catch (err) {
        // Not once the setup is written: it runs on in the background, and
        // starts the session on the harness when the worktree is ready.
        if (harness && !setupStore.get(launchId!)) {
          ctx.alerts?.forgetLaunch(launchId!);
          harnessLaunch!.discard(launchId!);
        }
        if (crewAsked && !setupStore.get(launchId!)) ctx.crew!.forgetLaunch(launchId!);
        throw err;
      }
      // The dialog's choice, remembered for the next one (spec § 3) — stored
      // here rather than by the client, because the phone cannot write settings.
      if (body.claudeDirId !== undefined && body.claudeDirId !== null && claudeDirId === askedDirId) {
        ctx.settings.set(isClaudes({ provider }) ? LAST_CLAUDE_DIR_KEY : lastProfileKey(provider), String(claudeDirId));
      }
      return { status: 201, body: { sessionId, ...(applied ? { applied } : {}) } };
    };
    const answer = await (clientId !== undefined ? launchReplays.track(clientId, req.body, run()) : run());
    return reply.code(answer.status).send(answer.body);
  });

  /**
   * What a typed project directory is on disk, for the New Session form's
   * line under its field (spec 2026-10-12-new-session-missing-directory-design).
   * Expanded like `POST /api/sessions`, so the path checked is the path launched.
   */
  app.get('/api/directory', (req, reply) => {
    const q = req.query as { path?: string };
    if (!q.path?.trim()) return reply.code(400).send({ error: 'path_required' });
    return directoryState(q.path);
  });

  /**
   * One level of this device's folders, for the folder chooser another
   * device opens on it (canvas 50g). No path is home.
   */
  app.get('/api/dirs', (req, reply) => {
    const q = req.query as { path?: unknown };
    // `?path=a&path=b` arrives as an array.
    if (q.path !== undefined && typeof q.path !== 'string') return reply.code(400).send({ error: 'bad_path' });
    const listed = listDirs(q.path);
    if (listed.ok) return listed.listing;
    const status = { not_absolute: 400, not_found: 404, unreadable: 403 }[listed.error];
    return reply.code(status).send({ error: listed.error });
  });

  /** Creates a missing project directory, parents included — the form's *Create and start*. */
  app.post('/api/directory', (req, reply) => {
    const body = (req.body ?? {}) as { path?: unknown };
    if (typeof body.path !== 'string' || !body.path.trim()) return reply.code(400).send({ error: 'path_required' });
    const created = createDirectory(body.path);
    if (created.ok) return reply.code(201).send({ path: created.path });
    const status = { not_absolute: 400, not_a_directory: 409, not_permitted: 403 }[created.error];
    return reply.code(status).send({ error: created.error });
  });

  /**
   * The servers of a project's `.mcp.json` nobody has decided, for the New
   * Session question (spec 2026-10-08-mcpjson-approval-design § Server). The
   * cwd is hand-typed, so it is expanded like `POST /api/sessions` does.
   */
  app.get('/api/mcpjson', (req, reply) => {
    const q = req.query as { cwd?: string; claudeDirId?: string };
    const cwd = q.cwd ? expandHome(q.cwd) : '';
    if (!cwd || !isAbsolute(cwd)) return reply.code(400).send({ error: 'cwd_required' });
    const dirId = q.claudeDirId === undefined ? claudesDefaultId() : ctx.claudeDirs.resolveId(q.claudeDirId);
    if (dirId === null) return reply.code(400).send({ error: 'unknown_claude_dir' });
    // The answers are Claude's to keep: under another provider's directory there is nothing to ask.
    if (!isClaudes({ provider: providerOfDir(dirId) })) return { undecided: [] };
    return { undecided: undecidedServers(cwd, claudeDirPathOf(dirId), { fingerprints: mcpjsonFingerprints }) };
  });

  /**
   * The project file a `.mcp.json` server runs, for the question's *View
   * file* (spec 2026-10-08-mcpjson-approval-design § Clients). There is no
   * session yet, so the read is not by path: it is the one file `.mcp.json`
   * names for `server`, confined to the project by `readFilePreview` like
   * every other read. Answers as `GET /api/files` does.
   */
  app.get('/api/mcpjson/file', (req, reply) => {
    const q = req.query as { cwd?: string; server?: string };
    const cwd = q.cwd ? expandHome(q.cwd) : '';
    if (!cwd || !isAbsolute(cwd) || !q.server) return reply.code(400).send({ error: 'missing_params' });
    const file = serverFile(cwd, q.server);
    if (file === null) return reply.code(404).send({ error: 'not_found' });
    const result = readFilePreview(cwd, file);
    switch (result.kind) {
      case 'ok':
        return { content: result.content, size: result.size, mtimeMs: result.mtimeMs, lines: result.lines };
      case 'not_found':
        return reply.code(404).send({ error: 'not_found' });
      case 'outside':
        return reply.code(403).send({ error: 'outside_cwd' });
      case 'too_large':
        return reply.code(413).send({ error: 'too_large', size: result.size });
      case 'binary':
        return reply.code(415).send({ error: 'binary', size: result.size, mediaType: result.mediaType });
    }
  });

  /** Why a browser-minted session id cannot be used, or null when it can (or none was sent). */
  function clientIdRefusal(clientId: string | undefined): { status: number; error: string } | null {
    if (clientId === undefined) return null;
    if (!SESSION_ID_RE.test(clientId)) return { status: 400, error: 'sessionId must be a v4 UUID' };
    // Both halves matter. A row alone would miss a session live in this
    // process whose row has not landed (or was deleted), and the runner
    // alone would miss every session from a previous boot. `hasRun()` also
    // answers for sessions whose process has stopped, which is the answer
    // we want: their transcript still sits on disk under that name.
    const rowExists = db
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.id, clientId))
      .get() !== undefined;
    if (rowExists || ctx.runner.hasRun(clientId)) return { status: 409, error: 'session id is already taken' };
    return null;
  }

  /**
   * The back end of the `spawn_session` tool a running session calls (spec
   * 2026-09-30-a-session-spawns-sessions-design). The new session takes the
   * parent's permission mode as it stands now, and its model unless the tool
   * named one. A rejection's message is what the model reads. Tags and a
   * profile asked by name (spec
   * 2026-12-16-orbital-mentions-in-the-composer-design § `spawn_session`)
   * take the place of the parent's; here, an unknown one of either is
   * refused before anything starts. Another provider than the parent's gets
   * neither its model nor its mode: a word of one means nothing to the
   * other, even where both have it, so the child starts in that one's
   * usual mode, or in its planning one under a parent that may change nothing unasked
   * (`childMode`).
   */
  const spawn: Spawner = async (parentId, input) => {
    const permissionMode = ctx.runner.permissionModeOf(parentId);
    const parent = db.select(sessionColumns).from(sessions).where(eq(sessions.id, parentId)).get() as
      | SessionRow
      | undefined;
    if (!permissionMode || !parent) throw new Error('this session is no longer running');
    const asked = input.provider?.trim() || undefined;
    if (asked !== undefined && !ctx.runner.providers.modesOf(asked)) throw new Error(`this version of Orbital does not know the provider "${asked}"`);
    const modeOn = (provider: string) => {
      const modes = ctx.runner.providers.modesOf(provider);
      return provider === parent.provider ? permissionMode : modes ? childMode(ctx.runner.providers.modesOf(parent.provider), permissionMode, modes) : undefined;
    };
    /** What the child takes from its parent and the call, once its provider is known. */
    const startsOn = (provider: string) => {
      const same = provider === parent.provider;
      const model = input.model?.trim() || (same ? parent.model : null) || undefined;
      // The parent's effort goes with the parent's model: another one can lack it.
      const effort = input.effort?.trim() || (same && model === (parent.model ?? undefined) ? parent.effort : null) || undefined;
      return {
        permissionMode: modeOn(provider),
        ...(model !== undefined ? { model } : {}), ...(effort !== undefined ? { effort } : {}),
      };
    };
    if (input.machine) {
      // The other member checks the directory and keeps the session; this one only asks.
      if (!input.cwd) throw new Error('cwd is required on another device: a path on that device');
      if (!ctx.spawnOnMember) throw new Error('this device is not in a group, or spawning on other devices is not available');
      const provider = asked ?? parent.provider;
      // The names go as they are: the member has its own tags and profiles.
      const res = await ctx.spawnOnMember(input.machine, {
        cwd: input.cwd, prompt: input.prompt, requireDirectory: true, ...startsOn(provider), from: senders.describe(parentId),
        // Said where the member would not take it for granted.
        ...(asked !== undefined || !isClaudes({ provider }) ? { provider } : {}),
        ...(input.tags !== undefined ? { tags: input.tags } : {}),
        ...(input.profile !== undefined ? { profile: input.profile } : {}),
      });
      const answer = res.body as { sessionId?: unknown; error?: unknown; message?: unknown; grant?: unknown; tag?: unknown; applied?: unknown } | null;
      if (res.status >= 300 || typeof answer?.sessionId !== 'string') {
        const name = ctx.remote.status().group.members.find((m) => m.id === input.machine)?.name ?? null;
        const refusal = memberRefusal(res.status, answer, name, input.machine);
        if (refusal) throw new Error(refusal);
        if (answer?.error === 'unknown_tag' && typeof answer.tag === 'string') {
          throw new Error(`${unknownTagMessage(answer.tag)} on that device`);
        }
        if (typeof answer?.message === 'string') throw new Error(answer.message);
        throw new Error(`the other device did not start it: ${typeof answer?.error === 'string' ? answer.error : `HTTP ${res.status}`}`);
      }
      const note = memberSpawnNote(input, answer.applied);
      return { sessionId: answer.sessionId, cwd: input.cwd, ...(note ? { note } : {}) };
    }
    const cwd = input.cwd ? expandHome(input.cwd) : parent.cwd;
    if (!isAbsolute(cwd)) throw new Error(`cwd must be an absolute path: ${input.cwd}`);
    if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`no such directory: ${cwd}`);
    }
    const named = input.tags === undefined ? undefined : tagsByName(input.tags);
    if (named && !named.ok) throw new Error(unknownTagMessage(named.unknown));
    const profile = input.profile === undefined ? undefined : profileByName(input.profile, asked ?? parent.provider);
    if (profile && profile.id === undefined) throw new Error(`no profile named "${input.profile}" on this device`);
    // Without tags named, the child joins the parent's hand-picked tag: a
    // session spawned from one under a tag belongs to the same work. A
    // rule-derived tag needs no copy — the rules tag the child on their own.
    const parentTag = named ? undefined : db
      .select({ tagId: sessionTags.tagId })
      .from(sessionTags)
      .where(and(eq(sessionTags.sessionId, parentId), eq(sessionTags.origin, 'manual')))
      .orderBy(sessionTags.tagId)
      .get();
    const profiles = profile?.id === undefined ? undefined : providerOfDir(profile.id);
    const provider = asked ?? profiles ?? parent.provider;
    if (profiles !== undefined && provider !== profiles) throw new Error(`the profile "${input.profile}" is not one of ${provider}'s`);
    const start = startsOn(provider);
    const refusal = await launchRefusal(provider, start);
    if (refusal) throw new Error(refusal.message);
    const sessionId = await launchSession({
      cwd, prompt: input.prompt, ...start, spawnedBy: parentId, from: senders.describe(parentId) ?? undefined,
      tagIds: named ? named.ids : parentTag ? [parentTag.tagId] : [],
      // Unless one was named, the child runs under the parent's account (spec
      // 2026-10-04-multiple-claude-directories-design § 3): its work belongs
      // to the same employer, plan and transcripts.
      claudeDirId: dirFor(provider, profile?.id ?? launchDirOf(parent.claude_dir_id)),
      provider,
    });
    return { sessionId, cwd };
  };
  ctx.runner.spawner = Object.assign(spawn, { providers: () => ctx.runner.availability.startable() });

  /**
   * The back end of `list_sessions` and `archive_session` (spec
   * 2026-10-12-a-session-archives-sessions-design). Archiving is the user's
   * End, through the same `endSession`; what it refuses without `force` is
   * what the trash would ask about first.
   */
  // A lead at rest leads a crew at work: archiving it would end them all.
  const shownStatusOf = (row: SessionRow) => ctx.crew?.effectiveStatus(row, statusOf(ctx, row)) ?? statusOf(ctx, row);
  ctx.runner.sessionKeeper = {
    list: (callerId, input) => {
      const limit = Math.min(input.limit ?? 50, 200);
      const under = input.cwd ? expandHome(input.cwd).replace(/\/+$/, '') : null;
      if (under !== null && !isAbsolute(under)) throw new Error(`cwd must be an absolute path: ${input.cwd}`);
      const rows = (db.select(sessionColumns).from(sessions)
        .where(isShown())
        .orderBy(desc(sessions.lastAt))
        .all() as SessionRow[])
        .filter((r) => r.purpose !== 'harness_draft')
        .filter((r) => under === null || r.cwd === under || r.cwd.startsWith(`${under}/`));
      const listed: ListedSession[] = [];
      for (const row of rows) {
        if (listed.length >= limit) break;
        const status = shownStatusOf(row);
        if (status === 'ended' && !input.includeArchived) continue;
        const setup = setupStore.pending(row.id) ? setupStore.get(row.id)?.phase : undefined;
        listed.push({
          id: row.id, title: row.title, cwd: row.cwd, source: row.source, status,
          // `idle` alone would read as a session done with its work.
          ...(setup ? { setup: setup === 'failed' ? 'not_started' as const : 'setting_up' as const } : {}),
          alive: ctx.runner.status(row.id) !== undefined || ctx.registry.get(row.id) !== undefined,
          pinned: row.pinned_at !== null,
          lastAt: row.last_at === null ? null : new Date(row.last_at).toISOString(),
          archivedAt: row.ended_at === null ? null : new Date(row.ended_at).toISOString(),
          self: row.id === callerId,
        });
      }
      return listed;
    },
    archive: async (callerId, ids, force) => {
      const outcomes: ArchiveOutcome[] = [];
      for (const id of new Set(ids)) {
        const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as SessionRow | undefined;
        const refuse = (reason: string) => outcomes.push({ id, result: 'refused', reason });
        if (!row) { outcomes.push({ id, result: 'not_found' }); continue; }
        // Ending itself would stop the very turn that is waiting on this call.
        if (id === callerId) { refuse('this is the calling session'); continue; }
        if (ctx.crew?.hides(id)) { refuse('a member of a crew: it ends with its lead'); continue; }
        const status = shownStatusOf(row);
        if (status === 'ended' && row.pinned_at === null) { outcomes.push({ id, result: 'already_archived' }); continue; }
        // A terminal session ends when its CLI exits; no stamp here stops it.
        // An Orbital session a terminal resumed is held there all the same.
        if (sourceOf(ctx, row) !== 'web' && status !== 'ended') { refuse('a terminal session that is still running'); continue; }
        if (!force && row.pinned_at !== null) { refuse('pinned by the user; pass force to archive it anyway'); continue; }
        // A session that never ran is not archived but discarded, its first
        // prompt and queue with it (ADR a-session-ends-only-when-the-user-ends-it).
        if (setupStore.pending(id)) {
          if (!force) { refuse('not started yet: archiving would discard it and its first prompt; pass force only when the user asked for exactly that'); continue; }
          discardSession(id);
          outcomes.push({ id, result: 'discarded' });
          continue;
        }
        if (!force && (status === 'working' || status === 'needs_input')) {
          refuse(`${status === 'working' ? 'working' : 'waiting for the user\'s input'}; pass force to archive it anyway`);
          continue;
        }
        await endSession(id, { unpin: true });
        outcomes.push({ id, result: 'archived' });
      }
      return outcomes;
    },
  };

  /**
   * A worktree launch's session, before its worktree exists: the row, in
   * the dialog's directory and with no process, and its setup record, whose
   * steps then run in the background. Its session starts through
   * `launchSession` once the worktree is ready.
   */
  function beginWorktreeLaunch(check: LaunchCheck, opts: {
    cwd: string; prompt: string; permissionMode: PermissionMode; tagIds?: number[]; model?: string; effort?: string;
    sessionId: string; attachments?: string[]; claudeDirId: number; provider: string; mcpjson: McpjsonDecisions | null; from?: SenderSession;
    progressList?: boolean; progressListChoice?: boolean; harness?: SetupHarness; purpose?: SessionPurpose; spawnedBy?: string;
  }): string {
    const { sessionId: id, tagIds = [] } = opts;
    // The setup remembers one tag, as the launch that follows it re-applies it.
    const tagId = tagIds[0];
    const now = Date.now();
    const launch: SetupLaunchSettings = {
      cwd: opts.cwd, base: check.base, ...(check.branch ? { branch: check.branch } : {}),
      permissionMode: opts.permissionMode,
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.effort ? { effort: opts.effort } : {}),
      ...(tagId != null ? { tagId } : {}),
      claudeDirId: opts.claudeDirId,
      ...(opts.from ? { from: opts.from } : {}),
      progressList: opts.progressList, progressListChoice: opts.progressListChoice, harness: opts.harness,
    };
    // One transaction: a session row without its setup record would be an
    // idle session in the main checkout, which a message would revive there.
    db.transaction((tx) => {
      tx.insert(sessions)
        .values({
          id, projectDir: '', cwd: opts.cwd, source: 'web', claudeDirId: opts.claudeDirId, provider: opts.provider,
          permissionMode: opts.permissionMode, model: opts.model ?? null, effort: opts.effort ?? null, lastAt: now,
          purpose: opts.purpose ?? null, spawnedBy: opts.spawnedBy ?? null,
          ...bornWith(opts.provider, opts.prompt, id),
        })
        .run();
      for (const one of tagIds) {
        tx.insert(sessionTags).values({ sessionId: id, tagId: one, origin: 'manual' }).onConflictDoNothing().run();
      }
      setupStore.insert({
        sessionId: id, ...firstPhaseOf(launch), path: null, repoRoot: check.repoRoot, made: 'none', title: null,
        launch, prompt: opts.prompt, attachments: opts.attachments ?? [],
        mcpjson: opts.mcpjson, queued: [], sessionStarted: false, message: null, errorId: null,
        startedAt: now, readyInMs: null,
      }, tx);
    });
    // The row, `setup` and all.
    publishSession(id);
    setups.begin(id, check);
    return id;
  }

  /**
   * Starts a session that inherits `from`'s notes — a fork, a handoff or a
   * Clear on this device — with the notes copied under the id it is pinned
   * to before it starts, so its first turn can already list them. Without
   * the notes service, the start picks its own id. A start that throws
   * takes the copy back.
   */
  async function withNotesOf(from: string, start: (sessionId: string | undefined) => Promise<string>): Promise<string> {
    const notes = ctx.notes;
    if (!notes) return start(undefined);
    const pinned = randomUUID();
    notes.copy(from, pinned);
    try {
      return await start(pinned);
    } catch (err) {
      notes.drop(pinned);
      throw err;
    }
  }

  /**
   * What a new row says from the start where no transcript file will tell it:
   * the first message names the session, as the indexer has it for a file, or
   * the harness that writes it.
   */
  function bornWith(provider: string, prompt: string, id: string): { firstAt?: number; title?: string; messageCount?: number } {
    if (!keepsHistory(provider)) return {};
    const harness = ctx.harness.get(id);
    return {
      firstAt: Date.now(), title: derivedTitle(prompt) || harness?.name || '',
      // The first message is the launch's own; those after it are counted as they are sent.
      messageCount: prompt || harness ? 1 : 0,
    };
  }

  /**
   * Starts a web session and announces it: the run, the row born already
   * claimed, the optional manual tag, the `upsert` the map draws the planet
   * from. Shared by the new-session dialog's route and `spawn_session`.
   */
  async function launchSession(opts: {
    cwd: string; prompt: string;
    /** Absent: the user's default, or the provider's. One the provider lacks starts it in its most careful mode. */
    permissionMode?: PermissionMode;
    model?: string; resume?: string;
    /** With `resume`, absent is the session's own. */
    effort?: string;
    /** The session's hand-picked tags: the dialog's one, a spawn's named ones, the parent's. */
    tagIds?: number[];
    sessionId?: string; attachments?: string[]; spawnedBy?: string; purpose?: SessionPurpose;
    /**
     * Start on a harness already attached under `sessionId`: `text`, its
     * kickoff with the user's note, goes in place of `prompt`, and is
     * recorded as the harness's once the session exists.
     */
    harness?: { plan: LaunchHarnessPlan; text: string };
    /** The session that wrote `prompt`, when the user did not. */
    from?: SenderSession;
    /** Absent: `default_claude_dir`. */
    claudeDirId?: number;
    /** Absent: the one of the session it resumes or was launched as, else its directory's. */
    provider?: string;
    /** A name already made for the session — the worktree's naming call's —, which takes the place of naming it from its first message. */
    title?: string;
    /** Start with a progress list. A resume keeps its row's, whatever this says. */
    progressList?: boolean;
    /** The New session dialog's switch, when the launch came from it with one offered. */
    progressListChoice?: boolean;
    /** The row was written at the launch (a worktree setup's): it moves to `cwd` rather than being inserted. */
    launched?: boolean;
    /** With `resume`: a new session from a copy of that conversation (spec 2026-11-29-fork-and-handoff-design). */
    forkSession?: boolean;
    /** With `forkSession`: the copy ends before this place, a `PickedMessage.forkUuid`. */
    resumeSessionAt?: string;
    /** Told when the agent did or did not take it. */
    rewind?: Parameters<Runner['start']>[0]['rewind'];
  }): Promise<string> {
    const { cwd, spawnedBy, tagIds = [], purpose, title, launched, progressListChoice, harness, from, permissionMode: askedMode, ...start } = opts;
    const askedDirId = opts.claudeDirId ?? ctx.claudeDirs.defaultId();
    const provider = opts.provider ?? providerOf(opts.resume ?? (launched ? opts.sessionId : undefined)) ?? providerOfDir(askedDirId);
    // A session of its own directory stays there, and a new one of none goes to its provider's.
    const claudeDirId = keepsHistory(provider) ? dirFor(provider, askedDirId) : askedDirId;
    const permissionMode = launchMode(ctx, provider, askedMode);
    // The uuid the first prompt's entry is written under, by which it is recorded as the harness's or the sender's.
    const promptUuid = harness || from ? randomUUID() : undefined;
    if (harness) {
      Object.assign(start, { prompt: harness.text, promptUuid });
      // Just before every spawn of it, a restart's or a Try again's included,
      // so the session's echo of the kickoff never reads as the user's.
      ctx.harness.noteSent(opts.sessionId!, harness.text);
    } else if (promptUuid) Object.assign(start, { promptUuid });
    const resumed = opts.resume
      ? db.select(sessionColumns).from(sessions).where(eq(sessions.id, opts.resume)).get() as SessionRow | undefined
      : undefined;
    const progressList = resumed ? resumed.progress_list : opts.progressList === true;
    // A setup's row moves to the worktree before the start, which reads
    // where the session works from it; back again when the start throws.
    const before = launched && opts.sessionId
      ? db.select({ cwd: sessions.cwd }).from(sessions).where(eq(sessions.id, opts.sessionId)).get()
      : undefined;
    if (before) db.update(sessions).set({ cwd }).where(eq(sessions.id, opts.sessionId!)).run();
    let sessionId: string;
    try {
      if (opts.resume && !opts.forkSession) await waitForExit(opts.resume);
      sessionId = await ctx.runner.start({
        ...(resumed ? resumeOn(resumed) : {}), ...start, cwd, permissionMode, claudeDirId, provider, progressList,
      });
    } catch (err) {
      if (before) db.update(sessions).set({ cwd: before.cwd }).where(eq(sessions.id, opts.sessionId!)).run();
      throw err;
    }
    if (from && promptUuid && !harness) senders.record(sessionId, promptUuid, from);
    if (launched) {
      db.update(sessions)
        .set({
          progressList, progressListChoice: progressListChoice ?? null,
          lastAt: Date.now(), runnerStatus: ctx.runner.status(sessionId) ?? null,
        })
        .where(eq(sessions.id, sessionId))
        .run();
    } else db.insert(sessions)
      .values({
        id: sessionId, projectDir: '', cwd, source: 'web', claudeDirId, provider,
        permissionMode, model: opts.model ?? null, effort: opts.effort ?? null,
        ...bornWith(provider, opts.prompt, sessionId),
        spawnedBy: spawnedBy ?? null,
        purpose: purpose ?? null,
        progressList,
        progressListChoice: progressListChoice ?? null,
        lastAt: Date.now(),
        // The row is born already claimed. `start()` above announced the
        // claim to a row that did not exist yet, so without this a session
        // killed during its very first turn would look to the next boot like
        // one the Runner never owned — the exact window a save-triggered
        // restart lands in (spec 2026-09-21-session-autoheal-design). Read
        // now rather than remembered from `start()`, so a turn that has
        // already finished writes `needs_input` and not a stale `working`.
        runnerStatus: ctx.runner.status(sessionId) ?? null,
      })
      .onConflictDoNothing()
      .run();
    for (const id of tagIds) {
      db.insert(sessionTags)
        .values({ sessionId, tagId: id, origin: 'manual' })
        .onConflictDoNothing()
        .run();
    }
    if (spawnedBy && purpose !== 'crew_member' && galaxies.joinParent(spawnedBy, sessionId)) publishSession(spawnedBy);
    // A browser that minted the id subscribed before this row existed, when
    // its `cwd` could not be looked up yet — so the watch starts here. A
    // setup's session was watched in the main checkout while it was set up:
    // the watch moves into its worktree.
    if (ctx.hub.subscriberCount(`session:${sessionId}`) > 0) {
      if (launched) ctx.branchStatus.unwatchSession(sessionId);
      ctx.branchStatus.watchSession(sessionId, cwd);
    }
    const named = !purpose && title !== undefined && ctx.settings.get(NAME_SESSIONS_KEY) !== 'false';
    if (named) {
      // Only over a derived title, as the titler writes its own first name.
      db.update(sessions).set({ title, titleSource: 'auto' })
        .where(and(eq(sessions.id, sessionId), eq(sessions.titleSource, 'derived')))
        .run();
    }
    // A setup's row can be gone: discarded while its session was starting.
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, sessionId)).get() as SessionRow | undefined;
    if (!row) throw new Error(`session ${sessionId} was discarded while it started`);
    ctx.hub.publish('sessions', { event: 'upsert', session: toApiSession(ctx, row) });
    if (harness && promptUuid && harnessLaunch) {
      // The session runs whatever this says: a failure is recorded, not
      // thrown, so neither the launch nor a setup undoes a session that started.
      try {
        await harnessLaunch.started(sessionId, harness.plan, promptUuid, harness.text, title !== undefined, opts.attachments);
      } catch (err) {
        ctx.errors.record({
          source: 'server', kind: 'api_request', sessionId,
          message: `The harness could not record the start of its first step: ${err instanceof Error ? err.message : String(err)}`,
          detail: err instanceof Error ? (err.stack ?? null) : null,
          context: { while: 'starting a harness launch' },
        });
      }
    }
    if (!purpose && !named) nameFromFirstMessage(sessionId, opts.prompt);
    return sessionId;
  }

  /**
   * Names a session Orbital started from its first message, in the
   * background (spec 2026-10-21-name-on-first-message-design). Called with
   * every message the user sends to a session Orbital started, outside a
   * harness draft; the titler decides from the row whether it is the first.
   * A harness's messages never come through here; a session a harness
   * started is named from its kickoff (`registerHarnessRoutes`).
   */
  function nameFromFirstMessage(id: string, text: string): void {
    if (typeof text !== 'string' || !text || ctx.settings.get(NAME_SESSIONS_KEY) === 'false' || ctx.harness.get(id)) return;
    void ctx.titler.nameFromFirstMessage(id, text);
  }

  /**
   * The pin — a per-session, manual "keep this on the map", which holds even
   * once the session has ended (spec 2026-09-20-pinned-sessions-design, spec
   * 2026-09-24-sessions-end-only-by-hand-design § 3). `pinned: true` stamps
   * the row with now, `false` clears it; the map applies it client-side, so
   * the server's whole job is the stamp and the ordering it feeds.
   */
  app.put('/api/sessions/:id/pinned', (req, reply) => {
    const { id } = req.params as { id: string };
    const { pinned } = (req.body ?? {}) as { pinned?: unknown };
    if (typeof pinned !== 'boolean') {
      return reply.code(400).send({ error: 'pinned must be a boolean' });
    }
    const result = db
      .update(sessions)
      .set({ pinnedAt: pinned ? Date.now() : null })
      .where(eq(sessions.id, id))
      .run();
    if (result.changes === 0) return reply.code(404).send({ error: 'not found' });
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as SessionRow;
    ctx.hub.publish('sessions', { event: 'upsert', session: toApiSession(ctx, row) });
    return { ok: true };
  });

  /** What a delivery did, and the uuid the turn's entry is written under when it started one. */
  interface Delivery {
    outcome: DeliveryOutcome;
    uuid: string | null;
    /** The turn was the send of a pending rewind (spec 2026-09-29-rewind-design § Runner). */
    rewind?: true;
    /** `folder_missing`: the folder the session would have been started in. */
    path?: string;
  }

  /**
   * One delivery path for anything Orbital says INTO a session: the composer's
   * text, a harness's, a limit reset's, a login's continuation. Sends if the
   * runner holds the session; otherwise revives it by resuming — unless a
   * terminal owns it, which cannot be taken over.
   *
   * A session whose worktree is being set up, or could not be, has no
   * process and no transcript, and the directory on its row is the main
   * checkout: a revive would start it there. It takes nothing — `in_setup`;
   * the composer's messages are queued for it before they get here.
   */
  async function deliverToSession(id: string, text: string, attachments?: string[], from?: SenderSession): Promise<Delivery> {
    if (setupStore.pending(id)) return { outcome: 'in_setup', uuid: null };
    return deliverNow(id, text, attachments, from);
  }

  /** `deliverToSession` past its setup guard: the setup's own queue goes in through here. */
  async function deliverNow(id: string, text: string, attachments?: string[], from?: SenderSession): Promise<Delivery> {
    if (!from) return deliverAs(id, text, attachments);
    const uuid = randomUUID();
    senders.record(id, uuid, from);
    let delivery: Delivery | null = null;
    try {
      delivery = await deliverAs(id, text, attachments, { uuid, from });
      return delivery;
    } finally {
      // Not delivered, or taken as the answer to what the session was asking: no entry is written under it.
      if (delivery?.uuid !== uuid) senders.forget(id, uuid);
    }
  }

  /** The sessions of a provider that keeps its conversations that a message is starting again. */
  const reviving = new Map<string, Promise<unknown>>();

  async function deliverAs(id: string, text: string, attachments?: string[], by?: { uuid: string; from: SenderSession }): Promise<Delivery> {
    // Writing to an ended session reopens it, whichever path below delivers
    // the message — a session someone is typing into is evidently not over
    // (spec 2026-09-24-sessions-end-only-by-hand-design § 1). Only once it
    // was delivered, though: a revive that throws leaves the session ended.
    const reopen = () => db.update(sessions).set({ endedAt: null }).where(eq(sessions.id, id)).run();
    // A pending rewind before anything else: until a turn lands, the file's
    // newest leaf is still the old branch, and a plain send or revive would
    // carry on from it (spec 2026-09-29-rewind-design § Runner).
    const pending = rewindStore.pending(id);
    if (pending) return sendRewind(id, pending, text, attachments, reopen, by?.uuid);
    try {
      const uuid = by ? ctx.runner.send(id, text, attachments, by) : ctx.runner.send(id, text, attachments);
      reopen();
      return { outcome: 'sent', uuid };
    } catch {
      // Inactive in the runner — revive by resuming, unless it's live in a
      // terminal (which owns the SDK process and can't be taken over).
      const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as
        | SessionRow
        | undefined;
      if (!row) return { outcome: 'not_found', uuid: null };
      if (ctx.registry.get(id)) return { outcome: 'terminal', uuid: null };
      // Nothing is spawned into a folder that is gone, and the message is
      // not lost: the client keeps it and offers where to continue (spec
      // 2026-12-08-move-a-session-to-another-folder-design § The check).
      if (!ctx.runner.folderExists(row.cwd)) return { outcome: 'folder_missing', uuid: null, path: row.cwd };
      const uuid = by?.uuid ?? randomUUID();
      const start = () => revive(row, text, attachments, reopen, { promptUuid: uuid });
      if (!conversations.keeps(id)) await start();
      else {
        // One that came while another message waited to start it is sent to what that one started.
        const under = reviving.get(id);
        if (under) {
          await under.catch(() => {});
          return deliverAs(id, text, attachments, by);
        }
        const mine = waitForExit(id).then(start).finally(() => reviving.delete(id));
        reviving.set(id, mine);
        await mine;
      }
      return { outcome: 'revived', uuid };
    }
  }

  /**
   * Waits out a process that was let go and is still ending, where the
   * provider keeps the conversation: it holds the conversation until it is
   * gone, and refuses a second one. Claude's holds nothing.
   */
  async function waitForExit(id: string): Promise<void> {
    if (conversations.keeps(id) && ctx.runner.isExiting(id)) await ctx.runner.stopAndWait(id, ctx.rewindStopTimeoutMs);
  }

  // ---- Usage limits (spec: 2026-10-03-usage-limits-design) ---------------

  if (ctx.limits) {
    const limits = ctx.limits;
    // A wait firing goes into the session the way the composer's text does:
    // sent if the Runner holds it, revived by resuming if not.
    limits.deliver = (id, text, attachments, from) => deliverToSession(id, text, attachments.length ? attachments : undefined, from);

    // The other members' directories are merged in for this device's own
    // windows; a request that came over a channel gets this device's alone
    // (spec 2026-10-20-limit-suns-design § 1).

    /** The cached snapshot at once; a read behind it when it is older than the interval. */
    app.get('/api/limits', (req) => limits.get(req.headers[DEVICE_HEADER] !== undefined));

    /** Read again, and answer with what was read. */
    app.post('/api/limits/refresh', async (req) => {
      const own = req.headers[DEVICE_HEADER] !== undefined;
      await limits.refreshAll(own);
      return limits.snapshot(own);
    });

    /** A crew waits as a whole: its lead's Cancel is everybody's. */
    const cancelWait = (id: string, cancelled: boolean): boolean =>
      [id, ...(ctx.crew?.isEnabled() ? ctx.crew.members(id).map((m) => m.sessionId) : [])].filter((one) => limits.setCancelled(one, cancelled)).length > 0;

    /** Cancel and Undo apply to this wait only; the setting is untouched. */
    app.post('/api/sessions/:id/limit-wait/cancel', (req, reply) => {
      const { id } = req.params as { id: string };
      return cancelWait(id, true) ? reply.code(204).send() : reply.code(404).send({ error: 'no_wait' });
    });
    app.post('/api/sessions/:id/limit-wait/undo', (req, reply) => {
      const { id } = req.params as { id: string };
      return cancelWait(id, false) ? reply.code(204).send() : reply.code(404).send({ error: 'no_wait' });
    });
  }

  /**
   * Starts a sleeping (or terminal-exited) session again by resuming it with
   * this turn — plain, or truncating when `rewind` says where to fork.
   */
  async function revive(
    row: SessionRow, text: string, attachments: string[] | undefined, reopen: () => void,
    extra: Pick<Parameters<Runner['start']>[0], 'promptUuid' | 'resumeSessionAt' | 'resumeDropsTurn' | 'rewind'>,
  ): Promise<void> {
    const id = row.id;
    const permissionMode = modeOfRow(row);
    // Reopened ahead of the start, not after it: the Runner announces the
    // revived session as it starts, and it reads the row for that.
    reopen();
    try {
      await ctx.runner.start({
        cwd: row.cwd, prompt: text, permissionMode, resume: id,
        // Its own directory, never a choice: the transcript and the login are there.
        claudeDirId: launchDirOf(row.claude_dir_id),
        ...resumeOn(row),
        // Without this, reviving silently moved the session onto the CLI's
        // default model.
        model: row.model ?? undefined,
        // And without its progress list's tool, its appendix sentence and the CLI's task tools taken away.
        progressList: row.progress_list,
        // The revive is the same turn the send would have been, images included.
        attachments,
        ...extra,
      });
    } catch (err) {
      db.update(sessions).set({ endedAt: row.ended_at }).where(eq(sessions.id, id)).run();
      throw err;
    }
    // The session is Orbital's now. Left `terminal`, the row reads as
    // {source: terminal, status: live} — the exact shape `isReadOnly`
    // locks the composer on (fix: reviving-a-terminal-session-leaves-it-read-only).
    //
    // And the revive is a turn starting, which retires the interrupted
    // mark. The Runner cannot say so here: a started session is born
    // `working`, so no status transition fires for the turn it opens with.
    db.update(sessions).set({ source: 'web', interruptedAt: null }).where(eq(sessions.id, id)).run();
    publishRow(id);
  }

  /**
   * The send of a pending rewind (spec 2026-09-29-rewind-design § Runner):
   * whatever still runs the session is stopped and awaited, and the turn goes
   * out as a truncating resume at the fork. The pending row stays until the
   * CLI answers — `system/init` makes it a sent rewind, a refusal deletes it.
   */
  async function sendRewind(
    id: string, pending: PendingRewind, text: string, attachments: string[] | undefined, reopen: () => void,
    uuid: string = randomUUID(),
  ): Promise<Delivery> {
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as
      | SessionRow
      | undefined;
    if (!row) return { outcome: 'not_found', uuid: null };
    if (ctx.registry.get(id)) return { outcome: 'terminal', uuid: null };
    if (!ctx.runner.folderExists(row.cwd)) return { outcome: 'folder_missing', uuid: null, path: row.cwd };
    await stopForRewind(id);
    await revive(row, text, attachments, reopen, {
      promptUuid: uuid,
      resumeSessionAt: pending.forkUuid,
      resumeDropsTurn: pending.dropsTurn ?? undefined,
      rewind: {
        started: () => rewindStarted(id),
        refused: (message) => rewindRefused(id, message),
      },
    });
    return { outcome: 'revived', uuid, rewind: true };
  }

  /**
   * Stops the session and waits for its process to be gone. A timeout is
   * recorded and thrown as `RewindStopError` — failing the rewind visibly
   * rather than racing a second process onto the same transcript.
   */
  async function stopForRewind(id: string): Promise<void> {
    try {
      await ctx.runner.stopAndWait(id, ctx.rewindStopTimeoutMs);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      ctx.errors.record({
        source: 'server',
        kind: 'rewind_failed',
        sessionId: id,
        message: `Rewind failed: ${message}`,
        detail: err instanceof Error ? (err.stack ?? null) : null,
        context: { while: 'stopping the session for a rewind' },
      });
      throw new RewindStopError(message);
    }
  }

  /** Tells every window on the session to read its transcript again. */
  function publishReset(id: string): void {
    conversations.changed(id);
    ctx.hub.publish(`session:${id}`, { event: 'transcript_reset' });
  }

  /**
   * A pending rewind's edges move the status of a session nobody runs
   * (`statusOf`), which no Runner transition announces: the map hears it
   * through the row, the panel on its own topic.
   */
  function publishRewindEdge(id: string): void {
    publishReset(id);
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as SessionRow | undefined;
    if (!row) return;
    ctx.hub.publish(`session:${id}`, { event: 'status', status: statusOf(ctx, row) });
    ctx.hub.publish('sessions', { event: 'upsert', session: toApiSession(ctx, row) });
  }

  /**
   * The CLI took the truncating resume (spec 2026-09-29-rewind-design §
   * After a rewind is sent): the pending row becomes a sent one, and the
   * context reading of the dropped branch goes.
   */
  function rewindStarted(id: string): void {
    if (!rewindStore.promote(id)) return;
    ctx.progress?.rewindSent(id);
    db.update(sessions).set({ contextUsedTokens: null }).where(eq(sessions.id, id)).run();
    publishReset(id);
    publishRow(id);
  }

  /**
   * The CLI refused the truncating resume. Nothing was sent and nothing
   * written; the rewind is undone, and the client — told by `rewind_refused`
   * — keeps the edited text as an ordinary draft. Never retried: the refusal
   * is deterministic.
   */
  function rewindRefused(id: string, message: string): void {
    const pending = rewindStore.takePending(id);
    ctx.progress?.forget(id);
    const restored = pending
      ? `${pending.hiddenCount} hidden message${pending.hiddenCount === 1 ? '' : 's'} restored`
      : 'nothing to restore';
    ctx.errors.record({
      source: 'server',
      kind: 'rewind_refused',
      sessionId: id,
      message: `${conversations.keeps(id) ? ctx.runner.providers.nameOf(providerOf(id)!) : 'The CLI'} refused the rewind; ${restored}`,
      detail: message,
      context: pending
        ? {
            targetUuid: pending.targetUuid, forkUuid: pending.forkUuid,
            dropsTurn: pending.dropsTurn, hiddenCount: pending.hiddenCount,
          }
        : null,
    });
    ctx.hub.publish(`session:${id}`, {
      event: 'rewind_refused', message, hiddenCount: pending?.hiddenCount ?? null,
    });
    publishRewindEdge(id);
  }

  /**
   * The session that wrote a request's message, or undefined for the user: by
   * the tool call the request comes from, or by the channel of the device it
   * comes from (`MessageSenders`). `claimed`, the body's `from`, is read from
   * another device alone; no agent's words reach it, since the device it
   * runs on writes it.
   */
  function senderOf(req: FastifyRequest, claimed: unknown): SenderSession | undefined {
    const caller = callerSession(req.headers, ctx.controlKey);
    if (caller !== null) return senders.describe(caller) ?? undefined;
    const device = req.headers[DEVICE_HEADER];
    return (typeof device === 'string' ? senders.fromMember(device, claimed) : null) ?? undefined;
  }

  /** What only Orbital answers: sent as a message, it would reach the agent as text. */
  const LOCAL_COMMANDS = new Set(ORBITAL_COMMANDS.map((c) => `/${c.name}`));

  app.post('/api/sessions/:id/messages', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { text, attachments, from: claimed } = req.body as { text: string; attachments?: string[]; from?: unknown };
    const from = senderOf(req, claimed);
    if (invalidAttachments(attachments)) {
      return reply.code(400).send({ error: 'invalid_attachment' });
    }
    // The client opens pick mode on `/rewind`; one that sends it anyway must
    // not hand the agent the word (spec 2026-09-29-rewind-design § Behaviour 1).
    if (typeof text === 'string' && (LOCAL_COMMANDS.has(text.trim()) || isAutoCompactCommand(text))) {
      return reply.code(400).send({ error: 'local_command' });
    }
    // A session waiting for a limit reset does not take the message now: it
    // is held and sent at the reset, in place of the continuation text (spec
    // 2026-10-03-usage-limits-design § Writing to a waiting session).
    if (ctx.limits?.queue(id, typeof text === 'string' ? text : '', attachments, from)) {
      return { ok: true, queued: true };
    }
    // Nor does a session whose worktree is being set up, or could not be:
    // it goes in after the first prompt, once the session starts (spec
    // 2026-11-09-worktree-setup-in-background-design § Messages).
    if (setupStore.queue(id, { text: typeof text === 'string' ? text : '', ...(attachments?.length ? { attachments } : {}), ...(from ? { from } : {}) })) {
      // A started session's queue a restart left waits for this: it goes in now, ahead of this one.
      setups.resume(id);
      return { ok: true, queued: true };
    }
    // Read before delivering: a revive turns a terminal session's `source`
    // into `web`, and only a session Orbital started is named.
    const launched = db.select({ source: sessions.source, purpose: sessions.purpose })
      .from(sessions).where(eq(sessions.id, id)).get();
    let delivery: Delivery;
    try {
      delivery = await deliverToSession(id, text, attachments, from);
    } catch (err) {
      if (err instanceof RewindStopError) return reply.code(504).send({ error: 'stop_timeout', message: err.message });
      throw err;
    }
    if (delivery.uuid) publishSentTurn(id, delivery.uuid, text, attachments, from);
    if (delivery.uuid && !from) ctx.crew?.userActed(id);
    if ((delivery.outcome === 'sent' || delivery.outcome === 'revived')
      && launched?.source === 'web' && !launched.purpose) nameFromFirstMessage(id, text);
    return deliveryReply(delivery, reply, 'session is live in a terminal');
  });

  /**
   * Puts a turn the composer sent on the session's topic. The SDK does not
   * replay it, and only the client that sent it holds a copy — without this
   * every other window, and a phone, would see it only once the transcript
   * was read again. The sender's copy takes this one's place by text and
   * images, so both carry the image entries the same way.
   */
  function publishSentTurn(id: string, uuid: string, text: string, attachments?: string[], from?: SenderSession) {
    const images = (attachments ?? []).flatMap((ref) => ctx.images.entry(ref) ?? []);
    const turn: ChatMessage = {
      id: `${SENT_TURN_PREFIX}${uuid}`,
      role: 'user',
      text,
      timestamp: new Date().toISOString(),
      uuid,
      ...(from ? { fromSession: from } : {}),
      ...(images.length > 0 ? { images } : {}),
    };
    ctx.hub.publish(`session:${id}`, { event: 'message', message: turn });
  }

  /**
   * The answer every turn-sending route gives. `uuid` names the turn's
   * transcript entry — the client holds its own copy of the turn, which the
   * Runner never publishes, and a rewind needs the name.
   */
  function deliveryReply(delivery: Delivery, reply: FastifyReply, terminalError: string) {
    if (delivery.outcome === 'not_found') return reply.code(404).send({ error: 'not found' });
    if (delivery.outcome === 'terminal') return reply.code(409).send({ error: terminalError });
    if (delivery.outcome === 'in_setup') return reply.code(409).send({ error: 'in_setup' });
    if (delivery.outcome === 'folder_missing') {
      return reply.code(409).send({ error: 'folder_missing', message: FOLDER_MISSING_MESSAGE, path: delivery.path });
    }
    return {
      ok: true,
      ...(delivery.outcome === 'revived' ? { revived: true } : {}),
      ...(delivery.uuid ? { uuid: delivery.uuid } : {}),
      ...(delivery.rewind ? { rewind: true } : {}),
    };
  }

  // ---- Rewind (spec: 2026-09-29-rewind-design) ---------------------------

  /** A user's message as a place to go back to: where the conversation is cut, in the words of its provider. */
  interface PickedMessage {
    forkUuid: string;
    /** The turn that is all a rewind here drops; null when more goes with it. */
    dropsTurn: string | null;
    text: string;
  }

  /** Null for a message that cannot be picked. Rejects where the provider cannot be asked. */
  async function pickMessage(id: string, uuid: string): Promise<PickedMessage | null> {
    if (conversations.keeps(id)) {
      const place = await conversations.rewindPlace(id, uuid);
      return place && { forkUuid: place.at, dropsTurn: place.newest ? place.at : null, text: place.text };
    }
    const target = readBranchOf(id)?.targets.get(uuid);
    return target ? { forkUuid: target.forkUuid, dropsTurn: target.newest ? uuid : null, text: target.text } : null;
  }

  /**
   * Picks a rewind: the conversation goes back to just before one of the
   * user's messages, pending until the next send. The client has already
   * asked whether to stop a working session, so a live query is stopped —
   * and its process awaited — before the row is stored.
   *
   * 400 for a malformed body, 404 for an unknown session, 409 for a session
   * a terminal holds (`terminal_session`), one with a rewind already pending
   * (`rewind_pending`) or a uuid that is not a pickable entry of the live
   * branch (`not_rewindable`), 504 when the process would not stop.
   */
  app.post('/api/sessions/:id/rewind', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { uuid?: unknown; hiddenCount?: unknown; draft?: unknown };
    if (typeof body.uuid !== 'string' || !body.uuid) {
      return reply.code(400).send({ error: 'uuid is required' });
    }
    if (typeof body.hiddenCount !== 'number' || !Number.isSafeInteger(body.hiddenCount) || body.hiddenCount < 0) {
      return reply.code(400).send({ error: 'hiddenCount must be a non-negative integer' });
    }
    if (body.draft !== undefined && typeof body.draft !== 'string') {
      return reply.code(400).send({ error: 'draft must be a string' });
    }
    const uuid = body.uuid;
    /** The place to cut at, or why there is none. */
    const pick = async (): Promise<PickedMessage | { status: number; body: object }> => {
      const conflict = (error: string) => ({ status: 409, body: { error } });
      if (ctx.registry.get(id)) return conflict('terminal_session');
      if (rewindStore.pending(id)) return conflict('rewind_pending');
      try {
        return await pickMessage(id, uuid) ?? conflict('not_rewindable');
      } catch (err) {
        return { status: 503, body: historyUnavailable(err) };
      }
    };
    if (!db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, id)).get()) {
      return reply.code(404).send({ error: 'not found' });
    }
    const early = await pick();
    if ('status' in early) return reply.code(early.status).send(early.body);
    try {
      await stopForRewind(id);
    } catch (err) {
      if (err instanceof RewindStopError) return reply.code(504).send({ error: 'stop_timeout', message: err.message });
      throw err;
    }
    // Asked again: the stopped turn may have written on, and another window
    // may have picked while this one waited.
    const target = await pick();
    if ('status' in target) return reply.code(target.status).send(target.body);
    rewindStore.createPending({
      sessionId: id,
      targetUuid: uuid,
      forkUuid: target.forkUuid,
      dropsTurn: target.dropsTurn,
      hiddenCount: body.hiddenCount,
      text: target.text,
      priorDraft: typeof body.draft === 'string' ? body.draft : '',
      createdAt: Date.now(),
    });
    // The progress list follows the cut branch, as the transcript does.
    ctx.progress?.forget(id);
    publishRewindEdge(id);
    return { text: target.text };
  });

  /** Cancels a pending rewind; the composer gets back the draft it held before the pick. */
  app.delete('/api/sessions/:id/rewind', (req, reply) => {
    const { id } = req.params as { id: string };
    if (!db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, id)).get()) {
      return reply.code(404).send({ error: 'not found' });
    }
    const pending = rewindStore.takePending(id);
    if (!pending) return reply.code(404).send({ error: 'no_rewind_pending' });
    ctx.progress?.forget(id);
    publishRewindEdge(id);
    return { draft: pending.priorDraft };
  });

  // ---- Walkthrough (spec: 2026-09-23-walkthrough-design) ----------------

  function spineFor(id: string): { row: SessionRow; spine: Spine; transcriptPath: string } | null {
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as SessionRow | undefined;
    if (!row) return null;
    const transcriptPath = ctx.transcriptPath(id, row.project_dir, row.claude_dir_id);
    // The subagents' files feed the walkthrough too, so they are part of the
    // stamp: an agent that writes on changes it while the parent file sits
    // still.
    const stamp = `${fileStamp(transcriptPath) ?? conversations.whole(id).stamp}#${dirStamp(subagentDirOf(transcriptPath))}`;
    const spine = spines.get(transcriptPath, stamp, () =>
      buildWalkthrough(readTranscriptMessages(id) ?? [], readSubagentMessages(transcriptPath, ctx.images)),
    );
    return { row, spine, transcriptPath };
  }

  /**
   * The spine with its narration. The narration is read per request, never
   * cached with the spine: it changes when a query lands, not when the
   * transcript does (spec 2026-09-30-narrate-out-of-band-design § Storage
   * and state).
   */
  function walkthroughOf(id: string, spine: Spine): Walkthrough {
    return { ...spine, ...narrationFields(ctx.narrator.state(id), spine.steps.map((s) => s.id)) };
  }

  app.get('/api/sessions/:id/walkthrough', { preHandler: readFirst }, (req, reply) => {
    const { id } = req.params as { id: string };
    const found = spineFor(id);
    if (!found) return reply.code(404).send({ error: 'not found' });
    return { session: toApiSession(ctx, found.row), walkthrough: walkthroughOf(id, found.spine) };
  });

  /** The header's entry control asks this; it is the same parse, smaller answer. */
  app.get('/api/sessions/:id/walkthrough/summary', { preHandler: readFirst }, (req, reply) => {
    const { id } = req.params as { id: string };
    const found = spineFor(id);
    if (!found) return reply.code(404).send({ error: 'not found' });
    const w = found.spine;
    return {
      steps: w.steps.length,
      files: w.files.length,
      blindAlleys: w.steps.filter((s) => s.fate.some((f) => f.kind === 'reverted')).length,
      subagents: w.steps.filter((s) => s.subagent !== null).length,
    };
  });

  /**
   * Starts a narrate query and answers before it runs (spec
   * 2026-09-30-narrate-out-of-band-design § The query). Nothing is sent into
   * the session, so a running, ended or terminal session narrates the same;
   * the one refusal besides an empty walkthrough is a query already in
   * flight for it. The page hears the row change on `session:<id>` — now,
   * as it goes pending, and again when the narrator finishes.
   */
  app.post('/api/sessions/:id/walkthrough/narrate', { preHandler: readFirst }, (req, reply) => {
    const { id } = req.params as { id: string };
    const found = spineFor(id);
    if (!found) return reply.code(404).send({ error: 'not found' });
    if (found.spine.steps.length === 0) return reply.code(400).send({ error: 'no_steps' });
    if (ctx.narrator.running(id)) return reply.code(409).send({ error: 'narrate_running' });
    const digest = buildNarrateDigest(
      found.spine,
      readTranscriptMessages(id) ?? [],
      readSubagentMessages(found.transcriptPath, ctx.images),
    );
    void ctx.narrator.start(id, digest, found.spine.steps.map((s) => s.id));
    ctx.hub.publish(`session:${id}`, { event: 'walkthrough_narration' });
    return reply.code(202).send({ ok: true });
  });

  /**
   * The answer to a parked decision (specs
   * 2026-09-20-interactive-decisions-design § Channel and
   * 2026-09-23-permission-and-plan-decisions-design § Channel). REST rather
   * than the hub because answering has a real outcome the client has to hear:
   * the decision may already be gone — answered in another window,
   * interrupted, or ended — and that is this 404.
   *
   * ONE endpoint for all three kinds, with the body read against the kind the
   * server is actually parked on rather than against whatever the client
   * thinks it is looking at. A client one version behind cannot approve a
   * permission prompt by posting question answers at it, and cannot corrupt a
   * tool's input by posting a verdict at a question.
   *
   * - `question` takes `{answers}`, complete or nothing: one entry per
   *   question, keyed by the question's own text, which is the shape the SDK
   *   takes it in. What each answer *says* is the client's business; only its
   *   presence is checked here.
   * - `permission` and `plan` take `{approved, message?}`. `message` is what
   *   the model reads back from a refusal. A yes with `forSession` holds for
   *   the rest of the session where the ask `offersSession`.
   */
  app.post('/api/sessions/:id/decision/:decisionId', (req, reply) => {
    const { id, decisionId } = req.params as { id: string; decisionId: string };
    // The session's own turn waits on the card, but a helper of its may still
    // run (adr an-agent-cannot-answer-for-its-own-harness).
    if (callerSession(req.headers, ctx.controlKey) === id) {
      return reply.code(403).send({ error: 'users_only', message: 'A session does not answer what it asked the user.' });
    }
    // The lookup comes first now: which body is valid depends on the kind, so
    // there is nothing to check a payload against until the decision is known.
    // A session with nothing parked is still the same 404 it always was.
    let pending = ctx.runner.pendingDecision(id);
    // A waiting view is answered by its own id while a decision is shown in front of it.
    if (pending && pending.id !== decisionId) pending = ctx.runner.waitingView(id);
    if (!pending || pending.id !== decisionId) return reply.code(404).send({ error: 'not found' });
    if (pending.usersOnly && isControlRequest(req.headers, ctx.controlKey)) {
      return reply.code(403).send({ error: 'users_only', message: 'Only the user answers this.' });
    }
    const body = (req.body ?? {}) as { answers?: unknown; approved?: unknown; message?: unknown; value?: unknown; forSession?: unknown };

    let answer: DecisionAnswer;
    if (pending.kind === 'view') {
      // A waiting view (spec 2026-11-18-generated-views-design § The bridge):
      // `{value}`, what the page sent, or `{approved: false}`, closed unsent.
      // A phone from before views (0.26.1 and older) draws it as a permission
      // card: its refusal with a reason answers the view in words
      // (`Runner.answerDecision`), and its approval, which carries nothing to
      // answer with, is refused in words the phone shows.
      if (body.approved === false) {
        if (body.message !== undefined && typeof body.message !== 'string') {
          return reply.code(400).send({ error: 'message must be a string' });
        }
        answer = { approved: false, ...(typeof body.message === 'string' ? { message: body.message } : {}) };
      } else {
        if (!Object.prototype.hasOwnProperty.call(body, 'value') || body.value === undefined) {
          return reply.code(400).send({
            error: body.approved === true
              ? 'This is a view waiting for an answer from its page. Type the answer instead, or update Orbital on this phone to use the view.'
              : 'view_needs_value',
          });
        }
        const bytes = viewValueBytes(body.value);
        if (bytes === null || bytes > VIEW_SEND_MAX_BYTES) {
          return reply.code(400).send({ error: 'value_too_large' });
        }
        answer = { value: body.value };
      }
    } else if (pending.kind === 'question') {
      const { answers } = body;
      if (
        !answers ||
        typeof answers !== 'object' ||
        Array.isArray(answers) ||
        Object.values(answers).some((a) => typeof a !== 'string')
      ) {
        return reply.code(400).send({ error: 'answers must be an object of strings' });
      }
      const given = answers as Record<string, string>;
      if (decisionQuestions(pending.input).some((q) => typeof given[q] !== 'string')) {
        return reply.code(400).send({ error: 'answers is missing a question' });
      }
      answer = given;
    } else {
      if (typeof body.approved !== 'boolean') {
        return reply.code(400).send({ error: 'approved must be a boolean' });
      }
      if (body.message !== undefined && typeof body.message !== 'string') {
        return reply.code(400).send({ error: 'message must be a string' });
      }
      if (body.forSession !== undefined && typeof body.forSession !== 'boolean') {
        return reply.code(400).send({ error: 'forSession must be a boolean' });
      }
      answer = {
        approved: body.approved,
        ...(body.forSession ? { forSession: true } : {}),
        ...(typeof body.message === 'string' ? { message: body.message } : {}),
      };
    }

    // Re-read rather than trusting the lookup above: the decision may have
    // settled between the two, which is the same 404 as never having existed.
    if (!ctx.runner.answerDecision(id, decisionId, answer)) {
      return reply.code(404).send({ error: 'not found' });
    }
    return { ok: true };
  });

  app.post('/api/sessions/:id/interrupt', async (req) => {
    // The live Stop hook notice's Cancel names its notice: a request that
    // arrives once it is down does nothing (`Runner.interrupt`). The Stop
    // button sends no body.
    const { stopHookNotice } = (req.body ?? {}) as { stopHookNotice?: unknown };
    await ctx.runner.interrupt(
      (req.params as { id: string }).id,
      typeof stopHookNotice === 'string' ? { stopHookNotice } : {},
    );
    if (stopHookNotice === undefined) ctx.crew?.leadStopped((req.params as { id: string }).id);
    return { ok: true };
  });

  app.post('/api/sessions/:id/model', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { model, effort: rawEffort } = (req.body ?? {}) as { model?: unknown; effort?: unknown };
    if (typeof model !== 'string' || !model) {
      return reply.code(400).send({ error: 'model is required' });
    }
    const asked = rawEffort ?? undefined;
    if (asked !== undefined && (typeof asked !== 'string' || !asked)) {
      return reply.code(400).send({ error: INVALID_EFFORT });
    }
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as
      | SessionRow
      | undefined;
    if (!row) return reply.code(404).send({ error: 'not found' });
    // A session the terminal owns is not ours to reconfigure — the same rule
    // that stops us from sending it messages.
    if (ctx.registry.get(id)) {
      return reply.code(409).send({ error: 'session is live in a terminal' });
    }
    // Its models are known only where the provider lists them; one that cannot
    // be asked now keeps whatever it is told, and says so when it starts.
    const provider = await ctx.runner.availability.of(row.provider);
    const refusal = provider?.status === 'ready' ? choiceRefusal(provider, { model, effort: asked }) : null;
    if (refusal) return reply.code(400).send(refusal);
    const effort = provider ? effortOn(provider, model, asked, row.effort) : undefined;
    if (ctx.runner.status(id)) {
      await ctx.runner.setModel(id, model, effort);
    }
    // An ended session keeps the choice too: it is what the revive resumes on.
    // Another model's window is not this one's; the next turn says what is.
    db.update(sessions).set({ model, effort: effort ?? null, ...(model !== row.model ? { compactWindow: null } : {}) }).where(eq(sessions.id, id)).run();
    const updated = db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as SessionRow;
    ctx.hub.publish('sessions', { event: 'upsert', session: toApiSession(ctx, updated) });
    return { ok: true };
  });

  app.post('/api/sessions/:id/permission-mode', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { mode } = (req.body ?? {}) as { mode?: unknown };
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as
      | SessionRow
      | undefined;
    if (!row) return reply.code(404).send({ error: 'not found' });
    if (!ctx.runner.providers.hasMode(row.provider, mode)) {
      return reply.code(400).send({ error: 'mode must be a permission mode' });
    }
    // Same rule as the model switch: a terminal-owned session is not ours.
    if (ctx.registry.get(id)) {
      return reply.code(409).send({ error: 'session is live in a terminal' });
    }
    if (ctx.runner.status(id)) {
      await ctx.runner.setPermissionMode(id, mode);
    }
    // An ended session keeps the choice too: the revive resumes in it.
    db.update(sessions).set({ permissionMode: mode }).where(eq(sessions.id, id)).run();
    await ctx.crew?.modeChanged(id);
    publishRow(id);
    return { ok: true };
  });

  /**
   * Writes the user's "this session is over" stamp — `now` to end, null to
   * reopen — and republishes the row, since `statusOf` reads it for every
   * Orbital session the Runner holds no process for (spec
   * 2026-09-24-sessions-end-only-by-hand-design § 1). The Runner only stops
   * processes; ending is this stamp, which is why the routes write it.
   */
  function stampEnded(id: string, endedAt: number | null): void {
    db.update(sessions).set({ endedAt }).where(eq(sessions.id, id)).run();
    publishRow(id);
  }

  function publishRow(id: string): void {
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as SessionRow;
    ctx.hub.publish('sessions', { event: 'upsert', session: toApiSession(ctx, row) });
  }

  /**
   * Ends a session: the stamp, and the process stopped if there is one.
   * Stamped before the stop, not after it — the Runner's release is
   * announced with whatever the row says at that moment, and announced ahead
   * of the stamp it would show every client the session `idle` before it
   * read `ended`. The republish after covers a session with no process to
   * release.
   *
   * `unpin` clears the pin in that same write: the trash ends a pinned
   * session, and an end and an unpin sent apart gave the map a row that was
   * ended yet still pinned in between — the planet faded back in, then out.
   */
  async function endSession(id: string, opts: { unpin?: boolean } = {}): Promise<void> {
    // A session that never ran has nothing to keep: ending it discards it.
    if (discardSession(id)) return;
    db.update(sessions)
      .set(opts.unpin ? { endedAt: Date.now(), pinnedAt: null } : { endedAt: Date.now() })
      .where(eq(sessions.id, id))
      .run();
    // A harness with steps left pauses, "session ended in step N", ready to be
    // carried into a new session from Clear (spec 2026-10-02-harness-redesign-design § 8).
    ctx.harness.sessionEnded(id);
    // Ending the session drops its wait for a limit reset, unfired.
    ctx.limits?.drop(id);
    // And its place on a login's continuation list: a login does not reopen it.
    ctx.logins?.forget(id);
    // The user's terminals go with the session they belong to. Only here, on
    // the user's End or Clear: a terminal session the CLI ended keeps them.
    ctx.terminals.closeSession(id);
    await ctx.runner.stop(id);
    publishRow(id);
    await ctx.crew?.leadEnded(id);
    // An ended drafting conversation is gone from everywhere, the map included.
    const ended = db.select({ purpose: sessions.purpose }).from(sessions).where(eq(sessions.id, id)).get();
    if (ended?.purpose === 'harness_draft') ctx.hub.publish('sessions', { event: 'remove', sessionId: id });
  }

  /**
   * Waits for an ended session's process to be gone before its worktree is
   * removed from under it. One that will not go is left to the removal:
   * git removes the directory either way.
   */
  async function stoppedForRemoval(id: string): Promise<void> {
    try {
      await ctx.runner.stopAndWait(id, ctx.rewindStopTimeoutMs);
    } catch (err) {
      console.warn(`orbital: session ${id} had not stopped before its worktree was removed:`, err);
    }
  }

  /** Ends a session without removing its worktree, which is the user's *Keep* of it. */
  async function endKeepingWorktree(row: SessionRow, end: (id: string) => Promise<void>): Promise<void> {
    const tree = worktrees.linkedTreeOf(row);
    await end(row.id);
    if (tree) worktrees.dismiss(tree.dirs.root);
  }

  registerGalaxyRoutes(app, {
    galaxies,
    sessionExists: (id) => !ctx.crew?.hides(id) && db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, id)).get() !== undefined,
    statusOf: (row) => statusOf(ctx, row),
    sourceOf: (row) => sourceOf(ctx, row),
    end: (row) => endKeepingWorktree(row, endSession),
    failed: (sessionId, err) => {
      ctx.errors.record({
        source: 'server', kind: 'api_request', sessionId,
        message: `The session could not be ended with its group: ${err instanceof Error ? err.message : String(err)}`,
        detail: err instanceof Error ? (err.stack ?? null) : null,
        context: { while: 'ending a group' },
      });
    },
    publish: publishSession,
  });

  if (ctx.standing) {
    const { standing } = ctx;
    const rowOfRound = (id: string) => db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, id)).get();
    standing.useHost({
      addTree: (cwd, branch, sessionId) => addRoundTree(worktrees, new GitCommands(), cwd, branch, sessionId),
      // Nobody is there to answer a prompt: what holds a round is the check before each call (`standing/guard.ts`).
      launch: ({ claudeDirId, model, ...round }) => launchSession({
        ...round, claudeDirId, ...(model ? { model } : {}), permissionMode: 'bypassPermissions', purpose: 'standing_round',
      }),
      end: async (id) => {
        // One that did not start has no row.
        if (!rowOfRound(id)) return void await ctx.runner.stop(id);
        await endSession(id);
        await stoppedForRemoval(id);
      },
      tell: (id, title, text) => {
        const self = ctx.senders?.describe(id);
        // One line in the conversation, in Orbital's name: these are not the user's words.
        const from = self ? { ...self, crew: [{ sessionId: id, role: CREW_ORBITAL, kind: 'note' as const, title: 'Standing agent', brief: title, text }] } : undefined;
        void deliverToSession(id, text, undefined, from).then((delivery) => {
          if (delivery.uuid) publishSentTurn(id, delivery.uuid, text, undefined, from);
        }).catch((err: unknown) => console.warn(`orbital: session ${id} was not told of the answer to its proposal:`, err));
      },
    });
    registerStandingRoutes(app, { standing, isAgents: (req) => isControlRequest(req.headers, ctx.controlKey) });
  }

  if (ctx.crew && ctx.crewTemplates) {
    const { crew } = ctx;
    const nameMember = (id: string, title: string) =>
      db.update(sessions).set({ title, titleSource: 'manual' }).where(eq(sessions.id, id)).run();
    crew.useHost({
      launch: async ({ id, leadId, worktree, title, ...launch }) => {
        const refusal = await launchRefusal(launch.provider, { model: launch.model });
        if (refusal) throw new Error(refusal.message);
        const claudeDirId = dirFor(launch.provider, launchDirOf(launch.claudeDirId));
        const opts = { ...launch, claudeDirId, sessionId: id, purpose: 'crew_member' as const, spawnedBy: leadId };
        if (worktree) {
          const check = await worktrees.checkLaunch({ cwd: launch.cwd, base: worktree.base, branch: worktree.branch });
          if (!check.ok) throw new Error(check.message);
          beginWorktreeLaunch(check, { ...opts, mcpjson: null });
        } else await launchSession(opts);
        nameMember(id, title);
      },
      deliver: async (id, text, from) => {
        const delivery = await deliverToSession(id, text, undefined, from);
        if (delivery.uuid) publishSentTurn(id, delivery.uuid, text, undefined, from);
        return delivery.outcome;
      },
      end: (id) => {
        const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as SessionRow | undefined;
        return row ? endKeepingWorktree(row, endSession) : Promise.resolve();
      },
      reopen: (id, cutOff) => {
        if (cutOff) db.update(sessions).set({ interruptedAt: Date.now() }).where(eq(sessions.id, id)).run();
        stampEnded(id, null);
      },
      discard: discardSession,
    });
    registerCrewRoutes(app, {
      crew, templates: ctx.crewTemplates,
      shape: (row) => toApiSession(ctx, row),
      sessionExists: (id) => db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, id)).get() !== undefined,
      cwdOf: (id) => db.select({ cwd: sessions.cwd }).from(sessions).where(eq(sessions.id, id)).get()?.cwd ?? null,
      isAgents: (req) => isControlRequest(req.headers, ctx.controlKey),
      agentFiles: (cwd) => agentFiles(claudeDirPathOf(claudesDefaultId()), cwd),
      restartForTools: async (id) => {
        if (ctx.runner.status(id) === undefined) return;
        if (ctx.runner.busy(id)) throw new CrewRefusal('The session is working and was started before Crew was switched on. Try again when its turn is over.', 'busy');
        await ctx.runner.stopAndWait(id, ctx.rewindStopTimeoutMs);
      },
    });
  }

  // End session (spec 2026-09-23-end-session-design): the header's plain
  // "close this session" — the same `endSession` that `/clear` makes, under
  // a name that says what the button does. `{ unpin: true }` is the trash's
  // drop of a pinned session: ended and unpinned in one write.
  //
  // `removeWorktree` also removes the worktree the session works in, once
  // it has stopped (spec 2026-11-02-work-in-a-worktree-design § Where it is
  // offered), through the same `WorktreeService.remove` as the panel's
  // removal; what the removal would refuse — `worktreePath` no longer the
  // session's worktree among it — is refused before anything ends. The
  // answer is 200 once the session has ended: the removal goes on after it
  // (§ Removed after End answers), so the dialog does not wait for git, and
  // a removal git refuses reaches the error log. Ending a worktree session
  // without it is the user's *Keep*.
  app.post('/api/sessions/:id/end', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { unpin, removeWorktree, worktreePath } = (req.body ?? {}) as {
      unpin?: unknown; removeWorktree?: unknown; worktreePath?: unknown;
    };
    if (removeWorktree !== undefined && removeWorktree !== 'clean' && removeWorktree !== 'force') {
      return reply.code(400).send({ error: 'invalid_remove_worktree' });
    }
    if (worktreePath !== undefined && typeof worktreePath !== 'string') {
      return reply.code(400).send({ error: 'invalid_worktree_path' });
    }
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as SessionRow | undefined;
    if (!row) return reply.code(404).send({ error: 'not found' });
    // A session in setup has no worktree of its own yet, whatever its directory is: End discards it.
    if (discardSession(id)) return { ok: true } satisfies EndSessionResult;
    const end = (sid: string) => endSession(sid, { unpin: unpin === true });
    if (!removeWorktree) {
      await endKeepingWorktree(row, end);
      return { ok: true } satisfies EndSessionResult;
    }
    const res = await worktrees.remove(row, {
      force: removeWorktree === 'force',
      path: worktreePath,
      endSession: 'always',
      end,
      stoppedLater: stoppedForRemoval,
    });
    if (res.ok) return { ok: true } satisfies EndSessionResult;
    if (!res.ended) return reply.code(409).send({ error: res.error });
    return {
      ok: true, worktreeRemoved: false, error: 'not_worktree',
      message: 'The session no longer works in a worktree.',
    } satisfies EndSessionResult;
  });

  /**
   * Try again for a session whose worktree could not be made (spec
   * 2026-11-09-worktree-setup-in-background-design § Ways out): the same
   * launch from step 1, the prompt and queue kept.
   */
  app.post('/api/sessions/:id/setup/retry', async (req, reply) => {
    const { id } = req.params as { id: string };
    const res = await setups.retry(id);
    if (res === 'ok') return { ok: true };
    const known = res === 'not_failed' || db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, id)).get() !== undefined;
    const refusal: SetupActionRefusal = known ? 'not_failed' : 'not_found';
    return reply.code(known ? 409 : 404).send({ error: refusal });
  });

  /**
   * Discard for a session in setup or not started (§ Discard): gone at
   * once; a setup still running is rolled back on the server after.
   */
  app.post('/api/sessions/:id/discard', (req, reply) => {
    const { id } = req.params as { id: string };
    if (discardSession(id)) return { ok: true };
    const row = db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, id)).get();
    const refusal: SetupActionRefusal = row ? 'not_in_setup' : 'not_found';
    return reply.code(row ? 409 : 404).send({ error: refusal });
  });

  /**
   * The trash's Undo: takes back an End (spec
   * 2026-09-24-sessions-end-only-by-hand-design § 3). The session comes back
   * `idle`, with no process — the next message revives it, as for any
   * sleeping session. A terminal session is refused: its end is the CLI
   * exiting, which no stamp here can take back. `cutOff: true` says the End
   * stopped it mid-turn: that turn does not come back, and the session says
   * so until it runs another.
   */
  app.post('/api/sessions/:id/reopen', (req, reply) => {
    const { id } = req.params as { id: string };
    const { cutOff } = (req.body ?? {}) as { cutOff?: unknown };
    const row = db.select({ source: sessions.source }).from(sessions).where(eq(sessions.id, id)).get();
    if (!row) return reply.code(404).send({ error: 'not found' });
    if (row.source !== 'web') return reply.code(409).send({ error: 'terminal_session' });
    if (cutOff === true) db.update(sessions).set({ interruptedAt: Date.now() }).where(eq(sessions.id, id)).run();
    stampEnded(id, null);
    ctx.crew?.leadReopened(id);
    return { ok: true };
  });

  /**
   * Take over (spec 2026-10-21-take-over-terminal-session-design): ends the
   * terminal CLI that holds the session, and Orbital's own process too, and
   * makes the session Orbital's — `source: web`, not ended, no process — so
   * the next message resumes it from the transcript.
   *
   * The row is Orbital's before anything is signalled: the CLI deletes its
   * registry file as it exits, and the watcher's scan may hear it before this
   * route does; its remove then republishes the session instead of taking it
   * off the map. A take over that fails puts the row back.
   *
   * A session no terminal holds any more is taken over all the same — the
   * terminal let go first. A pid that another session's entry also names,
   * or that is no longer a CLI, is a stale file: it is dropped, nothing is
   * signalled. 404 for an unknown session, 504 `still_running` when a process
   * outlived its stop.
   */
  app.post('/api/sessions/:id/take-over', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = db.select({ source: sessions.source, endedAt: sessions.endedAt })
      .from(sessions).where(eq(sessions.id, id)).get();
    if (!row) return reply.code(404).send({ error: 'not found' });
    // Another provider's program is not Orbital's to end: the user closes it.
    if (ctx.registry.get(id)?.pid === null) {
      await ctx.registry.refresh?.(id);
      if (ctx.registry.get(id)) {
        return reply.code(409).send({ error: STILL_OPEN, message: 'The session is still open in another program. Close it there first.' });
      }
    }
    db.update(sessions).set({ source: 'web', endedAt: null }).where(eq(sessions.id, id)).run();
    const restore = () => db.update(sessions).set(row).where(eq(sessions.id, id)).run();
    const live = ctx.registry.get(id);
    if (live && live.pid !== null) {
      const reused = ctx.registry.all().some((other) => other.pid === live.pid && other.sessionId !== id);
      const outcome = reused ? 'not_claude' : await (ctx.endCli ?? endCli)(live.pid);
      if (outcome === 'still_running') {
        restore();
        return reply.code(504).send({ error: 'still_running' });
      }
      // A killed CLI leaves its file behind, and so does a crashed one whose
      // pid the OS has since handed on: either would lock the session again.
      ctx.registry.drop(id);
    }
    try {
      await ctx.runner.stopAndWait(id);
    } catch {
      restore();
      return reply.code(504).send({ error: 'still_running' });
    }
    ctx.registry.rescan();
    publishRow(id);
    return { ok: true };
  });

  app.post('/api/sessions/:id/clear', async (req, reply) => {
    const { id } = req.params as { id: string };
    // `carryHarness`: the new session takes the old one's harness and is sent
    // its current step (spec 2026-10-02-harness-redesign-design § 8).
    const { startNew, carryHarness } = (req.body ?? {}) as { startNew?: boolean; carryHarness?: boolean };
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as
      | SessionRow
      | undefined;
    if (!row) return reply.code(404).send({ error: 'not found' });
    // A session in setup has nothing to clear, and ending it would discard
    // it — its first prompt and queue with it; the panel hides Clear for it.
    if (setupStore.pending(id)) return reply.code(409).send({ error: 'in_setup' });
    // The new session would start in the same folder: one that is gone
    // refuses before anything is ended.
    if (startNew && !ctx.runner.folderExists(row.cwd)) {
      return reply.code(409).send({ error: 'folder_missing', message: FOLDER_MISSING_MESSAGE, path: row.cwd });
    }
    await endSession(id);
    if (!startNew) return { ok: true };
    // Clear keeps what it cleared: the new session runs in the same folder,
    // on the same model and permission mode, wearing the same tags — always,
    // for the desktop and the phone alike (spec 2026-10-05-mobile-next-design
    // § 4 Server, Decision 7). A session that ran on the default model stays
    // on it; one with no mode recorded gets the default mode, as a new
    // session would.
    const permissionMode = launchMode(ctx, row.provider, row.permission_mode);
    const model = row.model ?? undefined;
    // The fresh session stays under the cleared one's directory.
    const claudeDirId = dirFor(row.provider, launchDirOf(row.claude_dir_id));
    const effort = row.effort ?? undefined;
    // A progress list too, while Labs offers one — unless the harness goes
    // on in the new session: a session follows one or the other (spec
    // 2026-11-09-progress-list-design § Turning it on).
    const progressList = row.progress_list && ctx.settings.get(PROGRESS_LIST_ENABLED_KEY) === 'true'
      && !(carryHarness === true && ctx.harness.get(id));
    // Its notes go first, under the id it will start with, as a fork's and a
    // handoff's do (spec 2026-12-12-session-notes-design § Lifecycle).
    const newId = await withNotesOf(id, (sessionId) => ctx.runner.start({
      cwd: row.cwd, prompt: '', sessionId,
      permissionMode, model, effort, claudeDirId, progressList, provider: row.provider,
    }));
    db.insert(sessions)
      .values({
        id: newId, projectDir: '', cwd: row.cwd, source: 'web', claudeDirId,
        permissionMode, model: model ?? null, effort: effort ?? null, progressList, provider: row.provider, lastAt: Date.now(),
      })
      .onConflictDoNothing()
      .run();
    // The manual picks and the rule tags taken off by hand; the rule tags
    // themselves follow from the folder once the rules are applied below.
    copyManualTags(id, newId);
    galaxies.succeed(id, newId);
    const newRow = db.select(sessionColumns).from(sessions).where(eq(sessions.id, newId)).get() as SessionRow;
    ctx.hub.publish('sessions', { event: 'upsert', session: toApiSession(ctx, newRow) });
    if (carryHarness !== true) return { ok: true, sessionId: newId };
    const harnessCarried = !!carry && ctx.settings.get('harness_enabled') === 'true' && !!ctx.harness.get(id)
      && (await carry(id, newId)).ok;
    return { ok: true, sessionId: newId, harnessCarried };
  });

  if (ctx.fork) {
    const fork = ctx.fork;
    const gitCommands = new GitCommands();
    /**
     * The row of a session a fork or a handoff started, as Orbital's own. Its
     * transcript can reach the indexer before `launchSession` writes the row
     * (a member's fork is on disk before it starts), and the indexer's row
     * reads as a terminal's with no mode or model.
     */
    const claimRow = (id: string, opts: { cwd: string; permissionMode: PermissionMode; model?: string }) => {
      db.update(sessions)
        .set({ source: 'web', cwd: opts.cwd, permissionMode: opts.permissionMode, model: opts.model ?? null })
        .where(eq(sessions.id, id))
        .run();
    };
    /** Who hears that the copy could not be cut: the new session ended before it began. */
    const forkFromMessage = (from: string) => ({
      started: () => {},
      refused: (message: string) => {
        ctx.errors.record({
          source: 'server', kind: 'session_failed', sessionId: from,
          message: 'The fork from a message could not be started.', detail: message,
        });
      },
    });
    registerForkRoutes(app, {
      settings: ctx.settings,
      selfId: () => ctx.remote.selfId(),
      source: (id) => {
        const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as SessionRow | undefined;
        if (!row) return null;
        return {
          cwd: row.cwd, title: row.title ?? '', model: row.model ?? null,
          permissionMode: launchMode(ctx, row.provider, row.permission_mode),
          claudeDirId: launchDirOf(row.claude_dir_id), source: row.source, provider: row.provider, effort: row.effort,
        };
      },
      inSetup: (id) => !!setupStore.pending(id),
      forkPlace: async (id, uuid) => {
        try {
          return (await pickMessage(id, uuid))?.forkUuid ?? null;
        } catch (err) {
          throw Object.assign(new Error(historyUnavailable(err).message), { statusCode: 503 });
        }
      },
      launch: async ({ from, before, ...opts }) => {
        // A fork or a handoff on this device takes the notes along, there
        // before its first turn runs (spec 2026-12-12-session-notes-design § Lifecycle).
        const sessionId = await withNotesOf(from, (pinned) => launchSession({
          ...opts, sessionId: pinned, provider: providerOf(from),
          ...(before !== undefined ? { resumeSessionAt: before, rewind: forkFromMessage(from) } : {}),
        }));
        claimRow(sessionId, opts);
        copyManualTags(from, sessionId);
        senders.copy(from, sessionId);
        publishSession(sessionId);
        return sessionId;
      },
      isImportedMode: (mode): mode is string => ctx.runner.providers.hasMode(DEFAULT_PROVIDER, mode),
      launchImported: async ({ sessionId, ...opts }) => {
        // What a member stages is a Claude Code transcript.
        const started = await launchSession({
          ...opts, resume: sessionId, claudeDirId: claudesDefaultId(), provider: DEFAULT_PROVIDER,
        });
        claimRow(started, opts);
        publishSession(started);
        return started;
      },
      end: (id) => endSession(id),
      endFailed: (id, err) => {
        ctx.errors.record({
          source: 'server', kind: 'handoff_failed', sessionId: id,
          message: 'The handoff started its new session, but this one could not be ended. End it yourself.',
          detail: err instanceof Error ? err.message : String(err),
        });
      },
      transcriptPathOf: (id) => {
        const row = db.select({ projectDir: sessions.projectDir, claudeDirId: sessions.claudeDirId })
          .from(sessions).where(eq(sessions.id, id)).get();
        if (!row) return null;
        if (row.projectDir) return ctx.transcriptPath(id, row.projectDir, row.claudeDirId);
        // A session Orbital just started is not indexed yet: its file is in some project folder of its directory.
        return findTranscript(join(claudeDirPathOf(launchDirOf(row.claudeDirId)), 'projects'), id);
      },
      writeHandoff: (id, source, instructions) =>
        fork.writeHandoff(id, { cwd: source.cwd, model: source.model, instructions }),
      uncommittedFiles: (cwd) => gitCommands.uncommittedFiles(cwd),
      ...(ctx.spawnOnMember ? { spawnOnMember: ctx.spawnOnMember } : {}),
      ...(fork.memberRefuses ? { memberRefuses: fork.memberRefuses } : {}),
      ...(fork.forkOnMember ? { forkOnMember: fork.forkOnMember } : {}),
      elsewhereRefusal: (id) => {
        const refusal = sessionRefusal(db, ctx.runner.providers, id, { operation: 'Forking the session to another device', capability: 'forkElsewhere' });
        if (!refusal) return null;
        const { error, message } = refusalBody(refusal);
        return { status: refusal.statusCode, body: { error, message: `${message} Fork it on its own device, or hand it off.` } };
      },
      staging: fork.staging,
      importProjectsDir: () => join(claudeDirPathOf(claudesDefaultId()), 'projects'),
    });
  }

  app.patch('/api/sessions/:id', (req, reply) => {
    const { id } = req.params as { id: string };
    const { title } = req.body as { title: string };
    // A title someone typed is a decision, not a guess: `manual` is what stops
    // the titler from ever renaming this session again.
    const result = db
      .update(sessions)
      .set({ title, titleSource: 'manual' })
      .where(eq(sessions.id, id))
      .run();
    if (result.changes === 0) return reply.code(404).send({ error: 'not found' });
    // Every other window and the phone see the new name now, not at a reload.
    publishSession(id);
    return { ok: true };
  });

  /**
   * Name this session from its contents, now — the ⟳ beside the title.
   *
   * A `manual` title is no guard: it is exactly what someone reaching for this
   * button is trying to be rid of.
   *
   * Works for a terminal session too: the content comes off disk.
   */
  app.post('/api/sessions/:id/retitle', { preHandler: readFirst }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const messages = readTranscriptMessages(id);
    if (!messages) return reply.code(404).send({ error: 'not found' });
    // Nothing to read is not a failure, and it is not something to ask a model
    // about either: a session mid-launch has no transcript yet.
    if (messages.length === 0) {
      return reply.code(409).send({ error: 'this session has not written anything yet' });
    }
    try {
      return await ctx.titler.retitleNow(id, messages);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      ctx.errors.record({
        source: 'server',
        kind: 'api_request',
        sessionId: id,
        message,
        detail: err instanceof Error ? (err.stack ?? null) : null,
        context: { while: 'regenerating a session title' },
      });
      return reply.code(502).send({ error: message });
    }
  });

  app.put('/api/sessions/:id/tags', (req) => {
    const { id } = req.params as { id: string };
    const { tagIds } = req.body as { tagIds: number[] };
    const current = new Set(
      db
        .select({ tag_id: sessionTags.tagId })
        .from(sessionTags)
        .where(and(eq(sessionTags.sessionId, id), eq(sessionTags.origin, 'rule')))
        .all()
        .map((r) => r.tag_id),
    );
    db.transaction((tx) => {
      tx.delete(sessionTags)
        .where(
          and(
            eq(sessionTags.sessionId, id),
            inArray(sessionTags.origin, ['manual', 'manual_removed']),
          ),
        )
        .run();
      for (const tagId of tagIds) {
        if (!current.has(tagId)) {
          tx.insert(sessionTags)
            .values({ sessionId: id, tagId, origin: 'manual' })
            .onConflictDoNothing()
            .run();
        }
      }
      for (const ruleTag of current) {
        if (!tagIds.includes(ruleTag)) {
          tx.insert(sessionTags)
            .values({ sessionId: id, tagId: ruleTag, origin: 'manual_removed' })
            .onConflictDoNothing()
            .run();
        }
      }
    });
    // A removed rule-derived tag leaves its 'rule' origin row in place unless
    // we regenerate — without this, effectiveTagIds (which unions rule+manual)
    // would keep showing the tag until an unrelated rule mutation happened to
    // run regenerateRuleTags. See spec finding C1.
    regenerateRuleTags(db);
    // Every other window and the phone see the new tags now, not at a reload.
    publishSession(id);
    return { ok: true };
  });

  /** Every open window and phone reads the tag list again (`TAGS_TOPIC`). */
  const publishTagsChanged = () => ctx.hub.publish(TAGS_TOPIC, { event: 'changed' } satisfies TagsChangedFrame);
  // The stamps are the group's bookkeeping (`/api/settings/shared`), not part of a tag as the app reads it.
  const { stamp_at: _stampAt, stamp_origin: _stampOrigin, ...tagListColumns } = tagColumns;
  app.get('/api/tags', () => ({
    // In the order the user set; every tag list shows it as it comes, none
    // sorts on its own. The id only breaks a tie a seed can leave.
    tags: db.select(tagListColumns).from(tags).orderBy(tags.position, tags.id).all(),
  }));
  // A create, rename, recolour or delete is stamped and goes to every member
  // that shares the tag list (spec 2026-10-24-group-shared-settings-design §
  // Tags); a move of the clump's anchor is this device's layout and does not.
  // A session's own change goes to the group like any other: a tag carries no
  // safety default, and a delete kept local would come back at the next catch-up.
  app.post('/api/tags', (req, reply) => {
    const { name, hue } = req.body as { name: string; hue: number };
    // A new tag goes last.
    const maxRow = db
      .select({ m: sql<number>`COALESCE(MAX(${tags.position}), -1)` })
      .from(tags)
      .get() as { m: number };
    const r = db.insert(tags).values({ name, hue, position: maxRow.m + 1 }).run();
    const id = Number(r.lastInsertRowid);
    ctx.sharedSettings?.tagChangedLocally(id);
    publishTagsChanged();
    return reply.code(201).send({ id });
  });
  // The whole order at once, as the drag leaves it. Naming every tag exactly
  // once is the precondition: a list from a stale view (a tag added or
  // deleted meanwhile) is refused whole rather than half-applied. Not on the
  // phone's allowlist: the phone shows the order, it does not set it.
  app.put('/api/tags/order', (req, reply) => {
    const ids = (req.body as { ids?: unknown } | null)?.ids;
    if (!Array.isArray(ids) || !ids.every((id) => Number.isInteger(id))) {
      return reply.code(400).send({ error: 'ids must be an array of tag ids' });
    }
    const done = db.transaction((tx) => {
      const existing = new Set(tx.select({ id: tags.id }).from(tags).all().map((t) => t.id));
      const named = new Set(ids as number[]);
      if (named.size !== ids.length || named.size !== existing.size
        || ![...named].every((id) => existing.has(id))) return false;
      (ids as number[]).forEach((id, position) => {
        tx.update(tags).set({ position }).where(eq(tags.id, id)).run();
      });
      return true;
    });
    if (!done) return reply.code(400).send({ error: 'ids must name every tag exactly once' });
    publishTagsChanged();
    return { ok: true };
  });
  app.patch('/api/tags/:id', (req, reply) => {
    const { id } = req.params as { id: string };
    const body = req.body as {
      name?: string; hue?: number;
      // The clump's stored home spot (tag clusters). Explicit null clears it
      // back to the automatic layout, so `undefined` and `null` differ here.
      anchor_x?: number | null; anchor_y?: number | null;
    };
    const set: Partial<{ name: string; hue: number; anchorX: number | null; anchorY: number | null }> = {};
    if (body.name != null) set.name = body.name;
    if (body.hue != null) set.hue = body.hue;
    for (const [key, column] of [['anchor_x', 'anchorX'], ['anchor_y', 'anchorY']] as const) {
      if (!(key in body)) continue;
      const value = body[key];
      if (value !== null && !Number.isFinite(value)) {
        return reply.code(400).send({ error: `${key} must be a finite number or null` });
      }
      set[column] = value;
    }
    if (Object.keys(set).length > 0) {
      const before = db.select({ name: tags.name, hue: tags.hue }).from(tags).where(eq(tags.id, Number(id))).get();
      db.update(tags).set(set).where(eq(tags.id, Number(id))).run();
      publishTagsChanged();
      if (before && ((set.name !== undefined && set.name !== before.name) || (set.hue !== undefined && set.hue !== before.hue))) {
        ctx.sharedSettings?.tagChangedLocally(Number(id));
      }
    }
    return { ok: true };
  });
  app.delete('/api/tags/:id', (req) => {
    const { id } = (req.params as any) as { id: string };
    const row = db.select({ uuid: tags.uuid, name: tags.name }).from(tags).where(eq(tags.id, Number(id))).get();
    if (deleteTag(db, Number(id)) && row?.uuid) ctx.sharedSettings?.tagDeletedLocally(row.uuid, row.name);
    regenerateRuleTags(db);
    publishTagsChanged();
    return { ok: true };
  });

  app.get('/api/tag-rules', () => ({
    rules: db.select(tagRuleColumns).from(tagRules).orderBy(tagRules.position).all(),
  }));
  app.post('/api/tag-rules', (req, reply) => {
    const { tagId, condition, pattern } = req.body as {
      tagId: number; condition: TagRule['condition']; pattern: string;
    };
    const maxRow = db
      .select({ m: sql<number>`COALESCE(MAX(${tagRules.position}), -1)` })
      .from(tagRules)
      .get() as { m: number };
    const r = db
      .insert(tagRules)
      .values({ tagId, position: maxRow.m + 1, enabled: 1, condition, pattern })
      .run();
    regenerateRuleTags(db);
    return reply.code(201).send({ id: Number(r.lastInsertRowid) });
  });
  app.patch('/api/tag-rules/:id', (req) => {
    const { id } = req.params as { id: string };
    const body = req.body as Partial<Pick<TagRule, 'position' | 'enabled' | 'condition' | 'pattern' | 'tag_id'>>;
    const set: Partial<{
      position: number; enabled: 0 | 1; condition: TagRule['condition']; pattern: string; tagId: number;
    }> = {};
    if (body.position != null) set.position = body.position;
    if (body.enabled != null) set.enabled = body.enabled;
    if (body.condition != null) set.condition = body.condition;
    if (body.pattern != null) set.pattern = body.pattern;
    if (body.tag_id != null) set.tagId = body.tag_id;
    if (Object.keys(set).length > 0) {
      db.update(tagRules).set(set).where(eq(tagRules.id, Number(id))).run();
    }
    regenerateRuleTags(db);
    return { ok: true };
  });
  app.delete('/api/tag-rules/:id', (req) => {
    const { id } = (req.params as any) as { id: string };
    db.delete(tagRules).where(eq(tagRules.id, Number(id))).run();
    regenerateRuleTags(db);
    return { ok: true };
  });
  app.post('/api/tag-rules/preview', (req) => {
    const body = req.body as { cwd: string; title: string; permissionMode: string | null };
    const rules = db.select(tagRuleColumns).from(tagRules).orderBy(tagRules.position).all();
    const rule = matchRule(rules, body);
    return rule ? { tagId: rule.tag_id, ruleId: rule.id } : { tagId: null, ruleId: null };
  });

  const recentProjects = (limit: number) => {
    // Reduced in JS rather than grouped in SQL: the answer needs a *column
    // from* the newest row per cwd, not an aggregate of it, and first-seen
    // over a lastAt-ordered scan is the same thing without a correlated
    // subquery.
    const rows = db
      .select({
        cwd: sessions.cwd,
        model: sessions.model,
        resolvedModel: sessions.resolvedModel,
        provider: sessions.provider,
        effort: sessions.effort,
        lastAt: sessions.lastAt,
        permissionMode: sessions.permissionMode,
        progressListChoice: sessions.progressListChoice,
      })
      .from(sessions)
      .where(and(ne(sessions.cwd, ''), ofShownProvider(), notARound()))
      .orderBy(desc(sessions.lastAt))
      .limit(PROJECTS_SCAN_ROWS)
      .all();
    const projects: Array<{
      cwd: string;
      /** The model of the newest session here that ran on Claude. */
      lastModel: string | null;
      /** What the newest session here ran on. */
      last: { provider: string; model: string | null; effort: string | null };
      /** What the newest session here of each provider ran with, by the provider's id. */
      lastUsed: Record<string, LastUsed>;
      lastAt: number | null; lastProgressList: boolean;
    }> = [];
    const lastModels = new Map<string, string | null>();
    const lastUsed = new Map<string, Record<string, LastUsed>>();
    // The New session dialog's progress list switch, remembered per
    // directory as the model is (spec 2026-11-09-progress-list-design §
    // Scope): what the switch said for the newest session the dialog started
    // there. A session started any other way — `spawn_session`, Clear, the
    // control API, a terminal — made no choice, and resets nothing.
    const progressLists = new Map<string, boolean>();
    for (const row of rows) {
      const cwd = repoOfWorktreeDir(row.cwd);
      if (row.progressListChoice !== null && !progressLists.has(cwd)) progressLists.set(cwd, row.progressListChoice);
      const model = row.model ?? row.resolvedModel ?? null;
      if (isClaudes(row) && !lastModels.has(cwd)) lastModels.set(cwd, model);
      const used = lastUsed.get(cwd) ?? {};
      lastUsed.set(cwd, used);
      if (!Object.hasOwn(used, row.provider)) used[row.provider] = { model, effort: row.effort, permissionMode: row.permissionMode };
    }
    const seen = new Set<string>();
    for (const row of rows) {
      // A worktree stands for its repository: RECENT must not fill up with
      // them (spec 2026-11-02-work-in-a-worktree-design § The home of a worktree session).
      const cwd = repoOfWorktreeDir(row.cwd);
      if (seen.has(cwd)) continue;
      seen.add(cwd);
      projects.push({
        cwd,
        lastModel: lastModels.get(cwd) ?? null,
        last: { provider: row.provider, model: row.model ?? row.resolvedModel ?? null, effort: row.effort },
        lastUsed: lastUsed.get(cwd) ?? {},
        lastAt: row.lastAt ?? null,
        lastProgressList: progressLists.get(cwd) ?? false,
      });
      if (projects.length === limit) break;
    }
    return projects;
  };
  app.get('/api/projects', () => ({ projects: recentProjects(PROJECTS_LIMIT) }));

  // What the New Session dialog pre-sets, as three values and nothing more.
  // It exists for the phone: `/api/settings` is denied to it (the remote
  // allowlist), and these three are all 9d needs from the settings table.
  // Readings mirror the web's `NewSessionDialog`; `DEFAULT_SETTINGS` seeds
  // every key, so the fallbacks only answer a table someone emptied.
  //
  // The Claude directories ride here too — the session mark and the New
  // session choice on both the Mac and the phone (spec
  // 2026-10-04-multiple-claude-directories-design § 7): the name, and for
  // the mark's tooltip and the pickers' sub line the path, the account and
  // whether it is on disk (a missing one is shown but cannot be chosen).
  // `lastClaudeDir` is null when nothing launched yet or the directory it
  // named is gone, so the prefill falls through to `defaultClaudeDir`.
  app.get('/api/sessions/defaults', () => {
    const last = Number(ctx.settings.get(LAST_CLAUDE_DIR_KEY) || NaN);
    const claudeDirs = ctx.claudeDirs.info();
    const byProvider = (idOf: (provider: string) => number | undefined) => Object.fromEntries(
      [...new Set(claudeDirs.map((d) => d.provider))].flatMap((provider) => { const id = idOf(provider); return id === undefined ? [] : [[provider, id]]; }),
    );
    return {
      permissionMode: launchMode(ctx, DEFAULT_PROVIDER, null),
      model: ctx.settings.get('default_model') || null,
      rememberModelPerProject: ctx.settings.get('remember_model_per_project') !== 'false',
      // Whether New session offers the progress list switch: the phone cannot read the setting.
      progressListEnabled: ctx.settings.get(PROGRESS_LIST_ENABLED_KEY) === 'true',
      claudeDirs: claudeDirs.map(({ id, name, path, account, exists, provider }) => ({ id, name, path, account, exists, provider })),
      defaultClaudeDir: ctx.claudeDirs.defaultId(),
      lastClaudeDir: ctx.claudeDirs.isProfileOf(DEFAULT_PROVIDER, last) ? last : null,
      defaultProfiles: byProvider((provider) => claudeDirs.find((d) => d.provider === provider && d.isDefault)?.id),
      lastProfiles: byProvider((provider) => {
        const id = Number(ctx.settings.get(isClaudes({ provider }) ? LAST_CLAUDE_DIR_KEY : lastProfileKey(provider)) || NaN);
        return claudeDirs.find((d) => d.id === id && d.provider === provider)?.id;
      }),
    };
  });

  /** The model catalog of `?claudeDir=<id>`, the default directory's without one; null for an unknown id. */
  function modelsOf(raw: unknown): RouteClaudeDirContext['models'] | null {
    const id = ctx.claudeDirs.resolveId(raw);
    return id === null ? null : (ctx.claudeDirs.context(id)?.models ?? null);
  }

  /**
   * The models this directory's sessions ran on, newest first, one entry per
   * model: the requested SDK `value` when Orbital started the session, the
   * resolved id when the terminal did. Feeds New session's recent cards
   * (spec 2026-11-27-recent-model-cards-design § Which models are recent).
   */
  function recentModelsOf(claudeDirId: number): string[] {
    const rows = db
      .select({ model: sessions.model, resolvedModel: sessions.resolvedModel })
      .from(sessions)
      .where(eq(sessions.claudeDirId, claudeDirId))
      .orderBy(desc(sessions.lastAt))
      .limit(RECENT_MODELS_SCAN_ROWS)
      .all();
    const recent: string[] = [];
    for (const row of rows) {
      const id = row.model ?? row.resolvedModel;
      if (!id || recent.includes(id)) continue;
      recent.push(id);
      if (recent.length === RECENT_MODELS_LIMIT) break;
    }
    return recent;
  }

  // Each provider: whether a session can be started on it now, or why not, and
  // with what, in its own words. `?refresh=1` asks it again: the user has just
  // installed it, or logged in. How many sessions of a hidden one run on is
  // for this device's Settings alone (adr switching-a-provider-off-hides-its-sessions).
  app.get('/api/providers', async (req) => {
    const providers = await ctx.runner.availability.list({ refresh: (req.query as Record<string, string>).refresh === '1' });
    if (req.headers[DEVICE_HEADER] !== undefined || isControlRequest(req.headers, ctx.controlKey)) return { providers };
    const runningOf = (provider: string) => ctx.runner.busyCount((id) => providerOf(id) === provider);
    return { providers: providers.map((p) => (p.status === 'off' ? { ...p, running: runningOf(p.id) } : p)) };
  });

  app.get('/api/models', async (req, reply) => {
    const dirId = ctx.claudeDirs.resolveId((req.query as Record<string, string>).claudeDir);
    const models = dirId === null ? null : ctx.claudeDirs.context(dirId)?.models;
    if (dirId === null || !models) return reply.code(400).send({ error: 'unknown_claude_dir' });
    return {
      models: await models.list(),
      contextWindows: models.learnedContextWindows(),
      recentModels: recentModelsOf(dirId),
    };
  });

  // The "Other…" model card: checks an id `GET /api/models` does not list by
  // running a minimal turn on it (see `ModelCatalog.validate`). Always 200
  // once the body is well-formed — an unusable model is an answer, not a
  // failed request.
  app.post('/api/models/validate', async (req, reply) => {
    const { model, claudeDir } = (req.body ?? {}) as { model?: unknown; claudeDir?: unknown };
    const id = typeof model === 'string' ? model.trim() : '';
    if (!id || /\s/.test(id) || id.length > MODEL_ID_MAX_LENGTH) {
      return reply.code(400).send({ error: 'model is required' });
    }
    // Checked under the account the session would run under.
    const models = modelsOf(claudeDir);
    if (!models) return reply.code(400).send({ error: 'unknown_claude_dir' });
    return models.validate(id);
  });

  // The error log. One table, fed from both sides — see
  // `docs/superpowers/specs/2026-09-17-error-surface-design.md`.
  app.get('/api/errors', (req) => {
    const q = req.query as Record<string, string>;
    return ctx.errors.list({
      limit: q.limit != null ? Number(q.limit) : undefined,
      before: q.before != null ? Number(q.before) : undefined,
    });
  });

  app.post('/api/errors', (req, reply) => {
    const body = (req.body ?? {}) as {
      kind?: unknown; message?: unknown; detail?: unknown;
      context?: unknown; sessionId?: unknown;
    };
    if (typeof body.message !== 'string' || !body.message.trim()) {
      return reply.code(400).send({ error: 'message is required' });
    }
    if (typeof body.kind !== 'string' || !ERROR_KINDS.has(body.kind)) {
      return reply.code(400).send({ error: 'kind is invalid' });
    }
    const error = ctx.errors.record({
      // Not read from the body, ever. This endpoint is how the *browser*
      // reports, and a `web` row that claims to be a `server` one would make
      // the log lie about where a failure was caught.
      source: 'web',
      kind: body.kind as ErrorKind,
      message: body.message,
      detail: typeof body.detail === 'string' ? body.detail : null,
      context:
        body.context && typeof body.context === 'object'
          ? (body.context as Record<string, unknown>)
          : null,
      sessionId: typeof body.sessionId === 'string' ? body.sessionId : null,
    });
    return { error, unseen: ctx.errors.unseen() };
  });

  /**
   * An issue on Orbital's own repository, through the user's `gh` login (spec
   * 2026-10-20-report-to-github-design). The title and body are what the
   * user reviewed; the repository is fixed in `createIssue`.
   */
  /** A title and body GitHub accepts, as both issue routes take them; the refusal otherwise. */
  const issueDraftRefusal = (body: { title?: unknown; body?: unknown }): string | null => {
    if (typeof body.title !== 'string' || !body.title.trim() || body.title.length > MAX_TITLE_CHARS) return 'title is invalid';
    if (typeof body.body !== 'string' || body.body.length > MAX_BODY_CHARS) return 'body is invalid';
    return null;
  };

  app.post('/api/issues', async (req, reply) => {
    const body = (req.body ?? {}) as { title?: string; body?: string; errorId?: unknown };
    const refusal = issueDraftRefusal(body);
    if (refusal) return reply.code(400).send({ error: refusal });
    if (body.errorId !== undefined && !Number.isInteger(body.errorId)) {
      return reply.code(400).send({ error: 'errorId is invalid' });
    }
    const result = await (ctx.createIssue ?? createIssue)({ title: body.title!.trim(), body: body.body! });
    if (result.kind === 'created') {
      // The issue exists either way; a row pruned meanwhile just has nowhere to keep its link.
      if (Number.isInteger(body.errorId)) ctx.errors.markReported(body.errorId as number, result.url);
      return { url: result.url };
    }
    if (result.kind === 'unavailable') return reply.code(409).send({ error: result.reason });
    // It may exist all the same: the web says so instead of "nothing was published".
    if (result.kind === 'timeout') return reply.code(504).send({ error: 'timeout' });
    return reply.code(502).send({ error: result.message });
  });

  /**
   * Issues already filed that look like the one under review; `issues: null`
   * when GitHub could not be searched, which is not the same as none found.
   */
  app.get('/api/issues/similar', async (req, reply) => {
    const { title } = req.query as { title?: string };
    if (typeof title !== 'string' || !title.trim() || title.length > MAX_TITLE_CHARS) {
      return reply.code(400).send({ error: 'title is invalid' });
    }
    return { issues: await (ctx.findSimilarIssues ?? findSimilarIssues)(title) };
  });

  /**
   * Checking with Claude whether the draft is already filed — asked only when
   * the user asks, since it costs a model call. 502 names which half failed.
   */
  app.post('/api/issues/duplicates', async (req, reply) => {
    const body = (req.body ?? {}) as { title?: string; body?: string; model?: unknown };
    const refusal = issueDraftRefusal(body);
    if (refusal) return reply.code(400).send({ error: refusal });
    // A model id or alias, as the composer's picker sends it; never a flag.
    if (typeof body.model !== 'string' || !/^[A-Za-z0-9][\w.:[\]-]{0,99}$/.test(body.model)) {
      return reply.code(400).send({ error: 'model is invalid' });
    }
    if (!ctx.checkDuplicates) return reply.code(503).send({ error: 'unavailable' });
    const result = await ctx.checkDuplicates({ title: body.title!.trim(), body: body.body! }, body.model);
    if (result.kind === 'checked') return { matches: result.matches };
    return reply.code(502).send({ error: result.reason });
  });

  /** What a report says about this Mac, which only the server can read. */
  app.get('/api/issues/environment', async () => {
    const [osVersion, login] = await Promise.all([hostOsVersion(), (ctx.ghLogin ?? ghLogin)()]);
    return { osVersion, ghLogin: login };
  });

  app.post('/api/errors/seen', (req, reply) => {
    const body = (req.body ?? {}) as { ids?: unknown; all?: unknown };
    if (body.all === true) return { ok: true, ...ctx.errors.markSeen('all') };
    if (!Array.isArray(body.ids) || body.ids.some((id) => typeof id !== 'number')) {
      return reply.code(400).send({ error: 'ids must be an array of numbers' });
    }
    return { ok: true, ...ctx.errors.markSeen(body.ids as number[]) };
  });

  // ---- Claude directories (spec: 2026-10-04-multiple-claude-directories-design § 6)
  //
  // Adding, renaming and removing them sits on the allowlist under `manage`;
  // another device's Settings does not offer adding or removing (spec
  // 2026-10-21-log-in-from-orbital-design § 4). The default goes through
  // `PATCH /api/settings` `default_claude_dir`.

  /** A refused change as its status: an unknown id is a 404, everything else the request's fault. */
  const claudeDirFailure = (reply: FastifyReply, error: string) =>
    reply.code(error === 'not_found' ? 404 : error === 'last_directory' ? 409 : 400).send({ error });

  app.get('/api/claude-dirs', () => ({ claudeDirs: ctx.claudeDirs.info() }));

  /**
   * Whether the request may do this to a profile of `provider`, or the
   * refusal. The accounts of a provider other than Claude are the user's own
   * to arrange: not a session's tools', and where one is kept is said on the
   * device itself.
   */
  const profileChangeRefused = (req: FastifyRequest, reply: FastifyReply, provider: string, path: unknown): boolean => {
    if (isClaudes({ provider })) return false;
    if (isControlRequest(req.headers, ctx.controlKey)) {
      void reply.code(403).send({ error: 'not_for_a_session', message: 'Only the user can change the profiles of this provider.' });
      return true;
    }
    if (path === undefined || req.headers[DEVICE_HEADER] === undefined) return false;
    void reply.code(403).send({ error: 'not_allowed' });
    return true;
  };

  /** `provider`, Claude where it is absent, is one that has profiles and is switched on. */
  app.post('/api/claude-dirs', (req, reply) => {
    const body = (req.body ?? {}) as { name?: unknown; path?: unknown; provider?: unknown };
    const provider = body.provider ?? DEFAULT_PROVIDER;
    if (typeof provider !== 'string' || ctx.claudeDirs.profileOf(provider) === undefined) return reply.code(400).send({ error: 'invalid_provider' });
    if (profileChangeRefused(req, reply, provider, body.path ?? null)) return reply;
    const result = ctx.claudeDirs.add({ name: body.name, path: body.path, provider });
    if (!result.ok) return claudeDirFailure(reply, result.error);
    return reply.code(201).send({ claudeDir: claudeDirInfo(result.dir.id) });
  });

  app.patch('/api/claude-dirs/:id', (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const body = (req.body ?? {}) as { name?: unknown; path?: unknown; isDefault?: unknown };
    if (body.isDefault !== undefined && body.isDefault !== true) return reply.code(400).send({ error: 'invalid_default' });
    if (profileChangeRefused(req, reply, providerOfDir(id), body.path)) return reply;
    const result = ctx.claudeDirs.update(id, { name: body.name, path: body.path });
    if (!result.ok) return claudeDirFailure(reply, result.error);
    if (body.isDefault === true) ctx.claudeDirs.setDefault(id);
    return { claudeDir: claudeDirInfo(id) };
  });

  app.delete('/api/claude-dirs/:id', (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (profileChangeRefused(req, reply, providerOfDir(id), undefined)) return reply;
    const result = ctx.claudeDirs.remove(id);
    if (!result.ok) return claudeDirFailure(reply, result.error);
    return reply.code(204).send();
  });

  /** One row of the list, as `GET /api/claude-dirs` shapes it. */
  const claudeDirInfo = (id: number) => ctx.claudeDirs.info().find((d) => d.id === id);

  // A profile's login and its Claude Design sign-in (spec
  // 2026-10-21-log-in-from-orbital-design § 2), on the allowlist under
  // `manage` like the routes above.
  if (ctx.logins) {
    // A login that came back continues the sessions waiting on it the way
    // the composer's text goes in: sent if the Runner holds it, revived if not.
    ctx.logins.deliver = (id, text) => deliverToSession(id, text);
    registerLoginRoutes(app, ctx.logins, ctx.remote, ctx.controlKey);
  }

  const NOTIFICATION_ROW_KEYS: ReadonlySet<string> = new Set(Object.values(NOTIFICATION_SETTING_KEYS));

  app.get('/api/settings', (req) => {
    const rows = db.select().from(settingsTable).all();
    // A member may not change the `remote_` keys (PATCH below), and the relay
    // secret has no business travelling to another device.
    const member = req.headers[DEVICE_HEADER] !== undefined;
    return Object.fromEntries(rows.filter((r) => !member || !r.key.startsWith('remote_')).map((r) => [r.key, r.value]));
  });
  // When and on which device a shared value last changed (spec
  // 2026-10-24-group-shared-settings-design): Settings › Updates says who
  // turned experimental updates on, and when (canvas `Feature - Experimental
  // updates` 1h). Shared keys only, read as the group reads them
  // (`SharedSettingsStore.list`); `at` null for a change not stamped (a
  // default never changed, a value from before joining); `origin` the
  // device id, null while this device has none yet.
  app.get('/api/settings/:key/stamp', (req, reply) => {
    const { key } = req.params as { key: string };
    if (!isSharedSetting(key)) return reply.code(404).send({ error: 'not_shared' });
    const held = ctx.sharedSettings?.list()[key];
    if (!held) return { value: ctx.settings.get(key), at: null, origin: null };
    return { value: held.value, at: held.at > 0 ? held.at : null, origin: held.origin };
  });
  app.patch('/api/settings', (req, reply) => {
    if (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body)) {
      return reply.code(400).send({ error: 'invalid_body' });
    }
    // A provider's default must name a configured profile of its own; nothing is saved when it does not.
    const patch = req.body as Record<string, string>;
    // The views' CDN hosts are stored only as `readCdnHosts` reads them back:
    // a list it would quietly shorten or rewrite is refused instead.
    if (VIEWS_CDN_HOSTS_KEY in patch && !cdnHostsRoundTrip(patch[VIEWS_CDN_HOSTS_KEY])) {
      return reply.code(400).send({ error: 'invalid_cdn_hosts' });
    }
    const isNoDefault = ([key, id]: [string, unknown]) => {
      const provider = providerOfDefaultKey(key);
      return provider !== null && !ctx.claudeDirs.isProfileOf(provider, id);
    };
    if (Object.entries(patch).some(isNoDefault)) return reply.code(400).send({ error: 'unknown_claude_dir' });
    // One relay per group: while this device is in one the URL and secret
    // stay, and moving a whole group is not built yet (idea move-a-group-to-another-relay).
    const relayChange = ['remote_relay_url', 'remote_relay_secret']
      .some((k) => k in patch && ctx.settings.get(k) !== String(patch[k]));
    // The relay and the remote switch are the group's, not one member's to
    // change on another (spec 2026-10-16-device-group-design § 6).
    if (req.headers[DEVICE_HEADER] !== undefined && Object.keys(patch).some((k) => k.startsWith('remote_'))) {
      return reply.code(403).send({ error: 'not_allowed' });
    }
    if (relayChange && ctx.remote.inGroup()) return reply.code(409).send({ error: 'in_group' });
    let remoteRestart = false;
    let remoteName = false;
    const changed: string[] = [];
    for (const [k, v] of Object.entries(req.body as Record<string, string>)) {
      if (ctx.settings.get(k) !== String(v)) changed.push(k);
      // A restart of the remote drops every connected phone; saving a value
      // that did not change must not do that.
      if (k.startsWith('remote_') && ctx.settings.get(k) !== String(v)) {
        if (k === 'remote_mac_name') remoteName = true;
        else remoteRestart = true;
      }
      // A notification row changed, from Settings or from the tip's Turn on:
      // the tip is never offered after that (spec
      // 2026-10-08-notifications-off-by-default-design § 3). Here rather than
      // in the client so a browser tab or a second window cannot miss it.
      if (NOTIFICATION_ROW_KEYS.has(k) && ctx.settings.get(k) !== String(v)) {
        ctx.settings.set(NOTIFICATIONS_TIP_KEY, NOTIFICATIONS_TIP_ENDED);
      }
      ctx.settings.set(k, String(v));
      // Applied now, not at the next boot: the dialog confirms "this will drop
      // N sessions" before saving, and deferring the sweep would make that
      // confirmation a promise about some later restart.
      if (k === RETENTION_KEY) ctx.retention.sweep();
    }
    settingsChangedEffects(Object.keys(patch), ctx);
    // A shared value that changed is stamped now and goes to every member
    // that shares it; one saved unchanged is not news (spec
    // 2026-10-24-group-shared-settings-design § How a shared value travels).
    // A session's own write (its update_settings tool) applies on this device only.
    if (!isControlRequest(req.headers, ctx.controlKey)) ctx.sharedSettings?.changedLocally(changed);
    // The switch, the relay URL and the relay secret apply now, not at the next boot. The Mac's
    // name restarts nothing: the service reads it fresh for every pairing
    // code, and a restart would drop every phone session and an open code at
    // each pause in typing. It only republishes the status that shows it.
    if (remoteRestart) ctx.remote.settingsChanged();
    else if (remoteName) ctx.remote.nameChanged();
    return { ok: true };
  });

  if (ctx.sharedSettings) registerSharedSettingsRoutes(app, ctx.sharedSettings);

  // Settings › Sessions › INSTRUCTIONS reads the tip list from here, never
  // from a copy in the web bundle: the preview must show what the running
  // server sends (spec 2026-09-30-session-instructions-design § 4).
  app.get('/api/session-instructions/tips', () => ({ tips: SESSION_TIPS }));

  /**
   * Whether `gh` can serve the PR switch, and if not, why — asked when
   * Settings opens and when the app regains focus (spec
   * 2026-09-30-branch-pr-and-line-changes-design § Settings).
   */
  // `brew` picks the way Settings offers to install gh (canvas Feature - Feedback 61g GH LINE).
  app.get('/api/gh-status', async () => ({ status: await ctx.branchStatus.ghStatus(), brew: hasBrew() }));

  /**
   * The app regained focus: look again at the PR and the lines of every
   * working tree a window has open, and at the pull requests beside DONE. Answers at once; the readings arrive as
   * session upserts.
   */
  app.post('/api/branch-status/refresh', () => {
    ctx.branchStatus.refreshAll();
    ctx.delivery?.refreshAll();
    return { ok: true };
  });

  /**
   * What a retention policy would remove, without removing it. This is what
   * the confirmation names, so it runs the sweep's own predicate rather than
   * a second copy of it — a count that disagreed with the delete would be
   * worse than no count.
   */
  app.get('/api/sessions/retention-preview', (req) => {
    const { days } = req.query as { days?: string };
    return { count: ctx.retention.preview(String(days ?? '')) };
  });

  if (ctx.views) registerViewRoutes(app, { db, hub: ctx.hub, views: ctx.views, settings: ctx.settings, readFirst });
  if (ctx.notes) registerNoteRoutes(app, { db, notes: ctx.notes });
  if (ctx.alerts) registerAlertRoutes(app, { alerts: ctx.alerts, harness: ctx.harness, controlKey: ctx.controlKey });
  registerStatsRoutes(app, ctx);
  if (ctx.askHouston) {
    registerHoustonRoutes(app, {
      settings: ctx.settings,
      ask: ctx.askHouston,
      errors: ctx.errors,
      projects: () => recentProjects(HOUSTON_PROJECTS),
      sessions: () => {
        const rows = db.select(sessionColumns).from(sessions)
          .where(and(isShown(), ne(sessions.title, ''), ne(sessions.cwd, '')))
          .orderBy(desc(sessions.lastAt)).limit(HOUSTON_SESSIONS_READ).all() as SessionRow[];
        return rows.filter((r) => r.purpose !== 'harness_draft').map((r) => ({
          id: r.id, title: r.title, cwd: r.cwd, lastAt: r.last_at, tagIds: effectiveTagIds(db, r.id),
          status: statusOf(ctx, r),
          asks: asksForHuman({
            pendingDecision: ctx.runner.pendingDecision(r.id), harnessGate: harnessGateOf(db, r.id), loginWait: ctx.logins?.waitFor(r.id),
          }),
          source: sourceOf(ctx, r), provider: r.provider,
          // The account the question is asked under: another one's titles stay out of it.
          sameAccount: isClaudes(r) && r.claude_dir_id === ctx.claudeDirs.defaultId(),
        }));
      },
      tags: () => db.select({ id: tags.id, name: tags.name }).from(tags).all(),
      harnesses: () => ctx.harness.listTemplates({ savedOnly: true }),
      models: async () => (await ctx.claudeDirs.context(ctx.claudeDirs.defaultId())?.models.list()) ?? [],
      providers: () => ctx.runner.availability.list(),
      sameAccountThere: (machine, claudeDirId) => {
        const dirs = ctx.limits?.snapshot().dirs ?? [];
        const here = dirs.find((d) => !d.machine && d.id === ctx.claudeDirs.defaultId());
        const there = dirs.find((d) => d.machine?.id === machine && d.id === claudeDirId);
        return here !== undefined && there !== undefined && limitsAccountKey(here) === limitsAccountKey(there);
      },
      mayStart: (device) => memberHasGrant(parseGrants(ctx.settings.get('remote_grants')), device, 'spawn'),
    });
  }
  registerMcpRoutes(app, ctx);
  registerTerminalRoutes(app, ctx);
  registerRelocationRoutes(app, {
    db, runner: ctx.runner, registry: ctx.registry, trees: ctx.trees, worktrees,
    pendingMoves: ctx.pendingMoves ??= new PendingMoves({ db, busy: (id) => ctx.runner.busy(id) || ctx.runner.hasDueTurns(id) }),
    inSetup: (id) => setupStore.pending(id),
    publishRow,
    publish: (topic, payload) => ctx.hub.publish(topic, payload),
    errors: ctx.errors,
    rewindStopTimeoutMs: ctx.rewindStopTimeoutMs,
  });
  registerWorktreeRoutes(app, {
    db, worktrees,
    endSession: async (id) => {
      await endSession(id);
      await stoppedForRemoval(id);
    },
  });
  ({ carryHarness: carry, launchHarness: harnessLaunch } = registerHarnessRoutes(app, ctx, deliverToSession, readTranscriptMessages, async (opts) => {
    const refused = clientIdRefusal(opts.sessionId);
    if (refused) return { ok: false, ...refused };
    return { ok: true, sessionId: await launchSession({ ...opts, cwd: expandHome(opts.cwd) }) };
  }));
}
