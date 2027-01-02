import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import websocket from '@fastify/websocket';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rmSync, statSync } from 'node:fs';
import { homedir, release } from 'node:os';
import { randomBytes } from 'node:crypto';
import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { DataDirNotOwned, ensureDataDir } from '@orbital/shared/dataDir';
import { HARNESS_START_TOOL } from '@orbital/shared/harness';
import { LIMITS_TOPIC } from '@orbital/shared/limits';
import { PROFILE_LOGINS_TOPIC } from '@orbital/shared/profileLogins';
import {
  AUTO_COMPACT_KEY, AUTO_COMPACT_NOTICE_ENDED, AUTO_COMPACT_NOTICE_KEY, AUTO_COMPACT_NOTICE_PENDING,
} from '@orbital/shared/autoCompact';
import { CODEX_ENABLED_KEY, CODEX_PATH_KEY, DEFAULT_PROVIDER } from '@orbital/shared/providers';
import { decidesOwnCompaction } from './providers/claude/autoCompact.js';
import { CONFIG } from './config.js';
import { applyLoginShellPath } from './env/loginPath.js';
import { isExecutableFile } from './env/shell.js';
import { startupLines } from './startupLog.js';
import { FIRST_CLAUDE_DIR_ID, cliDefaultDir } from './claudeDirs/paths.js';
import { ClaudeDirsService, isClaudes, seedClaudeDirs, type ClaudeDir } from './claudeDirs/service.js';
import type { ProviderDriver, TerminalSession, TerminalSessions } from './providers/types.js';
import {
  countSweepable,
  parseRetentionDays,
  retentionCutoff,
  sweepSessions,
  RETENTION_KEY,
} from './retention.js';
import { openDb } from './db/database.js';
import { compactionFailures, pendingRewinds, sessionColumns, sessions, settings as settingsTable, tags as tagsTable } from './db/schema.js';
import { indexPaths, indexProjectsSliced, type IndexOwner } from './indexer/indexer.js';
import { batchSessionIds, watchProjects } from './watcher/projects.js';
import { ProviderTerminals } from './watcher/providerTerminals.js';
import { indexProviderSessions, orphansOf } from './indexer/providerSessions.js';
import { LiveRegistries, SessionRegistry, type LiveSession } from './watcher/registry.js';
import { TranscriptTail } from './watcher/tail.js';
import { LiveSessionStats } from './watcher/liveStats.js';
import { ProviderConversations, conversationSources } from './conversation/provider.js';
import { KeptSessionStats } from './stats/keptStats.js';
import { recordPermissionWait } from './stats/store.js';
import { Hub } from './api/hub.js';
import { Runner, type QueryFn } from './runner/runner.js';
import { resolveClaudeCodeVersion } from './runner/version.js';
import { claudeCliVersion, resolveClaudeCli, sdkBundledCliAvailable, sdkBundledCliPath } from './runner/claudeCli.js';
import { ClaudeCodeUpdateService, clearClaudeCodeUpdate } from './claudeCodeUpdate/service.js';
import { McpConfig } from './mcp/config.js';
import { claudeJsonPath } from './mcp/claudeJson.js';
import { dbFingerprints } from './mcp/approvals.js';
import { GitStore } from './git/store.js';
import { WorkingTrees } from './git/workingTrees.js';
import { BranchStatusStore } from './git/branchStatusStore.js';
import { DeliveryStore } from './git/deliveryStore.js';
import type { BranchPr } from './git/branchStatus.js';
import { IdeStore } from './ide/store.js';
import { IDE_TOPIC, type IdeEditorsEvent } from '@orbital/shared/ide';
import { ideApprovals } from './ide/approvals.js';
import { sessionRefusal } from './api/providerGuard.js';
import { guardCrews } from './api/crew.js';
import { CrewService } from './crew/service.js';
import { CrewTemplates } from './crew/templates.js';
import { leadTools, memberTools } from './crew/tools.js';
import { STANDING_ENABLED_KEY, STANDING_TOPIC } from '@orbital/shared/standing';
import { guardRounds } from './api/standing.js';
import { isHiddenPurpose } from './standing/hidden.js';
import { StandingService } from './standing/service.js';
import { StandingStore } from './standing/store.js';
import { proposeTools, roundTools } from './standing/tools.js';
import { dropRoundTree, mainFolderOf } from './standing/trees.js';
import { makeShims, removeShims, writeBounds } from './standing/shims.js';
import { GitCommands } from './worktree/git.js';
import { ATTACHMENT_MAX_BYTES, registerRoutes, settingsChangedEffects, type RouteClaudeDirContext } from './api/routes.js';
import { BrowserBridge } from './browser/bridge.js';
import { BROWSER_BRIDGE_SETTING, BROWSER_EXTENSION_ORIGIN, BROWSER_TOPIC, BROWSER_WS_PATH } from './browser/protocol.js';
import { registerBrowserRoutes } from './browser/routes.js';
import { DICTATION_SETTING, parseDictationSettings } from '@orbital/shared/dictation';
import { transcriberOverride } from './dictation/assets.js';
import { AssetStore } from './dictation/download.js';
import { DictationEngine, KILL_GRACE_MS, killOnExit } from './dictation/engine.js';
import { commandNames } from './houston/vocabulary.js';
import { createDictation, dictationUnavailableReason, registerDictationRoutes } from './dictation/routes.js';
import { browserSessionTools } from './browser/tool.js';
import { CODEX_PROVIDER, CodexDriver } from './providers/codex/driver.js';
import { mergeSessionTools } from './providers/tools.js';
import { ToolServers } from './providers/toolServer.js';
import { listedBackgroundTasks, listedSubagents, asksOf, shapingMany, sourceOf, statusOf, toApiSession, type ShapeContext } from './api/shape.js';
import { entriesToMessages } from './transcript/parser.js';
import { SubagentStore, SubagentTranscripts } from './transcript/subagents.js';
import { BackgroundTaskStore } from './transcript/backgroundTasks.js';
import { TerminalStore, type TerminalStoreOptions } from './terminal/store.js';
import { RecentToolsStore } from './transcript/recentTools.js';
import { OutputFollower } from './files/taskOutput.js';
import { MAX_PROMPT_CHARS, NAME_RULES_KEY, SessionTitler, type TitleQueryFn } from './titler/titler.js';
import { writeHandoff } from './fork/summary.js';
import { TranscriptStaging } from './fork/transcript.js';
import { nameBranch } from './worktree/naming.js';
import { worktreeContextOf } from './worktree/service.js';
import { SetupStore } from './worktree/setup.js';
import { PendingMoves } from './relocation/relocation.js';
import { HarnessService } from './harness/service.js';
import { PROGRESS_LIST_ENABLED_KEY, ProgressService } from './progress/service.js';
import { ViewsService, removeViewFiles } from './views/service.js';
import { VIEWS_ENABLED_KEY } from '@orbital/shared/views';
import { NOTES_EVENT, SESSION_NOTES_ENABLED_KEY } from '@orbital/shared/notes';
import { NotesService } from './notes/service.js';
import { ALERT_EVENT, ARMED_ALERTS_ENABLED_KEY } from '@orbital/shared/alerts';
import { AlertsService } from './alerts/service.js';
import { RewindStore } from './rewind/store.js';
import { askWatcher } from './harness/watcher.js';
import { askOnce } from './harness/ask.js';
import { askHouston } from './houston/ask.js';
import { ownQuestions, type AskProvider } from './providers/ownQuestions.js';
import { checkDuplicates, DUPLICATE_CHECK_TIMEOUT_MS, DUPLICATE_SYSTEM_PROMPT, listIssues } from './issues/duplicates.js';
import { DRAFT_SYSTEM_PROMPT } from './harness/drafter.js';
import { askReviewer } from './harness/reviewer.js';
import { gateOf } from './harness/logic.js';
import type { HarnessGate, SessionHarness } from './harness/types.js';
import { Narrator, type NarrateQueryFn } from './walkthrough/narrator.js';
import { launchOnMember, refusalToRun } from './federation/launch.js';
import { composeAppendix } from './runner/sessionInstructions.js';
import { ModelCatalog, catalogKeyFor, readContextWindows, recordContextWindows } from './models/catalog.js';
import { LimitsService } from './limits/service.js';
import { AUTO_CONTINUE_KEY, CONTINUE_TEXT_KEY, autoContinueOf, continueTextOf } from './limits/logic.js';
import { LoginService } from './login/service.js';
import { ErrorLog } from './errors/log.js';
import { createImageStore } from './images/store.js';
import { recordThumbFailuresWith } from './images/thumbs.js';
import { Presence } from './remote/presence.js';
import { hostOsVersion } from './remote/osVersion.js';
import { RemoteService } from './remote/service.js';
import { registerFederationRoutes } from './federation/routes.js';
import { FederationService } from './federation/service.js';
import { SharedSettingsStore, SharedSettingsSync } from './settings/sharedSettings.js';
import { UPDATE_CHANNEL_KEY, parseUpdateChannel } from '@orbital/shared/updateChannel';
import { SharedTagsStore } from './tags/sharedTags.js';
import { memberHasGrant, parseGrants } from './remote/grants.js';
import { SETTINGS_TOPIC } from '@orbital/shared/sharedSettings';
import { TAGS_TOPIC, type TagsChangedFrame } from '@orbital/shared/tags';
import { MemberSnapshotStore } from './federation/store.js';
import { MessageSenders } from './messages/senders.js';
import { registerUnknownProviderGuard } from './api/providerGuard.js';
import { HiddenSessions } from './providers/hidden.js';
import { callerSession, isControlRequest, remoteInjectOptions } from './remote/inject.js';
import { registerServerUpdateRoutes } from './api/serverUpdate.js';
import {
  AptUpdateBackend, chooseUpdateBackend, DesktopUpdateBackend, NoUpdateBackend, PACKAGE_ROOT, runningVersion,
  type ParentPort, type UpdateBackend,
} from './update/backends.js';
import { UPDATE_MARKER_FILE, UpdateService } from './update/service.js';
import {
  API_TOKEN_FILE,
  API_TOKEN_COOKIE,
  loadOrCreateApiToken,
  safeNext,
  tokenFromBearer,
  tokenFromCookie,
  tokenMatches,
} from './auth/token.js';
import { createFileStore } from './files/store.js';
import type { SessionRow } from './types.js';

/** How many sessions of a provider switched on again go out at once, the open ones first; the lists hold the rest. */
const SESSIONS_BACK_MAX = 200;

/** How often a conversation another program writes into is read again, at most, by whoever has it open. */
const REREAD_EVERY_MS = 1_500;

/** How long a session of a script writes nothing before its stats are written though it is not known to be over. */
const SCRIPT_QUIET_MS = 60_000;

const UNKNOWN_DEVICE = { status: 404, body: { error: 'unknown_device' } };

/** How long a server with no window of its own waits before it rings what came while it was down. */
const ALERT_RECOVERY_WAIT_MS = 30_000;

/**
 * Publishes a REST-shaped `ApiSession` on the `sessions` topic for a live
 * terminal-registry session, so WS consumers get the same shape for both
 * terminal-registry upserts and web-session creation (final-review ruling).
 *
 * `live.status` is passed straight through as the status override rather
 * than recomputed via `ctx.registry`: this runs from `registry.on('upsert')`
 * while the registry's internal map still holds the *previous* scan's
 * state (it swaps in the new map only after emitting), so `ctx.registry.get`
 * would not yet reflect `live` here.
 */
export function publishLiveSession(ctx: PublishContext, live: LiveSession): void {
  const row = ctx.db
    .select(sessionColumns)
    .from(sessions)
    .where(eq(sessions.id, live.sessionId))
    .get() as SessionRow | undefined;
  // `source` for the same reason as the status: the registry here does not
  // list `live` yet, and a terminal holds the session whatever its row says.
  const session = row
    ? { ...toApiSession(ctx, row, live.status), source: 'terminal' as const }
    : rowlessSession(ctx, live);
  ctx.hub.publish('sessions', { event: 'upsert', session });
}

/** A live session whose row has not landed yet, in the listed shape `toApiSession` gives the rest. */
function rowlessSession(ctx: PublishContext, live: LiveSession) {
  const agents = ctx.subagents.all(live.sessionId);
  const tasks = ctx.backgroundTasks.all(live.sessionId);
  return {
    id: live.sessionId, cwd: live.cwd, workingDir: live.cwd, otherTrees: [], title: live.name, firstAt: null,
    lastAt: live.updatedAt, messageCount: 0, source: 'terminal' as const,
    permissionMode: null, tagIds: [], status: live.status,
    subagents: listedSubagents(agents),
    subagentCount: agents.length,
    backgroundTasks: listedBackgroundTasks(tasks),
    backgroundTaskCount: tasks.length,
    recentTools: ctx.recentTools.all(live.sessionId),
    claudeDirId: live.claudeDirId ?? FIRST_CLAUDE_DIR_ID,
    // The live registry is Claude Code's own.
    provider: DEFAULT_PROVIDER,
    providerName: ctx.runner.providers.nameOf(DEFAULT_PROVIDER),
    capabilities: ctx.runner.providers.capabilitiesOf(DEFAULT_PROVIDER),
  };
}

/** What it takes to put a session on the `sessions` topic. */
export type PublishContext = ShapeContext & { hub: Hub };

/**
 * Republishes one session because something about it changed that lives
 * outside its DB row — today, its subagents. An agent FINISHING is one of
 * the changes this exists to publish: the upsert carries only the running
 * agents (`listedSubagents`), so the finished one drops out of it, and a
 * client showing that session reads how it ended from `GET /api/sessions/:id`
 * (subagent list spec § 3, adr: subagentstore-splits-into-all-and-running).
 *
 * Subagents ride along in the session shape rather than on a topic of their
 * own, so the map sees them for every session (not only the selected one)
 * and a page reload gets them from `GET /api/sessions` like everything else.
 */
export function publishSession(ctx: PublishContext, sessionId: string): void {
  const live = ctx.registry.get(sessionId);
  if (live) return publishLiveSession(ctx, live);
  const row = ctx.db
    .select(sessionColumns)
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .get() as SessionRow | undefined;
  if (!row) return;
  ctx.hub.publish('sessions', { event: 'upsert', session: toApiSession(ctx, row) });
}

/**
 * Whether a session has to hear about a change to its directory's ambient
 * state — a `HEAD` that moved, an editor selection, an editor opening or
 * closing — as it happens.
 *
 * A live session does: the map and the composer act on it now. So does any
 * session a window has open (`session:<id>` has a subscriber), ended ones
 * included, because the header shows its branch and its composer sends the
 * editor selection along with a continued conversation. Every other ended
 * session is skipped. A workspace can hold well over a hundred of them, and
 * a selection drag would otherwise republish all of them per flush (audit
 * resource-usage-pass-2026-09-24, finding 4). The first subscriber to a
 * session's topic republishes it, so opening one later picks up whatever it
 * missed.
 */
export function wantsAmbientUpdates(ctx: PublishContext, sessionId: string): boolean {
  const owned = ctx.runner.status(sessionId);
  if (owned !== undefined && owned !== 'ended') return true;
  if (ctx.registry.get(sessionId)) return true;
  return ctx.hub.subscriberCount(`session:${sessionId}`) > 0;
}

/**
 * Republishes the sessions sitting in these directories whose ambient state
 * anyone is looking at (`wantsAmbientUpdates`). Neither a branch switch nor a
 * selection changes a session row, so both are turned back into sessions
 * here and published the way every other session change is.
 */
export function republishCwds(ctx: PublishContext, cwds: string[]): void {
  if (cwds.length === 0) return;
  const rows = ctx.db
    .select({ id: sessions.id })
    .from(sessions)
    .where(inArray(sessions.cwd, cwds))
    .all();
  // Those whose home it is, and those working there now — in their own tree
  // or a running subagent's (spec 2026-10-07-live-working-tree-design § 3).
  const ids = new Set([...rows.map((row) => row.id), ...(ctx.trees?.sessionsAt(cwds) ?? [])]);
  for (const id of ids) {
    if (wantsAmbientUpdates(ctx, id)) publishSession(ctx, id);
  }
}

/**
 * Where `npm run dev` serves the web app (`web/vite.config.ts` pins it with
 * `strictPort`, and `desktop/src/lib/startup.ts` points the window there).
 * Deliberately not vite's default 5173, which other projects' dev servers
 * hold: a page of theirs must not be able to open this socket.
 */
export const DEV_WEB_PORT = 4839;

/**
 * Cross-site WebSocket hijacking guard (C2): the browser always sends an
 * Origin header for a WS handshake initiated from a page, so only our own
 * dev/prod origins may open /ws. Non-browser clients (CLI tools, tests) send
 * no Origin at all and are allowed through — there's no cookie-based session
 * to hijack, this only blocks a foreign *page* silently opening our socket.
 */
export function isAllowedWsOrigin(origin: string | undefined | null, port: number): boolean {
  if (!origin) return true;
  const allowed = new Set([
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    `http://127.0.0.1:${DEV_WEB_PORT}`,
    `http://localhost:${DEV_WEB_PORT}`,
  ]);
  return allowed.has(origin);
}

/**
 * DNS-rebinding guard (I5): a page served from an attacker-controlled domain
 * that resolves to 127.0.0.1 could otherwise reach the REST API as if it
 * were same-origin. Only accept requests whose Host header names this
 * machine. Port is ignored (fastify's inject() defaults to `localhost:80`
 * regardless of the app's configured port), since the attack is about the
 * hostname, not the port.
 */
export function isAllowedHost(hostHeader: string | undefined | null): boolean {
  if (!hostHeader) return true;
  const hostname = hostHeader.split(':')[0].toLowerCase();
  return hostname === 'localhost' || hostname === '127.0.0.1';
}

export async function buildServer(overrides: {
  dbPath?: string;
  /** The first Claude directory's path, over `ORBITAL_CLAUDE_DIR` and the row. Tests only. */
  claudeDir?: string;
  queryFn?: QueryFn;
  /** The Runner's check that a session's folder exists; tests with a fake `queryFn` turn it on with this. */
  folderExists?: (path: string) => boolean;
  /** The titler's one-shot call. Its own seam: it sends a whole prompt, not a stream. */
  titleQueryFn?: TitleQueryFn;
  /** The walkthrough's narrate call — one-shot, like the titler's. */
  narrateQueryFn?: NarrateQueryFn;
  /**
   * Built frontend to serve same-origin (`web/dist`). Unset in dev and tests,
   * where Vite serves it on DEV_WEB_PORT and proxies `/api` and `/ws` here.
   */
  staticDir?: string;
  /**
   * Registers the dev-only routes (the compaction simulation). Defaults to
   * `ORBITAL_DEV_TOOLS=1`, which only the root `dev:server` script sets —
   * so the packaged app and the test suite never have them.
   */
  devTools?: boolean;
  /** How long a rewind waits for a stopped process; tests shorten it (see `Runner.stopAndWait`). */
  rewindStopTimeoutMs?: number;
  /** Where the identity file and images live; tests point it at a temp dir. */
  dataDir?: string;
  /**
   * The token `/api` and `/ws` require (`auth/token.ts`). Only tests may
   * leave it out, which turns the guard off; the entry point below always
   * loads one, and anything else without it refuses to start.
   */
  apiToken?: string;
  /** The user's shells; tests give them a plain `/bin/sh` instead of a login shell. */
  terminals?: TerminalStoreOptions;
  /** The full index pass, in slices. Tests wrap it to hold the boot pass back. */
  indexProjectsSliced?: typeof indexProjectsSliced;
  /** This host's OS version for the hello; tests set it instead of reading the host's. */
  osVersion?: string | null;
  /** Tests reach the remote service directly; nothing in the app uses it. */
  exposeRemote?: (remote: RemoteService) => void;
  /** Tests reach the federation directly, as they do the remote. */
  exposeFederation?: (federation: FederationService) => void;
  /** Tests listen on the hub as a local window would. */
  exposeHub?: (hub: Hub) => void;
  /** Where an update comes from; tests inject one. Unset, `chooseUpdateBackend` picks it from the environment. */
  updateBackend?: UpdateBackend;
  /** Drivers beside Claude's. Tests only. */
  drivers?: readonly ProviderDriver[];
} = {}): Promise<FastifyInstance> {
  const apiToken = overrides.apiToken;
  if (apiToken === undefined && !process.env.VITEST) {
    throw new Error('buildServer needs an apiToken outside the test suite');
  }
  // What marks a session's own request into these routes (`CONTROL_HEADER`):
  // made here, kept in memory, never written or sent.
  const controlKey = randomBytes(32).toString('base64url');
  // Web sessions must bill the user's Claude subscription (CLI OAuth). The
  // spawned CLI prefers ANTHROPIC_API_KEY over OAuth when present, so strip
  // it unless the operator explicitly opts into API-key billing.
  //
  // The decision is recorded because Settings → General reports it: where the
  // money goes is worth stating somewhere the user can find, and it is an
  // environment decision made once here rather than a preference they can
  // click — a toggle for "start charging my card" is not a toggle.
  const billing: 'api-key' | 'subscription' =
    process.env.ORBITAL_USE_API_KEY === '1' ? 'api-key' : 'subscription';
  if (billing !== 'api-key') delete process.env.ANTHROPIC_API_KEY;
  // Which build this is: the desktop's `ORBITAL_VERSION`, or the package's own file.
  const version = runningVersion({ env: process.env, entry: process.argv[1], packageRoot: PACKAGE_ROOT });
  // What this device's hello names as its OS (`Ubuntu 24.04`): read once, before anything starts.
  const osVersion = overrides.osVersion !== undefined ? overrides.osVersion : await hostOsVersion();
  // The other half of the environment this server depends on: launched from
  // Finder it inherits `/usr/bin:/bin:/usr/sbin:/sbin`, where neither `claude`
  // nor the git/npm a session shells out to can be found. Gated, so only the
  // packaged app pays for the login-shell spawn (spec § 3).
  await applyLoginShellPath();

  // The database comes up FIRST, before anything that might be configured
  // from it. `dbPath` hangs off `dataDir`, which no setting can move, so
  // there is no cycle here — but the Claude directories below are stored
  // rows, and they cannot be read before the table they live in exists.
  //
  // `ORBITAL_MIGRATIONS_DIR` is how the packaged app points at its unpacked
  // `drizzle/` resources; unset everywhere else, where the default is right.
  const db = openDb(overrides.dbPath ?? CONFIG.dbPath, process.env.ORBITAL_MIGRATIONS_DIR || undefined);

  // Single accessor shared by the model catalog (which persists its probed
  // list and learned context windows into settings) and the routes' own
  // GET/PATCH /api/settings — two objects hitting the same table would be a
  // silent duplicate of one job.
  const settingsStore = {
    get: (key: string) =>
      db.select({ value: settingsTable.value }).from(settingsTable)
        .where(eq(settingsTable.key, key)).get()?.value ?? '',
    set: (key: string, value: string) =>
      void db.insert(settingsTable).values({ key, value })
        .onConflictDoUpdate({ target: settingsTable.key, set: { value } }).run(),
  };

  // The Claude directories (spec 2026-10-04-multiple-claude-directories-design
  // § 1): row 1 is seeded from what the single-directory server watched. Their
  // contexts start further down, once everything a context feeds exists.
  seedClaudeDirs(db);
  // What this device's turns taught it about context windows; every session
  // it shapes carries its model's, for devices that never ran that model.
  const contextWindows = () => readContextWindows(settingsStore);
  const hub = new Hub();
  // One log for both sides of the wire; it publishes its own changes on the
  // `errors` topic, so it needs the hub and nothing else.
  const errors = new ErrorLog({ db, hub });
  // A phone thumbnail that could not be made goes whole; why is kept here.
  recordThumbFailuresWith((during, err) => {
    errors.record({
      source: 'server',
      kind: 'thumbnail_failed',
      message: `A phone thumbnail could not be made (${during}): ${err instanceof Error ? err.message : String(err)}`,
      detail: err instanceof Error ? (err.stack ?? null) : null,
      context: { during },
    });
  });
  // Every directory's live CLI registry, read as one; each context adds its own.
  const registry = new LiveRegistries();

  // Which `claude` this server will spawn, decided once at boot: the runner
  // gets the path, `GET /api/health` gets the source so the desktop app can
  // raise its missing-CLI dialog (spec 2026-09-16-electron-wrapper-design §3).
  const claudeCli = resolveClaudeCli({
    override: settingsStore.get('claude_executable_path'),
    bundled: sdkBundledCliAvailable(),
    pathVar: process.env.PATH,
    home: homedir(),
    isExecutable: isExecutableFile,
  });

  // Resolve the Claude Code version once, at boot, into the settings table —
  // `/api/settings` already passes arbitrary keys through, so the Settings
  // panel's `claude-code <v>` line lights up with no new endpoint. When it
  // can't be resolved the row is *removed* rather than left stale or filled
  // with a placeholder, so the UI hides the line instead of lying about it.
  //
  // The manifest only describes the SDK's own bundled binary, so anything
  // else has to be asked directly.
  const claudeCodeVersion =
    claudeCli.source === 'bundled' ? resolveClaudeCodeVersion()
    : claudeCli.path ? await claudeCliVersion(claudeCli.path)
    : null;
  if (claudeCodeVersion) {
    db.insert(settingsTable)
      .values({ key: 'claude_code_version', value: claudeCodeVersion })
      .onConflictDoUpdate({ target: settingsTable.key, set: { value: claudeCodeVersion } })
      .run();
  } else {
    db.delete(settingsTable).where(eq(settingsTable.key, 'claude_code_version')).run();
  }

  // `claudeDirs` is built below, once everything its contexts start exists;
  // nothing here calls these before that.
  /**
   * The directory a session belongs to: the one the Runner started it under,
   * else its row's, else the registry's for a terminal session not indexed
   * yet, else the default.
   */
  const dirOfSession = (sessionId: string): number =>
    runner.claudeDirOf(sessionId) ??
    db.select({ id: sessions.claudeDirId }).from(sessions).where(eq(sessions.id, sessionId)).get()?.id ??
    registry.dirOf(sessionId) ??
    claudeDirs.defaultId();
  /** A session without a row yet is a terminal's, and so Claude's. */
  const providerOf = (sessionId: string): string =>
    db.select({ provider: sessions.provider }).from(sessions).where(eq(sessions.id, sessionId)).get()?.provider ?? DEFAULT_PROVIDER;
  /** The account of a profile that is another provider's; null for Claude's, and where the driver has no accounts. */
  const otherAccount = (claudeDirId: number, dir = claudeDirs.get(claudeDirId)) => {
    const account = dir && !isClaudes(dir) ? runner.providers.list().find(({ id }) => id === dir.provider)?.account : undefined;
    return account ? { provider: dir!.provider, account } : null;
  };
  /**
   * The environment for Claude's CLI under this directory, or under the
   * directory of Claude's that stands in for one no longer configured and for
   * another provider's.
   */
  const envForDir = (claudeDirId: number): Record<string, string> => claudeDirs.envFor(claudeDirId);
  /**
   * The environment of Orbital's own question about a session. The question
   * carries the session's content and is asked of Claude, so for a session
   * on another provider this throws, and `askOwn` is the way: its content goes
   * to no other provider (adr orbitals-own-questions-go-to-the-sessions-provider).
   */
  const envForHelper = (sessionId: string) => {
    const refusal = helperRefusal(sessionId);
    if (refusal) throw refusal;
    if (askOwn(sessionId)) throw new Error('A question about this session is its own provider\'s to answer.');
    return envForDir(dirOfSession(sessionId));
  };
  /** Asks a session's own provider where that is not Claude; null where `envForHelper` says how. */
  const askOwn = (sessionId: string) => ownQuestions(db, runner.providers)(sessionId);
  const askedUnder = (sessionId: string): { own: AskProvider } | { env: Record<string, string> } => {
    const own = askOwn(sessionId);
    return own ? { own } : { env: envForHelper(sessionId) };
  };
  const helperRefusal = (sessionId: string) =>
    sessionRefusal(db, runner.providers, sessionId, { operation: 'A question of Orbital\'s own', capability: 'helperQueries' });

  // Usage limits (spec 2026-10-03-usage-limits-design): the probe behind the
  // limits view, and the waits that continue a session after a reset. With an
  // API key there are no plan windows, so nothing is probed and nothing waits.
  // `republish` and `errors` are declared below; both are only called later.
  const limits: LimitsService = new LimitsService({
    db,
    hub,
    settings: settingsStore,
    queryFn: overrides.queryFn ?? (query as unknown as QueryFn),
    tracked: billing !== 'api-key',
    cwd: process.cwd(),
    claudeExecutablePath: claudeCli.path,
    // One plan per directory: each is probed under its own login.
    claudeDirs: {
      list: () => claudeDirs.list().filter((dir) => isClaudes(dir) || otherAccount(dir.id)).map(({ id, name, provider }) => ({ id, name, provider })),
      envFor: envForDir,
      dirOf: (sessionId) => {
        const id = dirOfSession(sessionId);
        // One whose provider was switched off goes on, and can still run into its limit.
        if (!isClaudes({ provider: providerOf(sessionId) })) return otherAccount(id, claudeDirs.known(id)) ? id : null;
        const dir = claudeDirs.get(id);
        return dir && !isClaudes(dir) ? null : id;
      },
      readerOf: (claudeDirId) => {
        const account = otherAccount(claudeDirId)?.account;
        return account ? { account: () => logins.readStatus(claudeDirId), limits: () => account.limits(claudeDirId) } : null;
      },
      // Directories of one account share one plan, and one probe reads it.
      accountOf: (claudeDirId) => claudeDirs.accountOf(claudeDirId),
    },
    // Read in the background while a session works, Orbital's or a terminal's.
    workingDirs: () => {
      const working = new Set<number>();
      for (const id of runner.active()) if (runner.status(id) === 'working') working.add(dirOfSession(id));
      for (const live of registry.all()) {
        if (live.status === 'working') working.add(live.claudeDirId ?? dirOfSession(live.sessionId));
      }
      return working;
    },
    republish: (sessionId) => republish(sessionId),
    onError: (err, during, sessionId) =>
      errors.record({
        source: 'server',
        kind: 'api_request',
        sessionId: sessionId ?? null,
        message: err instanceof Error ? err.message : String(err),
        detail: err instanceof Error ? (err.stack ?? null) : null,
        context: { while: during },
      }),
  });
  limits.load();
  // The worktree launches' setups (spec 2026-11-09-worktree-setup-in-background-design);
  // one the previous server left half done is rolled back once the routes can run it.
  const setups = new SetupStore(db);
  // The moves waiting for their session's turn to end (spec
  // 2026-12-08-move-a-session-to-another-folder-design), told of the same
  // edges as the setups. The routes give it what a move does.
  const pendingMoves = new PendingMoves({ db, busy: (id) => runner.busy(id) || runner.hasDueTurns(id) });

  // Every session's subagents, keyed by session — running and ended alike,
  // since the subagent list keeps finished rows (subagent list spec § 5). Read back
  // out through `toApiSession`, so a change means "republish the session".
  //
  // Only the runner ever feeds this, from the SDK's task events, i.e. only
  // orbital's own sessions have subagents. Neither a transcript nor the tool
  // blocks can answer the question: an `Agent` runs in the background and its
  // tool_result comes back at launch. See
  // `docs/domains/subagents-in-transcripts.md` and
  // `docs/decisions/subagent-liveness-from-sdk-task-events.md`.
  const subagents = new SubagentStore();
  // Every subagent's own transcript, buffered off the rows the Runner routes
  // by `parent_tool_use_id` instead of onto `session:<id>` — the panel's
  // read model, catch-up for one opened mid-run, and freeze target once the
  // agent ends. Deliberately its own store rather than living inside
  // `subagents` above: a tracker's entry is about an agent's LIFECYCLE and
  // this buffer's whole point is to be indifferent to it — nothing here
  // reads `working`/`ended` at all, so nothing can clear a transcript
  // because its agent finished (spec
  // `2026-09-22-subagent-transcript-panel-design.md` § 3, adr:
  // subagent-buffer-outlives-the-agent).
  const subagentTranscripts = new SubagentTranscripts();
  // Every session's background tasks — shells, monitors, workflows, MCP
  // tasks — fed by the same task events as `subagents`, but kept in SQLite:
  // ended tasks and their output outlive a restart (spec
  // 2026-09-28-background-tasks-design § 2). Loading ends whatever the
  // previous server left running. Its `onChange` is a late exit code, and
  // `republish` is only called once the runner below exists.
  const backgroundTasks = new BackgroundTaskStore({ db, onChange: (sessionId) => republish(sessionId) });
  backgroundTasks.load();
  const terminals = new TerminalStore(overrides.terminals);
  // What a session whose turn is over still waits for: its subagents and its
  // background tasks, a shell the agent marked `[keep]` aside (spec
  // 2026-10-08-kept-shells-design § 4). The Runner's busy rule and the
  // harness's turn-end read the same answer.
  const holdsWorking = (sessionId: string): boolean =>
    subagents.running(sessionId).length > 0 || backgroundTasks.awaited(sessionId).length > 0;
  // Every session's recent tool calls — the last 30 per session, in-memory
  // only, fed from tool_use blocks in both the runner stream and transcript
  // tails. Dropped when a session ends (spec 2026-10-01-map-themes-design § 5).
  const recentTools = new RecentToolsStore();
  // Built on call, not up front: the runner it names is constructed below and
  // is itself one of the things that asks for a republish.
  // Where each session's `cwd` sits in git, cached per working tree and kept
  // fresh by a watch on that tree's HEAD (spec
  // 2026-09-22-git-location-indicator-design).
  const git = new GitStore();
  // The editors open on this machine, per workspace, from the locks the
  // extension writes into each Claude directory's `ide/` (spec
  // 2026-09-23-ide-bridge-design). Started rather than constructed-and-used:
  // starting is what reads the directories and opens sockets, and nothing
  // about it may delay or fail a session (adr `orbital-speaks-to-the-ide-itself`).
  // Each directory's context adds its own.
  const ide = new IdeStore({});
  ide.start();
  // Line changes and the PR per working tree, read only while a window has a
  // session in it open (spec 2026-09-30-branch-pr-and-line-changes-design).
  // The settings are read per call, so a switch applies without a restart.
  const branchStatus = new BranchStatusStore({ git, settings: settingsStore });
  // Where each session works now — the last `cwd` of its transcript and of
  // its running subagents', in memory only (adr
  // a-session-has-a-home-and-a-working-tree).
  const trees = new WorkingTrees({
    transcriptPath: (id, projectDir, claudeDirId) => transcriptPath(id, projectDir, claudeDirId),
    git,
  });
  const publishCtx = (): PublishContext => ({ hub, db, registry, runner, subagents, backgroundTasks, recentTools, git, ide, branchStatus, delivery, limits, logins, trees, progress, notes, alerts, setups, contextWindows, crew });
  const republish = (sessionId: string) => publishSession(publishCtx(), sessionId);
  const rowOf = (sessionId: string): SessionRow | undefined =>
    db.select(sessionColumns).from(sessions).where(eq(sessions.id, sessionId)).get();
  /**
   * The tree a session works in now: from its row, or the registry's `cwd`
   * for one not indexed yet. What its branch status is read for.
   */
  const workingDirOf = (sessionId: string): string | undefined => {
    const row = rowOf(sessionId);
    return row ? trees.workingDir(row) : registry.get(sessionId)?.cwd;
  };
  /**
   * Republishes the sessions among these whose tree, or a running subagent's,
   * moved since they were last shaped — the ones someone is looking at
   * (`wantsAmbientUpdates`); the rest catch up when a window opens them. A
   * window's branch status follows the session to its new tree.
   */
  const republishMoved = (ids: string[]): void => {
    const ctx = publishCtx();
    const watched = ids.filter((id) => wantsAmbientUpdates(ctx, id));
    if (watched.length === 0) return;
    const rows = db.select(sessionColumns).from(sessions).where(inArray(sessions.id, watched)).all() as SessionRow[];
    for (const row of rows) {
      if (!trees.moved(row, subagents.all(row.id), statusOf(ctx, row) === 'ended')) continue;
      if (hub.subscriberCount(`session:${row.id}`) > 0) {
        branchStatus.unwatchSession(row.id);
        branchStatus.watchSession(row.id, trees.workingDir(row));
      }
      republish(row.id);
    }
  };

  git.on('change', (_root: string, cwds: string[]) => republishCwds(publishCtx(), cwds));
  ide.on('change', (_root: string, cwds: string[]) => republishCwds(publishCtx(), cwds));
  // Settings → Editors follows the connected editors live (spec 2026-12-01-editor-setup-hint-design).
  ide.on('editors', () =>
    hub.publish(IDE_TOPIC, { type: 'ide_editors', editors: ide.connectedEditors() } satisfies IdeEditorsEvent));
  branchStatus.on('change', (_root: string, cwds: string[]) => republishCwds(publishCtx(), cwds));
  // The pull request beside DONE, for every session that finished its turn
  // (spec 2026-12-30-done-says-pull-request-design).
  const delivery = new DeliveryStore({
    git, settings: settingsStore, cwdOf: workingDirOf,
    onError: (err) =>
      errors.record({
        source: 'server',
        kind: 'api_request',
        message: err instanceof Error ? err.message : String(err),
        detail: err instanceof Error ? (err.stack ?? null) : null,
        context: { while: 'reading the pull request beside DONE' },
      }),
  });
  delivery.on('change', republish);
  branchStatus.on('pr', (root: string, branch: string, pr: BranchPr | null, askedAt: number) => delivery.headerRead(root, branch, pr, askedAt));
  /** Follows a session while the Runner holds it DONE: its turn over and nothing parked on the user. */
  const followDelivery = (sessionId: string): void => {
    if (runner.status(sessionId) === 'needs_input' && !runner.pendingDecision(sessionId)) delivery.follow(sessionId);
    else delivery.unfollow(sessionId);
  };

  // One store for both message producers, so a live image and its reloaded
  // twin land as the same file and the same ref.
  const dataDir = overrides.dataDir ?? CONFIG.dataDir;
  const imagesDir = join(dataDir, 'images');
  const images = createImageStore(imagesDir);
  // The browser extension's socket, its pairings and the agent's screenshots
  // (spec 2026-11-05-browser-bridge-design). Off by default, a Labs switch.
  const browser = new BrowserBridge({
    dataDir,
    publish: (topic, payload) => hub.publish(topic, payload),
    windowsListening: () => hub.subscriberCount(BROWSER_TOPIC) > 0,
    images,
    isEnabled: () => settingsStore.get(BROWSER_BRIDGE_SETTING) === 'true',
    titleOf: (sessionId) =>
      db.select({ title: sessions.title }).from(sessions).where(eq(sessions.id, sessionId)).get()?.title || null,
    maxImageBytes: ATTACHMENT_MAX_BYTES,
    port: CONFIG.port,
  });
  const files = createFileStore(join(CONFIG.dataDir, 'files'));

  // Names a session from its own contents when someone clicks ⟳ —
  // `POST /api/sessions/:id/retitle` — and once from the first message of a
  // session Orbital starts. See `docs/decisions/session-titles-only-on-demand.md`
  // and `docs/decisions/sessions-are-named-once-from-their-first-message.md`.
  const titler = new SessionTitler({
    queryFn: overrides.titleQueryFn ?? query,
    claudeExecutablePath: claudeCli.path,
    envFor: envForHelper,
    askOwn,
    mayAsk: (sessionId) => helperRefusal(sessionId) === null,
    userRules: () => settingsStore.get(NAME_RULES_KEY),
    readSession: (sessionId) =>
      db
        .select({ title: sessions.title, titleSource: sessions.titleSource })
        .from(sessions)
        .where(eq(sessions.id, sessionId))
        .get(),
    applyTitle: (sessionId, title, opts) => {
      const where = opts?.onlyOverDerived
        ? and(eq(sessions.id, sessionId), eq(sessions.titleSource, 'derived'))
        : eq(sessions.id, sessionId);
      const written = db.update(sessions).set({ title, titleSource: 'auto' }).where(where).run().changes > 0;
      if (written) republish(sessionId);
      return written;
    },
    onFirstTitleError: (sessionId, err) =>
      errors.record({
        source: 'server',
        kind: 'api_request',
        sessionId,
        message: err instanceof Error ? err.message : String(err),
        detail: err instanceof Error ? (err.stack ?? null) : null,
        context: { while: 'naming a session from its first message' },
      }),
  });

  // Templates and the checklists sessions follow (spec
  // 2026-09-30-session-harness-design). `runner` is declared below; every
  // use of it here runs after it exists.
  /** The gate each session's harness last stood at, to republish only when it flips. */
  const harnessGates = new Map<string, HarnessGate | null>();
  /** Whether each session last had a live harness: attaching one freezes a progress list. */
  const harnessesAttached = new Map<string, boolean>();
  /** The freeze each session's attach recorded in this process, so a discarded attach can take it back. */
  const frozenByAttach = new Map<string, number>();
  /**
   * A harness attached to a session with a progress list freezes the list,
   * for good (spec 2026-11-09-progress-list-design § Turning it on): the
   * first attach's time is kept, whatever becomes of the harness. An attach
   * discarded before it reached the session (no harness row left at all)
   * takes back the freeze it recorded.
   */
  const recordProgressFreeze = (sessionId: string, h: SessionHarness | null) => {
    if (h) {
      const frozen = db.update(sessions).set({ progressFrozenAt: h.createdAt })
        .where(and(eq(sessions.id, sessionId), eq(sessions.progressList, true), isNull(sessions.progressFrozenAt)))
        .run();
      if (frozen.changes > 0) frozenByAttach.set(sessionId, h.createdAt);
      return;
    }
    const at = frozenByAttach.get(sessionId);
    frozenByAttach.delete(sessionId);
    if (at === undefined || harness.get(sessionId) || harness.removed(sessionId)) return;
    db.update(sessions).set({ progressFrozenAt: null })
      .where(and(eq(sessions.id, sessionId), eq(sessions.progressFrozenAt, at)))
      .run();
  };
  // Crews (spec 2026-12-29-crew-design): the board, who works for whom, and
  // what they write each other.
  const crewTemplates = new CrewTemplates(db);
  const crew: CrewService = new CrewService({
    db, setting: (key) => settingsStore.get(key), templates: crewTemplates,
    runner: {
      status: (id) => runner.status(id), pendingDecision: (id) => runner.pendingDecision(id),
      interrupt: (id) => runner.interrupt(id), setPermissionMode: (id, mode) => runner.setPermissionMode(id, mode),
      stop: (id) => runner.stopAndWait(id),
    },
    statusOf: (row): ReturnType<typeof statusOf> => statusOf(publishCtx(), row),
    asks: (row): boolean => asksOf(publishCtx(), row),
    describe: (id) => senders.describe(id),
    workingDirOf: (row) => trees.workingDir(row),
    modesOf: (provider) => runner.providers.modesOf(provider),
    supports: (provider) => runner.providers.capabilitiesOf(provider).crew,
    agents: () => runner.availability.startable().filter(({ id }) => runner.providers.capabilitiesOf(id).crewMember),
    cannotJoin: (provider) => {
      if (!runner.providers.has(provider)) return `This version of Orbital does not know the agent "${provider}".`;
      const name = runner.providers.nameOf(provider);
      const off = runner.providers.list().find(({ id }) => id === provider)?.off?.() ?? null;
      return off ?? (runner.providers.capabilitiesOf(provider).crewMember ? null : `${name} cannot be a member of a crew.`);
    },
    nameOf: (provider) => runner.providers.nameOf(provider),
    fencesAtStart: (provider) => runner.providers.fencesAtStart(provider),
    waitsToGoOn: (id) => limits.isWaiting(id) || logins.waitFor(id)?.kind === 'claude',
    dropWait: (id) => {
      limits.drop(id);
      logins.forget(id);
    },
    setupOf: (id) => {
      const phase = setups.pending(id) ? setups.get(id)?.phase : undefined;
      return phase === undefined ? null : phase === 'failed' ? 'failed' : 'running';
    },
    refOf: (cwd) => git.locate(cwd)?.ref ?? null,
    hasBackgroundWork: (id) => holdsWorking(id),
    publish: (id) => republish(id),
    failed: (sessionId, doing, err) => {
      errors.record({
        source: 'server', kind: 'api_request', sessionId,
        message: err instanceof Error ? err.message : String(err),
        detail: err instanceof Error ? (err.stack ?? null) : null,
        context: { while: doing },
      });
    },
  });
  // Standing agents (spec 2027-01-02-standing-agents-design): who is due, their rounds and what they leave.
  const roundGit = new GitCommands();
  // Each round's folder of shims (standing/shims.ts): made at its start, taken away at its end, all swept at a start.
  const standingShimsRoot = join(dataDir, 'standing-shims');
  const notRouted = (): never => { throw new Error('The routes are not there yet.'); };
  const standing: StandingService = new StandingService({
    store: new StandingStore(db),
    isEnabled: () => settingsStore.get(STANDING_ENABLED_KEY) === 'true',
    now: () => Date.now(),
    deviceId: () => remote.selfId() ?? '',
    folderExists: (cwd) => statSync(cwd, { throwIfNoEntry: false })?.isDirectory() === true,
    dropTree: (tree, branch) => dropRoundTree(roundGit, tree, branch),
    // The routes own the way into a session (`useHost`).
    addTree: notRouted, launch: notRouted, end: notRouted, tell: notRouted,
    say: (sessionId, text) => { runner.send(sessionId, text); },
    busy: (sessionId) => holdsWorking(sessionId),
    windowsLeft: (claudeDirId) => {
      const dir = limits.snapshot(true).dirs.find((d) => d.id === claudeDirId);
      if (!dir?.tracked) return null;
      return dir.windows.map((w) => ({ percent: 100 - w.percent, resetsAt: w.resetsAt === null ? null : Date.parse(w.resetsAt) }));
    },
    refreshLimits: (claudeDirId) => limits.refresh(claudeDirId),
    shims: {
      make: (sessionId, bounds) => makeShims(standingShimsRoot, sessionId, bounds),
      narrow: (dir, bounds) => writeBounds(dir, bounds),
      remove: (dir) => removeShims(dir),
      sweep: () => rmSync(standingShimsRoot, { recursive: true, force: true }),
    },
    orbital: { port: CONFIG.port, tokenPath: join(dataDir, API_TOKEN_FILE) },
    cannotRunOn: (claudeDirId) => {
      const dir = claudeDirs.list().find((d) => d.id === claudeDirId);
      if (!dir) return 'That profile does not exist.';
      return runner.providers.capabilitiesOf(dir.provider).standing ? null : `${runner.providers.nameOf(dir.provider)} cannot run a standing agent.`;
    },
    publish: (frame) => hub.publish(STANDING_TOPIC, { ...frame }),
    onError: (err, during, sessionId) => {
      errors.record({
        source: 'server', kind: 'api_request', ...(sessionId ? { sessionId } : {}),
        message: err instanceof Error ? err.message : String(err),
        detail: err instanceof Error ? (err.stack ?? null) : null,
        context: { while: during },
      });
    },
  });
  const harness: HarnessService = new HarnessService({
    db,
    isEnabled: () => settingsStore.get('harness_enabled') === 'true',
    hiddenProviders: () => hidden.providers(),
    cwdOf: (sessionId) =>
      db.select({ cwd: sessions.cwd }).from(sessions).where(eq(sessions.id, sessionId)).get()?.cwd,
    decisionPending: (sessionId): boolean => runner.pendingDecision(sessionId) !== null,
    backgroundWork: (sessionId) => holdsWorking(sessionId),
    isWaiting: (sessionId): boolean => runner.status(sessionId) === 'needs_input',
    send: (sessionId, text): string | null => runner.send(sessionId, text),
    // Both read the session's work, so both run under its directory (adr
    // helper-queries-run-under-the-sessions-account).
    askWatcher: (prompt, sessionId) =>
      askWatcher(overrides.titleQueryFn ?? query, prompt, { claudeExecutablePath: claudeCli.path, ...askedUnder(sessionId) }),
    canAskWatcher: (sessionId) => helperRefusal(sessionId) === null,
    askReviewer: (prompt, cwd, { model, abortController, sessionId }) =>
      askReviewer(overrides.titleQueryFn ?? query, prompt, {
        cwd, model, abortController, claudeExecutablePath: claudeCli.path, ...askedUnder(sessionId),
      }),
    // The reviewer's default: the model the session asked for, else the one that ran.
    modelOf: (sessionId) => {
      const row = db.select({ model: sessions.model, resolvedModel: sessions.resolvedModel })
        .from(sessions).where(eq(sessions.id, sessionId)).get();
      return row?.model ?? row?.resolvedModel ?? null;
    },
    runsOnClaude: (sessionId) => isClaudes({ provider: providerOf(sessionId) }),
    askToStart: async (sessionId, id, card, signal) => {
      const answer = await runner.askConsent(sessionId, { id, toolName: HARNESS_START_TOOL, ...card, ...(signal ? { signal } : {}) });
      return answer.allowed ? { allowed: true } : { allowed: false, byUser: answer.byUser === true, ...(answer.reason ? { message: answer.reason } : {}) };
    },
    // The user picks the model per draft (spec 2026-10-02-harness-redesign-design § Drafting model).
    // A template about no session: the default directory's account.
    askDrafter: async (prompt, model, sessionId) => {
      const own = sessionId ? askOwn(sessionId) : null;
      if (own) return own({ prompt, systemPrompt: DRAFT_SYSTEM_PROMPT });
      return askOnce(overrides.titleQueryFn ?? query, prompt, {
        systemPrompt: DRAFT_SYSTEM_PROMPT, model, claudeExecutablePath: claudeCli.path,
        env: envForDir(claudeDirs.defaultId()),
      });
    },
    publish: (sessionId, h) => {
      hub.publish(`session:${sessionId}`, { event: 'harness', harness: h });
      // A step ticked, the checklist done or gone: the armed alerts decide.
      // Their failure must not fail the tick or keep the session's republish back.
      try {
        alerts.harnessChanged(sessionId, h);
      } catch (err) {
        console.warn(`orbital: armed alerts could not follow the harness of ${sessionId}:`, err);
      }
      // A gate waiting or being reviewed is the session's state (spec
      // 2026-10-02-harness-redesign-design § 2): republish the session when it flips.
      // So is a harness attached or removed: it freezes the session's progress
      // list, or lets it go (spec 2026-11-09-progress-list-design).
      const gate = h ? gateOf(h) : null;
      const attached = h !== null;
      if ((harnessGates.get(sessionId) ?? null) !== gate || (harnessesAttached.get(sessionId) ?? false) !== attached) {
        if ((harnessesAttached.get(sessionId) ?? false) !== attached) recordProgressFreeze(sessionId, h);
        harnessGates.set(sessionId, gate);
        harnessesAttached.set(sessionId, attached);
        republish(sessionId);
      }
    },
    // Orbital's own messages, for a transcript open on the session; the file
    // read marks them the same way after any restart.
    publishMessage: (sessionId, message) =>
      hub.publish(`session:${sessionId}`, { event: 'harness_message', message }),
    onError: (sessionId, err, during) =>
      errors.record({
        source: 'server',
        kind: 'api_request',
        sessionId,
        message: err instanceof Error ? err.message : String(err),
        detail: err instanceof Error ? (err.stack ?? null) : null,
        context: { while: during },
      }),
  });

  // The walkthrough's narration, written by a one-shot query outside the
  // session and kept in SQLite (spec 2026-09-30-narrate-out-of-band-design).
  // Loading fails whatever the previous server left running.
  const narrator = new Narrator({
    db,
    queryFn: overrides.narrateQueryFn ?? query,
    claudeExecutablePath: claudeCli.path,
    envFor: envForHelper,
    askOwn,
    model: () => settingsStore.get('narrate_model'),
    onFinish: (sessionId) => hub.publish(`session:${sessionId}`, { event: 'walkthrough_narration' }),
    onError: (sessionId, err) =>
      errors.record({
        source: 'server',
        kind: 'api_request',
        sessionId,
        message: err instanceof Error ? err.message : String(err),
        detail: err instanceof Error ? (err.stack ?? null) : null,
        context: { while: 'narrating a walkthrough' },
      }),
  });
  narrator.load();

  /**
   * What a stopped process leaves behind — the user's End or Clear, the
   * sleep timer, or a CLI that exited on its own all arrive here, as the
   * Runner's release (`onOwnership` with `null`).
   *
   * The announcement is made here and not by the Runner, which cannot know
   * it: a stopped session reads `ended` only if a route stamped `ended_at`,
   * and `idle` otherwise (spec 2026-09-24-sessions-end-only-by-hand-design
   * § 1, § 2). By the time this runs the Runner no longer answers for the
   * session, so `statusOf` reads the row.
   */
  /**
   * A session's compaction failure stops being its current state: the next
   * turn started, or a compaction succeeded (spec
   * 2026-09-28-context-compaction-design § Failure). The rows stay — they
   * are the transcript's marks — and only `lastCompactionFailed` moves.
   * True when anything was cleared, so a caller republishes only then.
   */
  const clearCompactionFailure = (sessionId: string): boolean =>
    db.update(compactionFailures)
      .set({ clearedAt: Date.now() })
      .where(and(eq(compactionFailures.sessionId, sessionId), isNull(compactionFailures.clearedAt)))
      .run().changes > 0;

  const released = (sessionId: string) => {
    // Nothing is running in it any more — and nothing is left to observe the
    // `tool_result` that would otherwise retire its agents.
    subagents.drop(sessionId);
    // Same moment, same reasoning: nothing can join a new frame to this
    // session's buffers once its process is gone, so hanging onto them would
    // only be a leak.
    //
    // This says nothing about what any client is showing. A browser holds
    // `subagentPanel` in its own store, and neither a status change nor the
    // `remove` that may follow it necessarily moves `ui.selectedId`, which
    // is what the panel's close guard watches. Closing it is the client's job
    // (`applySessionsEvent`'s `remove` branch in `web/src/store/store.ts`); a
    // panel that outlives this drop refetches into a 404 and renders STREAM
    // LOST, which is the honest reading — the buffer really is gone by then.
    subagentTranscripts.drop(sessionId);
    // Its background tasks are not dropped — they are kept, ended — but
    // they died with the CLI process, so whatever was still running ends
    // now, without a status (spec 2026-09-28-background-tasks-design § 2
    // Ending). The republish below carries it.
    backgroundTasks.endAll(sessionId);
    // Recent tool calls are dropped — they are in-memory only and meant to
    // be live (spec 2026-10-01-map-themes-design § 5).
    recentTools.drop(sessionId);
    // One of the two moments a session's stats are written (spec
    // 2026-09-20-session-stats-design § Evaluation cadence). `liveStats`
    // is declared below, like `runner` in `publishCtx`.
    liveStats.end(sessionId);
    void keptStats.ended(sessionId);
    harness.forget(sessionId);
    // Both topics: the selected session's panel listens on `session:<id>`,
    // the map on `sessions`.
    const row = db.select(sessionColumns).from(sessions).where(eq(sessions.id, sessionId)).get() as
      | SessionRow
      | undefined;
    if (row) hub.publish(`session:${sessionId}`, { event: 'status', status: statusOf(publishCtx(), row) });
    republish(sessionId);
  };

  // MCP config changes run `claude mcp` itself, outside the SDK, so they need
  // an executable path even when the session CLI is the SDK's bundled one,
  // whose path `claudeCli` leaves null (spec
  // 2026-10-01-mcp-servers-in-the-session-design § Config).
  //
  // One per Claude directory, built on use: it holds nothing but the paths,
  // and reads and writes the directory's own `.claude.json` (spec
  // 2026-10-04-multiple-claude-directories-design § 4).
  const mcpCliPath = claudeCli.path ?? (claudeCli.source === 'bundled' ? sdkBundledCliPath() : null);
  const mcpFor = (claudeDirId: number): McpConfig => {
    return new McpConfig({
      cliPath: mcpCliPath,
      claudeJsonPath: claudeJsonPath(claudeDirs.claudesFor(claudeDirId)?.path ?? cliDefaultDir()),
      env: envForDir(claudeDirId),
    });
  };

  // Logging a profile in from Orbital (spec 2026-10-21-log-in-from-orbital-design):
  // with the executable the MCP routes use, under the profile's own login.
  // `claudeDirs` is declared below; nothing here calls it before then.
  const logins: LoginService = new LoginService({
    cliPath: mcpCliPath,
    // Another provider's directory has none here: its driver logs it in.
    dirPath: (claudeDirId) => {
      const dir = claudeDirs.get(claudeDirId);
      return dir && isClaudes(dir) ? dir.path : undefined;
    },
    otherAccount,
    accountChanged: (claudeDirId) => {
      runner.availability.forget();
      void limits.refresh(claudeDirId);
    },
    dirName: (claudeDirId) => claudeDirs.get(claudeDirId)?.name,
    accountEmail: (claudeDirId) => claudeDirs.accountOf(claudeDirId)?.email ?? null,
    publish: (login) => hub.publish(PROFILE_LOGINS_TOPIC, { event: 'login', login }),
    publishToSession: (sessionId, payload) => hub.publish(`session:${sessionId}`, payload),
    republish: (sessionId) => republish(sessionId),
    sessions: {
      title: (sessionId) =>
        db.select({ title: sessions.title }).from(sessions).where(eq(sessions.id, sessionId)).get()?.title ?? '',
      isEnded: (sessionId) => {
        const row = db.select({ endedAt: sessions.endedAt }).from(sessions).where(eq(sessions.id, sessionId)).get();
        return !row || row.endedAt !== null;
      },
      isLimitWaiting: (sessionId) => limits.isWaiting(sessionId),
    },
    // The limits' "Message sent on continue": one setting for both.
    continueText: () => continueTextOf(settingsStore.get(CONTINUE_TEXT_KEY)),
    // And its "Continue automatically after a limit reset": one switch for both.
    autoContinue: () => autoContinueOf(settingsStore.get(AUTO_CONTINUE_KEY)),
    onError: (err, during, sessionId) =>
      errors.record({
        source: 'server',
        kind: 'api_request',
        sessionId: sessionId ?? null,
        message: err instanceof Error ? err.message : String(err),
        detail: err instanceof Error ? (err.stack ?? null) : null,
        context: { while: during },
      }),
  });

  // Fork and handoff (spec 2026-11-29-fork-and-handoff-design).
  const forkStaging = new TranscriptStaging(join(dataDir, 'fork-in'));
  const toolServers = new ToolServers(CONFIG.port);
  const codex: CodexDriver = new CodexDriver({
    isOn: () => settingsStore.get(CODEX_ENABLED_KEY) === 'true',
    codexPath: () => settingsStore.get(CODEX_PATH_KEY),
    codexHome: (claudeDirId) => {
      const path = claudeDirs.profileOf(CODEX_PROVIDER, claudeDirId)?.path;
      // Codex makes its own directory where it is not there yet, and refuses to work in any other that is not.
      return path === codex.defaultProfilePath() ? undefined : path;
    },
    outputDir: join(dataDir, 'codex-output'),
    images,
  });
  const runner: Runner = new Runner({
    hub,
    issueToolServer: toolServers.issue,
    queryFn: overrides.queryFn,
    drivers: [codex, ...(overrides.drivers ?? [])],
    folderExists: overrides.folderExists,
    claudeExecutablePath: claudeCli.path,
    images,
    // A second route to a parked permission's verdict, never the only one:
    // with no editor running every decision is still answered from the
    // browser (spec 2026-09-23-ide-bridge-design § Talking back to the
    // editor).
    ide: ideApprovals(ide),
    subagentTranscripts,
    // Which `/mcp` rows are editable: read per call, the CLI rewrites it.
    mcpConfig: (cwd, sessionId) => mcpFor(dirOfSession(sessionId)).read(cwd),
    // Where a live row was written: the transcript's last `cwd`, the main
    // one's or the subagent's the frame came from.
    cwdOf: (sessionId, agentToolUseId) => {
      const row = rowOf(sessionId);
      if (!row) return null;
      if (agentToolUseId === null) return trees.currentCwd(row);
      const agent = subagents.all(sessionId).find((a) => a.toolUseId === agentToolUseId);
      return agent ? trees.agentCwd(row, agent) : null;
    },
    // Every start runs under its directory's login (spec
    // 2026-10-04-multiple-claude-directories-design § 3).
    envFor: envForDir,
    // And under its directory's `.mcp.json` decisions, with the same
    // directory standing in as `envForDir` has.
    claudeDirPath: (claudeDirId) => claudeDirs.claudesFor(claudeDirId)?.path,
    mcpjsonFingerprints: dbFingerprints(db),
    autoCompactSetting: () => settingsStore.get(AUTO_COMPACT_KEY),
    // Read per start, never captured: every switch and the text hold for a
    // session from its next spawn or revive (spec
    // 2026-09-30-session-instructions-design § 1). Default-on rows read
    // `!== 'false'` so an unknown key — an install from before the rows —
    // counts as on, exactly like a fresh database.
    //
    // The worktree is read from the session's working tree at every start,
    // resumes included, so nothing about it is stored (spec
    // 2026-11-02-work-in-a-worktree-design § What the session is told). A
    // session without a row yet is in the directory it starts in.
    appendix: ({ sessionId, provider, cwd, progressList }) => {
      const row = rowOf(sessionId);
      const crewLead = crew.appendixOf(sessionId);
      const appendix = composeAppendix({
        claudes: isClaudes({ provider }),
        questionTool: runner.providers.questionToolOf(provider),
        progressList: progress.instructs(sessionId, progressList),
        sessionNotes: notes.isEnabled(),
        tipsOn: settingsStore.get('session_instructions_tips') !== 'false',
        commentary: settingsStore.get('narrate_commentary') === 'true',
        customOn: settingsStore.get('session_instructions_custom') !== 'false',
        customText: settingsStore.get('session_instructions_custom_text'),
        worktree: worktreeContextOf(row ? trees.workingDir(row) : cwd),
      });
      return [appendix, crewLead].filter(Boolean).join('\n\n') || null;
    },
    onStatus: (sessionId, status) => {
      // A turn actually starting is what retires the interrupted mark — the
      // session has moved on from the turn the restart cut short. It hangs
      // off `onStatus` rather than `onOwnership`, which also reports the
      // claim a revive makes before any turn has run.
      if (status === 'working') {
        db.update(sessions).set({ interruptedAt: null }).where(eq(sessions.id, sessionId)).run();
        // The same edge retires a failed compaction as the session's state.
        if (clearCompactionFailure(sessionId)) republish(sessionId);
      }
      const statusRow = crew.isEnabled() ? rowOf(sessionId) : undefined;
      // A lead shows how its whole crew stands.
      hub.publish('sessions', { event: 'status', sessionId, ...crew.statusFrame(statusRow, status) });
      crew.settled(sessionId);
      followDelivery(sessionId);
      // A setup's queue waiting for the first turn to end looks again at every edge.
      setups.settled(sessionId);
      pendingMoves.settled(sessionId);
    },
    // The claim that survives a kill: written on every change, cleared only
    // when the process stops. A `tsx watch` restart never reaches the clear,
    // which is how the next boot recognises a session that was cut off
    // (spec 2026-09-21-session-autoheal-design).
    onOwnership: (sessionId, status) => {
      db.update(sessions).set({ runnerStatus: status }).where(eq(sessions.id, sessionId)).run();
      if (status === null) {
        delivery.unfollow(sessionId);
        released(sessionId);
        crew.startedWithTools(sessionId, false);
        crew.exited(sessionId);
        standing.stopped(sessionId, 'Its agent stopped');
        setups.settled(sessionId);
        pendingMoves.settled(sessionId);
      }
      // The session's live feed changes hands with its owner: the Runner's
      // stream while it holds the session, a transcript tail while it does
      // not (adr: the-tail-yields-to-the-runner). `startTail`/`stopTail` are
      // declared below, like `liveStats`.
      const topic = `session:${sessionId}`;
      if (status !== null) stopTail(topic);
      else if (hub.subscriberCount(topic) > 0) startTail(topic);
    },
    onTurnUsage: (modelUsage) => recordContextWindows(settingsStore, modelUsage),
    contextWindows,
    // Told once a turn is over and all of it can be read.
    onUsage: (sessionId) => { void keptStats.turnEnded(sessionId); },
    // How full the session's context is, stored on the row and republished on
    // the `sessions` topic — the map subscribes to `session:<id>` only for the
    // selected session, so a map-wide indicator has to ride the `ApiSession`
    // snapshot (spec `context-fill-arc`). Same `republish` path as the
    // resolved model and the subagents, for the same reason: one publisher.
    //
    // An update that lands before `POST /api/sessions` has inserted the row is
    // a no-op, and `republish` finds nothing to send; the next turn's result
    // writes the number anyway.
    onContextUsed: (sessionId, usedTokens, compactWindow) => {
      db.update(sessions)
        .set({ contextUsedTokens: usedTokens, ...(compactWindow !== undefined ? { compactWindow } : {}) })
        .where(eq(sessions.id, sessionId))
        .run();
      republish(sessionId);
    },
    // Records the model the CLI actually started on, then republishes so every
    // surface shows it. Reuses `republish` rather than building the REST shape
    // by hand: the subagent work widened that shape past `{ db, registry, runner }`,
    // and one publisher means one place to keep correct.
    onInit: (sessionId, model) => {
      if (!model) return;
      db.update(sessions).set({ resolvedModel: model }).where(eq(sessions.id, sessionId)).run();
      republish(sessionId);
    },
    onProviderSession: (sessionId, providerSessionId) => {
      db.update(sessions).set({ providerSessionId }).where(eq(sessions.id, sessionId)).run();
    },
    // The one feeder. The SDK reports a task's start and end as `system`
    // messages; the tool blocks cannot, because `Agent` runs in the
    // background and its tool_result comes back at launch
    // (adr: subagent-liveness-from-sdk-task-events).
    // Both stores read every event and each keeps its own `task_type`s; the
    // background task tracker also needs the call that launched a task, which
    // only the runner saw.
    onTaskEvent: (sessionId, msg) => {
      const agentsChanged = subagents.feedTask(sessionId, msg);
      const tasksChanged = backgroundTasks.feedTask(sessionId, msg, (toolUseId) =>
        runner.launchingCall(sessionId, toolUseId),
      );
      if (agentsChanged || tasksChanged) republish(sessionId);
      // A notification can name the output file for the first time; a view
      // already open on the task starts following it then.
      if (msg.subtype === 'task_notification') startFollower(`task-output:${sessionId}:${msg.task_id}`);
    },
    // Record tool calls for the recent-tools list. Fed from tool_use blocks
    // in the main loop (not subagent frames, only the session's own).
    onToolUse: (sessionId, toolName, toolInput, at, action) => {
      recentTools.record(sessionId, toolName, toolInput, at, action);
      republish(sessionId);
    },
    // The same stores, read back: a session whose turn ended with agents or
    // background tasks still running is working, not waiting for the human
    // (fix: `a-turn-that-launched-an-agent-reads-as-needs-input`; spec
    // 2026-09-28-background-tasks-design § 2 "Working while a task runs").
    // The harness's checklist tools, `browser_screenshot`, and a progress
    // list's `progress_write`, `show_view` and the note tools, each for as
    // long as its feature is on.
    // A crew's member has the crew's tools and nothing else of Orbital's.
    sessionTools: (sessionId, { progressList, provider, cwd }) => {
      const member = memberTools(crew, sessionId) ?? roundTools(standing, sessionId);
      if (member) return member;
      const leads = leadTools(crew, sessionId, runner.providers.capabilitiesOf(provider).crew);
      crew.startedWithTools(sessionId, leads !== undefined);
      return mergeSessionTools(
        harness.tools(sessionId, cwd, runner.providers.capabilitiesOf(provider).helperQueries), browserSessionTools(browser), progress.sessionTools(sessionId, progressList),
        views.sessionTools(sessionId), notes.sessionTools(sessionId), alerts.sessionTools(sessionId), leads,
        settingsStore.get(STANDING_ENABLED_KEY) === 'true' && runner.providers.capabilitiesOf(provider).standing
          ? proposeTools(standing, sessionId, { cwd: mainFolderOf(cwd), claudeDirId: dirOfSession(sessionId) }) : undefined,
      );
    },
    // The step commits the harness asks for, while commit-per-step is on.
    autoAllow: (sessionId, toolName, input) => harness.allowsWithoutAsking(sessionId, toolName, input),
    hasLiveBackgroundWork: (sessionId) => holdsWorking(sessionId),
    keepsAwake: (sessionId) => backgroundTasks.kept(sessionId).length > 0,
    // A launch's tool_result named the output file after its task started:
    // the task gains `hasOutput`, and a view already open on it can follow.
    onTaskOutputPath: (sessionId, toolUseId, path) => {
      if (!backgroundTasks.setOutputPath(sessionId, toolUseId, path)) return;
      const taskId = backgroundTasks.taskIdForToolUse(sessionId, toolUseId);
      if (taskId) startFollower(`task-output:${sessionId}:${taskId}`);
      republish(sessionId);
    },
    // Both edges of the main loop's turn. `status === 'needs_input'` no
    // longer means "a turn just ended" now that a turn can end into
    // `working`; and the republish is what carries `awaitingSubagents` to the
    // map, since neither edge necessarily moves the status at all.
    onTurnBoundary: (sessionId, ended) => {
      if (ended) {
        harness.onTurnEnd(sessionId);
        crew.settled(sessionId, true);
        standing.turnEnded(sessionId);
        setups.settled(sessionId);
        pendingMoves.settled(sessionId);
      }
      // A turn the CLI started by itself is a next turn too, and it moves no
      // status for `onStatus` above to see. Any next turn, the user's or
      // not, also takes the session off a login's continuation list.
      else {
        clearCompactionFailure(sessionId);
        logins.forget(sessionId);
        crew.turnStarted(sessionId);
      }
      republish(sessionId);
    },
    // Both edges of a parked question, for the map: `pendingDecision` rides
    // the snapshot, and it is what separates NEEDS INPUT from DONE.
    onDecision: (sessionId) => {
      followDelivery(sessionId);
      republish(sessionId);
      crew.settled(sessionId);
      setups.settled(sessionId);
      pendingMoves.settled(sessionId);
    },
    // Usage limits: every event reads the limits again, a turn ended on the
    // limit may become a wait, and a waiting session settles to `idle`.
    onRateLimit: (sessionId, usage) => limits.rateLimitEvent(sessionId, usage),
    onLimitHit: (sessionId, rejected, turnError) => {
      if (!standing.isRound(sessionId)) return limits.limitHit(sessionId, rejected, turnError);
      // A round does not wait for the reset: it is over, and the next one comes after it.
      standing.stopped(sessionId, 'The limit was reached');
      return limits.refresh(dirOfSession(sessionId));
    },
    isLimitWaiting: (sessionId) => limits.isWaiting(sessionId),
    // A lost login: the session's latest main turn decides whether it waits
    // on its profile's login, and continues once it is back (spec
    // 2026-10-21-log-in-from-orbital-design § 3).
    onTurnEnd: (sessionId, info) => logins.turnEnded(sessionId, dirOfSession(sessionId), info),
    accountEmailOf: (claudeDirId) => claudeDirs.accountOf(claudeDirId)?.email ?? null,
    // An approved plan left plan mode. Stored on the row, so the panel's mode
    // readout stops claiming the session is read-only and a revive resumes it
    // in the mode it was actually running in — not the one it was launched in
    // (spec 2026-09-23-permission-and-plan-decisions-design).
    onPermissionMode: (sessionId, mode) => {
      db.update(sessions).set({ permissionMode: mode }).where(eq(sessions.id, sessionId)).run();
      republish(sessionId);
      crew.modeChanged(sessionId).catch((err: unknown) => console.warn('orbital: a crew did not take its lead\'s mode:', err));
    },
    // How long each permission prompt waited on the user, for the stats
    // (ADR `permission-waits-are-measured-by-the-runner-only`). No recompute
    // from here: the transcript line that closes the tool follows the answer
    // and re-indexes the session, reading this row.
    onPermissionWait: (sessionId, wait) => recordPermissionWait(db, sessionId, wait),
    // What the session said, for the harness, in the shape the transcript
    // already converts to.
    onEntries: (sessionId, entries) => {
      const said = entriesToMessages(entries);
      harness.feed(sessionId, said);
      crew.feed(sessionId, said);
    },
    // A session that dies on its own used to say nothing at all: the Runner
    // logged to the server's terminal and `finish()` greyed the planet out,
    // so a crashed launch and a finished conversation looked identical from
    // the browser. Recording it here is what puts the real reason somewhere
    // the UI can read — and, because it is a row, somewhere that survives a
    // reload. The session's own settings ride along in `context`, since "what
    // was it trying to run" is the first question a failed launch raises.
    // What the session was trying to run is taken from the Runner's own
    // record of the attempt, not from the sessions row: `POST /api/sessions`
    // inserts that row only after `start()` has returned, and a spawn that
    // fails is exactly the case where the two can race. The row is read only
    // to fill in what the attempt does not carry.
    readContextUsed: (sessionId) =>
      db.select({ used: sessions.contextUsedTokens }).from(sessions).where(eq(sessions.id, sessionId)).get()
        ?.used ?? null,
    // A compaction's edges (spec 2026-09-28-context-compaction-design). The
    // live state rides the snapshot, so every edge republishes; a failure is
    // also persisted — the CLI writes nothing about it into the transcript —
    // and logged, so it can be read with the session closed.
    onCompaction: (sessionId, event) => {
      if (event.type === 'succeeded') clearCompactionFailure(sessionId);
      if (event.type === 'failed') {
        const { failure } = event;
        db.insert(compactionFailures).values({
          id: failure.id, sessionId, at: failure.at, error: failure.error,
          preTokens: failure.preTokens, trigger: failure.trigger, durationMs: failure.durationMs,
        }).run();
        const row = db
          .select({ cwd: sessions.cwd, model: sessions.model, resolvedModel: sessions.resolvedModel })
          .from(sessions).where(eq(sessions.id, sessionId)).get();
        errors.record({
          source: 'server',
          kind: 'compaction_failed',
          sessionId,
          message: failure.error ? `Compaction failed: ${failure.error}` : 'Compaction failed (no reason given)',
          context: {
            trigger: failure.trigger,
            preTokens: failure.preTokens,
            durationMs: failure.durationMs,
            model: row?.resolvedModel ?? row?.model ?? null,
            cwd: row?.cwd ?? null,
          },
        });
      }
      republish(sessionId);
    },
    onError: (sessionId, err, attempt) => {
      const row = db
        .select({
          cwd: sessions.cwd,
          permissionMode: sessions.permissionMode,
          model: sessions.model,
        })
        .from(sessions)
        .where(eq(sessions.id, sessionId))
        .get();
      const context = attempt
        ? { cwd: attempt.cwd, permissionMode: attempt.permissionMode, model: attempt.model }
        : row
          ? { cwd: row.cwd, permissionMode: row.permissionMode, model: row.model }
          : null;
      errors.record({
        source: 'server',
        kind: 'session_failed',
        sessionId,
        message: err instanceof Error ? err.message : String(err),
        detail: err instanceof Error ? (err.stack ?? null) : null,
        context,
      });
    },
    getDeviceName: (id: string) => remote.status().group.members.find((m) => m.id === id)?.name ?? null,
    labsOn: (key: string) => settingsStore.get(key) === 'true',
  });

  // Before `federation` is built, no other device's session is known.
  let memberProviderOf: (sessionId: string) => string | null = () => null;
  const hidden: HiddenSessions = new HiddenSessions(db, runner.providers, (id) => memberProviderOf(id));
  /** The session a frame of the `sessions` topic is about. */
  const frameSession = (payload: Record<string, unknown>): string | null => {
    const id = (payload.session as { id?: unknown } | undefined)?.id ?? payload.sessionId;
    return typeof id === 'string' ? id : null;
  };
  /** A round of a standing agent is read from its agent, and told of nowhere else. */
  const ofRound = (payload: Record<string, unknown>): boolean =>
    isHiddenPurpose((payload.session as { purpose?: unknown } | undefined)?.purpose) || standing.isRound(frameSession(payload) ?? '');
  // A crew's members are read from their lead, so what is told of one is told of the lead.
  hub.withholds = (topic, payload) => hidden.withholds(topic, payload)
    || (topic === 'sessions' && payload.event !== 'remove' && (crew.hides(frameSession(payload) ?? '') || ofRound(payload)));
  hub.onPublish((topic, payload) => {
    if (topic !== 'sessions') return;
    const id = frameSession(payload);
    const lead = id === null || !crew.isEnabled() ? null : crew.leadOf(id);
    if (id === null || lead === null) return;
    crew.memberTold(lead, id, payload);
    const setup = (payload.session as { setup?: { phase?: string; message?: string | null } } | undefined)?.setup;
    if (setup?.phase === 'failed') crew.setupFailed(id, setup.message ?? null);
  });
  const crewSwitched = (): void => {
    const { members, leads } = crew.switched();
    for (const id of members) {
      if (crew.isEnabled()) hub.publish('sessions', { event: 'remove', sessionId: id });
      else republish(id);
    }
    for (const id of leads) republish(id);
    crew.refit().catch((err: unknown) => console.warn('orbital: a crew did not stop when Crew was switched:', err));
  };
  errors.isHidden = (sessionId) => hidden.has(sessionId);
  limits.isHidden = (sessionId) => hidden.has(sessionId);

  /** The profile everybody has of a provider that is switched on; one never switched on leaves no trace. */
  const seedProfiles = (): void => {
    for (const driver of runner.providers.list()) {
      if (driver.defaultProfilePath && (driver.off?.() ?? null) === null) claudeDirs.seedProfile(driver.id, driver.defaultProfilePath());
    }
  };

  /**
   * A provider was switched on or off, or runs another executable now. The
   * sessions of one switched off leave every client and go on; switched on
   * again, they come back as they stand by then.
   */
  const providersChanged = (): void => {
    runner.availability.forget();
    for (const driver of runner.providers.list()) driver.dispose?.();
    const unread = errors.unseen();
    const changed = hidden.refresh();
    seedProfiles();
    claudeDirs.offeredChanged();
    if (changed.hidden.length > 0 || changed.shown.length > 0) {
      if (errors.unseen() !== unread) errors.hiddenChanged();
      limits.dirsChanged();
      // Another device's plans of the provider come and go with it.
      limits.membersChanged();
    }
    for (const provider of changed.hidden) {
      for (const { id } of db.select({ id: sessions.id }).from(sessions).where(eq(sessions.provider, provider)).all()) {
        hub.publish('sessions', { event: 'remove', sessionId: id });
      }
      federation.providerShown(provider, false);
    }
    for (const provider of changed.shown) {
      const back = db.select(sessionColumns).from(sessions).where(eq(sessions.provider, provider))
        .orderBy(sql`${sessions.endedAt} IS NOT NULL`, desc(sessions.lastAt)).limit(SESSIONS_BACK_MAX).all() as SessionRow[];
      const ctx = shapingMany(publishCtx());
      for (const row of back) if (claudeDirs.shows(provider, row.claude_dir_id)) hub.publish('sessions', { event: 'upsert', session: toApiSession(ctx, row) });
      federation.providerShown(provider, true);
    }
    if (changed.shown.length > 0) {
      void keptStats.fill();
      limits.shownAgain();
      alerts.shownAgain((sessionId) => changed.shown.includes(rowOf(sessionId)?.provider ?? ''));
    }
  };

  /** Whether a provider keeps its sessions' conversations itself: there is no transcript file to read. */
  const keepsHistory = (provider: string): boolean => runner.providers.historyOf(provider) !== null;

  // Transcript path for a session, once the indexer knows which project
  // directory it belongs to. Null until then, and for one that has none.
  // It sits under the session's own Claude directory; one no longer
  // configured reads as the default's, where its file will not be.
  const transcriptPath = (id: string, projectDir: string, claudeDirId: number): string => {
    const dir = claudeDirs.get(claudeDirId) ?? claudeDirs.get(claudeDirs.defaultId());
    return join(dir?.path ?? cliDefaultDir(), 'projects', projectDir, `${id}.jsonl`);
  };
  const transcriptPathOf = (id: string): string | null => {
    const row = db
      .select({ project_dir: sessions.projectDir, claude_dir_id: sessions.claudeDirId, provider: sessions.provider })
      .from(sessions)
      .where(eq(sessions.id, id))
      .get();
    return row && !keepsHistory(row.provider) ? transcriptPath(id, row.project_dir, row.claude_dir_id) : null;
  };

  // The progress lists of the sessions started with one (spec
  // 2026-11-09-progress-list-design), read from their transcripts and kept
  // up to date by the calls the tool accepts. The branch they follow is the
  // one the messages route presents, a rewind's cut included.
  const progressRewinds = new RewindStore(db);
  const progress = new ProgressService({
    isEnabled: () => settingsStore.get(PROGRESS_LIST_ENABLED_KEY) === 'true',
    frozenAt: (sessionId) =>
      db.select({ at: sessions.progressFrozenAt }).from(sessions).where(eq(sessions.id, sessionId)).get()?.at ?? null,
    transcriptPathOf,
    rewindCut: (sessionId) => progressRewinds.cutTarget(sessionId),
    onChange: (sessionId) => republish(sessionId),
  });

  // Session notes (spec 2026-12-12-session-notes-design): the note tools
  // while Labs has them on, and their rows. A change reaches every client:
  // the session's shape carries the count, and `session:<id>` tells an open
  // panel to read the notes again.
  const notes = new NotesService({
    db,
    isEnabled: () => settingsStore.get(SESSION_NOTES_ENABLED_KEY) === 'true',
    onChange: (sessionId) => {
      republish(sessionId);
      hub.publish(`session:${sessionId}`, { event: NOTES_EVENT });
    },
    recordError: (sessionId, err) => errors.record({
      source: 'server',
      kind: 'notes_publish_failed',
      sessionId,
      message: `A note was saved, but telling the clients failed: ${err instanceof Error ? err.message : String(err)}`,
      detail: err instanceof Error ? (err.stack ?? null) : null,
    }),
  });

  // Armed alerts (spec 2026-12-21-armed-alert-design): the one decider of
  // when an armed moment came. It folds the `sessions` and `errors` frames
  // the clients get (the same settling rule as their notifications) and
  // every change the harness publishes. A ring goes out on the `sessions`
  // topic, which reaches the desktop shell, the web app and connected
  // phones; `alerts.onFired` is where waking a phone that is not connected
  // hooks in.
  const alerts = new AlertsService({
    db,
    isEnabled: () => settingsStore.get(ARMED_ALERTS_ENABLED_KEY) === 'true',
    isHidden: (sessionId) => hidden.has(sessionId),
    session: (sessionId) => {
      const row = rowOf(sessionId);
      if (!row) return null;
      const ctx = publishCtx();
      return {
        name: row.title?.trim() || basename(row.cwd) || 'Session',
        source: sourceOf(ctx, row),
        status: statusOf(ctx, row),
        lastAt: row.last_at,
      };
    },
    harness: { get: (sessionId) => harness.get(sessionId), removed: (sessionId) => harness.removed(sessionId) },
    onChange: (sessionId) => republish(sessionId),
    publishFired: (alert) => hub.publish('sessions', { event: ALERT_EVENT, sessionId: alert.sessionId, alert }),
    publishRow: (sessionId, message) => hub.publish(`session:${sessionId}`, { event: 'message', message }),
  });
  alerts.holdUntilRecovered();
  hub.onPublish((topic, payload) => {
    if ((topic === 'sessions' && !crew.hides(frameSession(payload) ?? '') && !ofRound(payload)) || topic === 'errors') alerts.feed({ topic, ...payload });
  });

  // Generated views (spec 2026-11-18-generated-views-design): the `show_view`
  // tool while Labs has it on, its files under the data directory, and the
  // payload a client draws a view from.
  const views: ViewsService = new ViewsService({
    isEnabled: () => settingsStore.get(VIEWS_ENABLED_KEY) === 'true',
    dataDir,
    cwdOf: (sessionId) => workingDirOf(sessionId) ?? null,
    // The directory it was started in, when it has moved to a worktree since.
    projectDirsOf: (sessionId) => {
      const cwd = rowOf(sessionId)?.cwd;
      return cwd ? [cwd] : [];
    },
    runner: () => runner,
  });

  /**
   * Settings → General → "Delete sessions older than" (spec
   * 2026-09-21-settings-sections-design § 4). Runs at boot and again whenever
   * the setting changes, so the confirmation the dialog shows is honoured
   * immediately rather than at the next restart.
   *
   * Order matters here: the sweep must run BEFORE `indexProjects`, because
   * the sweep is what writes the tombstones the indexer then obeys. Run the
   * other way round on a cold start, the scan would index everything first
   * and the sweep would delete rows it had just created — the same answer,
   * but after parsing every transcript on the machine for nothing.
   */
  function runRetentionSweep(): string[] {
    const now = Date.now();
    const cutoff = retentionCutoff(parseRetentionDays(settingsStore.get(RETENTION_KEY)), now);
    const swept = sweepSessions(db, cutoff, now);
    if (swept.length > 0) crew.forgetDeleted();
    // Their views' scripts and data copies go with them. One that cannot be
    // removed is logged and left: the sweep itself never fails for it.
    removeViewFiles(dataDir, swept, (sessionId, err) => {
      errors.record({
        source: 'server',
        kind: 'view_files_failed',
        message: `A swept session's view files could not be removed: ${err instanceof Error ? err.message : String(err)}`,
        detail: err instanceof Error ? (err.stack ?? null) : null,
        sessionId,
      });
    });
    views.forget(swept);
    codex.forget(swept);
    // Their setup rows went with them; a queue still being handed over stops.
    setups.forget(swept);
    for (const id of swept) hub.publish('sessions', { event: 'remove', sessionId: id });
    return swept;
  }

  // Every rewrite of a session's rollup is announced on that session's own
  // topic, whichever cadence wrote it. The payload is the id alone: what
  // changed is a row in the database, and the client re-reads
  // `GET /api/stats/sessions/:id` for the numbers (ADR
  // `the-stats-row-reads-when-the-stats-are-written`).
  //
  // `hub.publish` is a no-op for a topic nobody is on, so a session no window
  // has open costs one map lookup per write.
  const statsWritten = (sessionId: string) =>
    hub.publish(`session:${sessionId}`, { event: 'stats', sessionId });

  // Keeps a running session's stored rollup fresh between index passes: it
  // counts turns off what the tail reads and reparses on the cadence, and
  // writes a final rollup when a session ends.
  const liveStats = new LiveSessionStats({ db, transcriptPathOf, onStats: statsWritten });
  const conversations = new ProviderConversations(conversationSources(db, runner.providers));
  // The same for the sessions whose provider keeps the conversation.
  const keptStats: KeptSessionStats = new KeptSessionStats({
    db, onStats: statsWritten,
    keeps: (id) => conversations.keeps(id),
    read: (id) => conversations.kept(id, { uncut: true }),
    // Orbital counts the messages it sends itself; those of a terminal's session only the conversation has.
    onRead: (id, rows) => {
      const messageCount = rows.filter(({ role }) => role === 'user' || role === 'assistant').length;
      db.update(sessions).set({ messageCount }).where(and(eq(sessions.id, id), eq(sessions.source, 'terminal'))).run();
    },
    providers: () => runner.providers.list().filter((driver) => driver.history && (driver.off?.() ?? null) === null).map(({ id }) => id),
  });
  void keptStats.fill();

  // The live feed for a session the Runner does not own: a transcript tail
  // per subscribed `session:<id>` topic, publishing whatever a CLI appends to
  // the file. A session the Runner owns publishes off the SDK stream instead,
  // so a tail runs exactly while the topic has a subscriber AND nobody in
  // this process owns the session. Both edges hand over — the Runner
  // claiming a session (a launch or a revive) stops its tail, and the
  // Runner releasing one (its process stopping) starts a tail for whoever is
  // still watching (adr: the-tail-yields-to-the-runner).
  const tails = new Map<string, TranscriptTail>();
  const stopTail = (topic: string) => {
    tails.get(topic)?.stop();
    tails.delete(topic);
  };
  const startTail = (topic: string) => {
    if (!topic.startsWith('session:') || tails.has(topic)) return;
    const id = topic.slice('session:'.length);
    // The Runner lets go of a session before it announces the release, so on
    // that edge this already reads `undefined`.
    if (runner.status(id) !== undefined) return; // web sessions publish directly
    const transcriptPath = transcriptPathOf(id);
    if (!transcriptPath) return;
    const tail = new TranscriptTail(transcriptPath);
    // A cancelled Stop hook and the interrupt marker after it can land in two reads.
    const cancelledStopHooks = new Set<string>();
    tail.on('entries', (entries) => {
      liveStats.feed(id, entries);
      // Extract and record tool_use blocks from terminal sessions
      const now = Date.now();
      for (const entry of entries) {
        if (entry.type === 'assistant' && Array.isArray(entry.message?.content)) {
          for (const block of entry.message.content) {
            if (block && typeof block === 'object' && (block as Record<string, unknown>).type === 'tool_use') {
              const toolBlock = block as Record<string, unknown>;
              const toolName = toolBlock.name;
              const toolInput = toolBlock.input;
              if (typeof toolName === 'string') {
                recentTools.record(id, toolName, toolInput, now);
              }
            }
          }
        }
      }
      for (const msg of entriesToMessages(entries, images, cancelledStopHooks)) {
        hub.publish(topic, { event: 'message', message: msg });
      }
    });
    // The branch changed under what the client holds — a rewind done in the
    // terminal, or an interrupt's dangling call dropped. Nothing to append:
    // the client reads the transcript again (spec 2026-09-29-rewind-design §
    // Reading the live branch).
    tail.on('reset', () => hub.publish(topic, { event: 'transcript_reset' }));
    // Start at EOF, not byte 0: history is served over REST, and the first WS
    // subscriber replaying the entire transcript on every (re)subscribe is
    // both wasteful and duplicative of what GET /api/sessions/:id/messages
    // already returned. TranscriptTail holds back a trailing partial line, so
    // starting exactly at the current size is safe even mid-write.
    //
    // No subagent reading happens here. Scanning the transcript would cost a
    // multi-megabyte parse per session opened to answer "none running", which
    // is the only answer a transcript can give.
    let from = 0;
    try {
      from = statSync(transcriptPath).size;
    } catch {
      /* file doesn't exist yet; start at 0 */
    }
    tail.start(from);
    tails.set(topic, tail);
  };
  // A background task's output, followed while a view has it open: topic
  // `task-output:<sessionId>:<taskId>`, one file watched per topic and none
  // while nobody looks (spec 2026-09-28-background-tasks-design § 4
  // Following). Only the path the store recorded for the task is ever
  // opened. A task whose path is not known yet starts following once it is
  // (`onTaskOutputPath` above).
  const followers = new Map<string, OutputFollower>();
  const TASK_OUTPUT_PREFIX = 'task-output:';
  const stopFollower = (topic: string) => {
    followers.get(topic)?.stop();
    followers.delete(topic);
  };
  function startFollower(topic: string): void {
    if (!topic.startsWith(TASK_OUTPUT_PREFIX) || followers.has(topic)) return;
    if (hub.subscriberCount(topic) === 0) return;
    // Session ids are UUIDs, so the first colon ends the session id and the
    // task id is whatever follows it.
    const rest = topic.slice(TASK_OUTPUT_PREFIX.length);
    const colon = rest.indexOf(':');
    if (colon <= 0) return;
    const path = backgroundTasks.outputPath(rest.slice(0, colon), rest.slice(colon + 1));
    if (!path) return;
    const follower = new OutputFollower(
      path,
      (offset, text) => hub.publish(topic, { event: 'output', offset, text }),
      () => {
        hub.publish(topic, { event: 'gone' });
        followers.delete(topic);
      },
    );
    followers.set(topic, follower);
    follower.start();
  }

  // The probe reads on its interval only while a window of this device has
  // the limits open. A member watching them is no such window: it gets every
  // read that happens here anyway (the background reading, a session's
  // events, its own `GET`'s read of an old answer), and would otherwise keep
  // this device probing for as long as it is up.
  hub.onFirstLocalSubscriber((topic) => {
    if (topic === LIMITS_TOPIC) limits.watch();
  });
  hub.onLastLocalSubscriber((topic) => {
    if (topic === LIMITS_TOPIC) limits.unwatch();
  });
  hub.onFirstSubscriber((topic) => {
    startTail(topic);
    startFollower(topic);
    // An ended session nobody had open was skipped by `republishCwds`, so its
    // branch and editor selection may be stale in the browser by now.
    if (topic.startsWith('session:')) {
      const id = topic.slice('session:'.length);
      // Someone is looking at this working tree now; its branch status is
      // read and kept fresh until nobody is. A browser-minted id has no row
      // yet — `POST /api/sessions` starts the watch for that one.
      const cwd = workingDirOf(id);
      if (cwd !== undefined) branchStatus.watchSession(id, cwd);
      republish(id);
    }
  });
  hub.onLastUnsubscriber((topic) => {
    stopTail(topic);
    stopFollower(topic);
    if (topic.startsWith('session:')) {
      const id = topic.slice('session:'.length);
      liveStats.drop(id);
      branchStatus.unwatchSession(id);
    }
  });

  // Initial index + re-index on transcript changes (debounced).
  //
  // The first pass reparses every transcript (+ its subagent files) to backfill
  // the stats index, which on a large ~/.claude takes tens of seconds. It waits
  // until the server is ready — every plugin loaded, so `app.listen` binds
  // right after — and then runs in slices that yield to the event loop, so the
  // server answers while it works. Run any earlier and synchronously, it held
  // the event loop while `@fastify/static` was still loading, and Fastify
  // failed the boot on its plugin timeout (fix
  // the-first-index-pass-timed-out-the-static-plugin). Announced
  // so `npm run dev` says what the busy start is.
  //
  // Every index write goes through one queue, in order: the boot passes, the
  // default directory's first, then each watcher batch. A batch that arrives
  // during the backfill therefore runs after it, as it did when the pass held
  // the loop, and a session is still owned by the first directory that
  // indexed it. Stopping a directory aborts its pass at the next slice and
  // drops its queued batches, so nothing runs against a torn-down db.
  //
  // The retention sweep still runs synchronously first: it writes the
  // tombstones the deferred index pass obeys (spec
  // 2026-09-21-settings-sections-design § 4), so deferring the index cannot let
  // the scan re-create rows the sweep just removed.
  runRetentionSweep();
  console.log('orbital: backfilling the session-stats index (first pass, may take a while on a large ~/.claude)…');
  const indexFullPass = overrides.indexProjectsSliced ?? indexProjectsSliced;
  let serverReady!: () => void;
  let indexQueue: Promise<void> = new Promise<void>((resolve) => (serverReady = resolve));
  const enqueueIndex = (job: () => unknown) => {
    indexQueue = indexQueue.then(job).then(
      () => undefined,
      (err) => console.warn('orbital: indexing failed:', err),
    );
  };

  /**
   * A transcript skipped because another Claude directory owns its session
   * id — recorded once per directory, not per file, and never announced (adr
   * a-session-belongs-to-the-first-directory-that-indexed-it).
   */
  const collisionsRecorded = new Set<number>();
  const recordCollision = (dir: ClaudeDir, sessionId: string, ownerId: number) => {
    if (collisionsRecorded.has(dir.id)) return;
    collisionsRecorded.add(dir.id);
    errors.record({
      source: 'server',
      kind: 'session_id_collision',
      sessionId: null,
      message: `Skipped sessions in ${dir.name} that another Claude directory already shows`,
      context: { claudeDir: dir.path, ownerClaudeDirId: ownerId, firstSessionId: sessionId },
    });
  };

  /**
   * Everything one Claude directory runs (spec
   * 2026-10-04-multiple-claude-directories-design § 2): its transcripts
   * indexed and watched, its live CLI registry, its editor locks, and its
   * model catalog. The limits read every configured directory on their own.
   */
  const startClaudeDir = (dir: ClaudeDir): RouteClaudeDirContext => {
    const projectsDir = join(dir.path, 'projects');
    const owner: IndexOwner = {
      id: dir.id,
      isConfigured: (id) => claudeDirs.has(id),
      onCollision: (sessionId, ownerId) => recordCollision(dir, sessionId, ownerId),
    };
    // Queued like the boot pass; contexts start in order, the default's
    // first, so its pass runs first and its sessions are its own.
    const stopped = new AbortController();
    enqueueIndex(() => indexFullPass(db, projectsDir, statsWritten, owner, stopped.signal));
    // After boot, an event indexes the transcripts it named, not the tree: the
    // full pass stats every transcript on the machine, and a working session
    // writes several times a second.
    const projectsWatcher = watchProjects(
      projectsDir,
      (batch) => enqueueIndex(async () => {
        if (stopped.signal.aborted) return;
        const pass = batch.all
          ? await indexFullPass(db, projectsDir, statsWritten, owner, stopped.signal)
          : indexPaths(db, projectsDir, batch.paths, statsWritten, owner);
        if (pass === null) return;
        // A typed /context became the session's kept report: its read-out can open it now.
        for (const id of pass.reports) republish(id);
        // The same writes are what the line-change count follows: a tool that
        // edited files, a turn that ended. Hooked here, where transcripts are
        // read — Orbital's own sessions and the terminal's alike — and not in
        // `publishSession`, which the store's own change republishes through and
        // would feed back into a recount.
        const ids = batchSessionIds(batch);
        // A rewind's new branch landing moves the progress list it follows.
        progress.transcriptsWritten(ids);
        if (ids === null) {
          branchStatus.transcriptActivityAnywhere();
          republishMoved(trees.shapedSessions());
        } else if (ids.length > 0) {
          const rows = db.select(sessionColumns).from(sessions).where(inArray(sessions.id, ids)).all() as SessionRow[];
          branchStatus.transcriptActivity(rows.map((row) => trees.workingDir(row)));
          // A line can also have moved the session to another tree.
          republishMoved(ids);
        }
      }),
      // A subagent's line can move it to another tree while the parent's
      // transcript sits still.
      (ids) => republishMoved(ids),
    );
    registry.add(dir.id, new SessionRegistry(join(dir.path, 'sessions')));
    ide.addClaudeDir(dir.path);
    const models = new ModelCatalog({
      settings: settingsStore,
      queryFn: overrides.queryFn ?? (query as unknown as QueryFn),
      cwd: process.cwd(),
      claudeExecutablePath: claudeCli.path,
      catalogKey: catalogKeyFor(dir.id, FIRST_CLAUDE_DIR_ID),
      env: envForDir(dir.id),
    });
    return {
      models,
      stop: () => {
        stopped.abort();
        projectsWatcher.close();
        registry.remove(dir.id);
        ide.removeClaudeDir(dir.path);
        limits.forgetDir(dir.id);
        logins.forgetDir(dir.id);
      },
    };
  };

  /** The sessions whose readers were told to read again, and whether more was written since. */
  const rereads = new Map<string, { again: boolean; timer: NodeJS.Timeout }>();
  /**
   * What another program writes into a conversation is told of by no stream:
   * whoever has the session open reads it again, not more often than
   * `REREAD_EVERY_MS` while it is being written.
   */
  const reread = (id: string): void => {
    conversations.changed(id);
    const told = rereads.get(id);
    if (told) {
      told.again = true;
      return;
    }
    hub.publish(`session:${id}`, { event: 'transcript_reset' });
    const timer = setTimeout(() => {
      const again = rereads.get(id)?.again;
      rereads.delete(id);
      if (again) reread(id);
    }, REREAD_EVERY_MS);
    timer.unref();
    rereads.set(id, { again: false, timer });
  };

  /** What runs for a profile of another provider: the sessions people have in its own programs are found and followed. */
  const startProfile = ({ id: claudeDirId, provider }: ClaudeDir): { stop(): void } => {
    void logins.readStatus(claudeDirId);
    const stopped = new AbortController();
    /** The sessions a turn of was running when they were last listed, and the scripts' whose stats wait. */
    const atWork = new Set<string>();
    const quiet = new Map<string, NodeJS.Timeout>();
    const found = runner.providers.list().find(({ id }) => id === provider)?.terminalSessions;
    if (found) {
      const index = (listed: TerminalSession[]) =>
        indexProviderSessions(db, listed, { provider, claudeDirId, isConfigured: (id) => claudeDirs.has(id), signal: stopped.signal });
      // Indexed as it is listed, a slice at a time; what came of it is waiting when it is asked for.
      const indexed = new WeakMap<TerminalSession[], Map<string, string>>();
      const list: TerminalSessions['list'] = async (of) => {
        const listed = await found.list(of);
        const known = await index(listed);
        indexed.set(listed, known);
        for (const { providerSessionId, state } of listed) {
          const id = known.get(providerSessionId);
          if (id !== undefined && state === 'working') atWork.add(id);
          else if (id !== undefined) atWork.delete(id);
        }
        return listed;
      };
      const recount = (id: string) => {
        clearTimeout(quiet.get(id));
        quiet.delete(id);
        void keptStats.ended(id).then(() => republish(id));
      };
      let failed = false;
      registry.add(claudeDirId, new ProviderTerminals({
        sessions: { list, watch: (id, onChange) => found.watch(id, onChange), stillOpen: (of) => found.stillOpen(of) },
        claudeDirId, index: (listed) => indexed.get(listed) ?? new Map<string, string>(),
        changed: (ids) => {
          for (const id of ids) {
            reread(id);
            const live = registry.get(id);
            if (live?.status === 'working') continue;
            if (live) void keptStats.turnEnded(id).then(() => republish(id));
            else if (!atWork.has(id)) recount(id);
            else {
              // A script's: it is nowhere as live, and may be killed without a word. Counted once it is over, or silent.
              clearTimeout(quiet.get(id));
              const timer = setTimeout(() => recount(id), SCRIPT_QUIET_MS);
              timer.unref();
              quiet.set(id, timer);
            }
          }
          const rows = db.select(sessionColumns).from(sessions).where(inArray(sessions.id, ids)).all() as SessionRow[];
          branchStatus.transcriptActivity(rows.map((row) => trees.workingDir(row)));
        },
        // Those found for the first time have no stats yet.
        onComplete: () => { void keptStats.fill(claudeDirId); },
        // Said once: Codex that is not installed yet is asked again with every change.
        onError: (err) => {
          if (!failed) console.warn(`orbital: the sessions of ${provider} could not be listed:`, err);
          failed = true;
        },
      }));
      // Those of a profile that was removed, or moved, and is here now.
      const orphans = orphansOf(db, provider, claudeDirs.list().map(({ id }) => id));
      if (orphans.length > 0) {
        found.list({ claudeDirId, ids: orphans }).then(index).then((known) => {
          for (const id of known.values()) republish(id);
        }).catch(() => {});
      }
    }
    return {
      stop: () => {
        stopped.abort();
        for (const timer of quiet.values()) clearTimeout(timer);
        registry.remove(claudeDirId);
        limits.forgetDir(claudeDirId);
        logins.forgetDir(claudeDirId);
      },
    };
  };

  // Live registry → 'sessions' topic, REST-shaped (final-review ruling).
  registry.on('upsert', (s) => {
    // A terminal took the session: the CLI there resumes the file's newest
    // leaf, which is still the old branch, so a pending rewind no longer
    // describes anything (spec 2026-09-29-rewind-design § Errors and edge
    // cases). Every window reads the transcript again.
    if (db.delete(pendingRewinds).where(eq(pendingRewinds.sessionId, s.sessionId)).run().changes > 0) {
      hub.publish(`session:${s.sessionId}`, { event: 'transcript_reset' });
    }
    publishLiveSession(publishCtx(), s);
  });
  registry.on('remove', (id) => {
    // The CLI process is gone, which is the only "ended" a terminal session
    // announces — its final rollup is written here.
    liveStats.end(id);
    // An Orbital session a terminal held — taken over, or resumed there and
    // quit — is still Orbital's, asleep: it stays on the map (spec
    // 2026-10-21-take-over-terminal-session-design § 5).
    const row = db.select({ source: sessions.source }).from(sessions).where(eq(sessions.id, id)).get();
    if (row?.source === 'web') publishSession(publishCtx(), id);
    else hub.publish('sessions', { event: 'remove', sessionId: id });
  });

  const claudeDirs: ClaudeDirsService<RouteClaudeDirContext> = new ClaudeDirsService({
    db,
    settings: settingsStore,
    override: overrides.claudeDir ?? process.env.ORBITAL_CLAUDE_DIR,
    startContext: startClaudeDir,
    startProfile,
    // A removed directory's sessions leave the map; their rows stay.
    onHidden: (ids) => {
      for (const id of ids) hub.publish('sessions', { event: 'remove', sessionId: id });
    },
    offered: (provider) => !hidden.hides(provider),
    accountOf: ({ id, provider }) => {
      const account = logins.knownAccount(id);
      if (!account) return null;
      const { email, orgName } = account;
      // One e-mail can be in two organizations, and at two providers.
      return { email, id: email === null ? null : [provider, email.toLowerCase(), ...(orgName ? [orgName] : [])].join(':') };
    },
  });
  seedProfiles();
  claudeDirs.start();

  // Let go of what the previous server was still running. Nothing is resumed:
  // a session whose process died with the server reads `idle`, and the next
  // message revives it (spec 2026-09-24-sessions-end-only-by-hand-design
  // § 5). A kill never reaches the Runner's release, so the claim is still
  // on the row; clearing it is the release the kill skipped. A claim that
  // stood at `working` was cut off mid-turn, which is what `interrupted_at`
  // records — stamped first, while the flag still says so.
  const bootedAt = Date.now();
  // A claim on a session whose setup had not yet written `sessionStarted`:
  // the process did start, in its worktree, which the setup's recovery
  // must not roll back from under it.
  for (const { id } of db.select({ id: sessions.id }).from(sessions).where(isNotNull(sessions.runnerStatus)).all()) {
    setups.claimedBeforeStop(id);
  }
  db.update(sessions)
    .set({ interruptedAt: bootedAt })
    .where(eq(sessions.runnerStatus, 'working'))
    .run();
  db.update(sessions)
    .set({ runnerStatus: null })
    .where(isNotNull(sessions.runnerStatus))
    .run();
  // The same for a harness review the previous server was running: it died
  // with it, and its gate waits for the user (spec 2026-10-02-harness-redesign-design § 4).
  harness.recover();
  if (crew.isEnabled()) crew.tellOfCutOff();

  const app = Fastify();
  // Every plugin has loaded: the queued index passes may start (see
  // `indexQueue` above). Not awaited, so readiness does not wait for them.
  app.addHook('onReady', (done) => {
    serverReady();
    done();
  });
  // Either carrier will do: the cookie `GET /api/auth` sets for the web app,
  // or a bearer for the desktop main process and the phone's `inject`.
  const authenticated = (req: FastifyRequest): boolean =>
    apiToken === undefined ||
    tokenMatches(tokenFromCookie(req.headers.cookie), apiToken) ||
    tokenMatches(tokenFromBearer(req.headers.authorization), apiToken);
  app.addHook('onRequest', async (req, reply) => {
    // I5: DNS-rebinding guard applied to every REST request.
    if (!isAllowedHost(req.headers.host)) {
      return reply.code(403).send({ error: 'host not allowed' });
    }
    // The route Fastify matched decides, not the raw path: the router decodes
    // before matching, so `/%61pi/sessions` reaches `/api/sessions` while its
    // spelling does not start with `/api`. The raw path still counts, so an
    // unmatched `/api/...` 404s behind the guard too.
    const route = req.routeOptions.url;
    const path = req.url.split('?')[0];
    const isApi = (p: string | undefined) => p !== undefined && (p === '/api' || p.startsWith('/api/'));
    const api = isApi(route) || isApi(path);
    // C2's rule on REST too: cookies are not isolated by port, so a page on
    // another local server is same-site and its fetch would carry the cookie.
    if (api && !isAllowedWsOrigin(req.headers.origin, CONFIG.port)) {
      return reply.code(403).send({ error: 'origin not allowed' });
    }
    // `/ws` and every socket under it: a terminal's socket is a shell.
    const isWs = (p: string | undefined) => p !== undefined && (p === '/ws' || p.startsWith('/ws/'));
    if (!api && !isWs(route) && !isWs(path)) return; // the public bundle and the SPA fallback
    // The browser extension's one socket authenticates with its own browser
    // token, in its first frame: it never holds the API token. The route
    // Fastify matched, exactly, so the exemption names one handler and no other.
    if (route === BROWSER_WS_PATH) return;
    const read = req.method === 'GET' || req.method === 'HEAD';
    if (read && (route === '/api/auth' || route === '/api/health')) return;
    if (!authenticated(req)) return reply.code(401).send({ error: 'unauthorized' });
  });
  // How the browser gets the cookie: the link the server prints, or the
  // desktop window's first load. Under `/api` so vite's dev proxy forwards it
  // and the cookie lands on whichever host the user is actually on.
  if (apiToken !== undefined) {
    app.get<{ Querystring: { token?: string; next?: string } }>('/api/auth', (req, reply) => {
      if (!tokenMatches(req.query.token, apiToken)) return reply.code(401).send({ error: 'unauthorized' });
      return reply
        .header('set-cookie', `${API_TOKEN_COOKIE}=${apiToken}; HttpOnly; SameSite=Strict; Path=/`)
        .redirect(safeNext(req.query.next), 302);
    });
  }
  await app.register(websocket);
  // The one non-JSON body Orbital takes: a composer attachment
  // (`POST /api/sessions/:id/attachments`). The route sets its own size limit
  // per request, so nothing is configured here.
  await app.register(multipart);
  app.get(
    '/ws',
    {
      websocket: true,
      // C2: Origin verification for the WS upgrade.
      preValidation: async (req, reply) => {
        if (!isAllowedWsOrigin(req.headers.origin, CONFIG.port)) {
          return reply.code(403).send({ error: 'origin not allowed' });
        }
      },
    },
    (socket) => hub.handleSocket(socket),
  );
  // A terminal's socket (spec 2026-10-05-embedded-terminal-design § Transport):
  // the token guard above and the same Origin check as `/ws`.
  app.get(
    '/ws/terminal/:id',
    {
      websocket: true,
      preValidation: async (req, reply) => {
        if (!isAllowedWsOrigin(req.headers.origin, CONFIG.port)) {
          return reply.code(403).send({ error: 'origin not allowed' });
        }
      },
    },
    (socket, req) => {
      const { id } = req.params as { id: string };
      if (!terminals.attach(id, socket)) socket.close(4404, 'no such terminal');
    },
  );
  // The browser extension's socket (spec 2026-11-05-browser-bridge-design):
  // the extension's origin only, never one of Orbital's own pages or anyone
  // else's. No Origin at all is a process on this Mac, not a page — a page's
  // handshake always carries one — and it still needs a browser token or the
  // pairing code Settings shows. With the switch off it closes at once.
  app.get(
    BROWSER_WS_PATH,
    {
      websocket: true,
      preValidation: async (req, reply) => {
        const origin = req.headers.origin;
        if (origin !== undefined && origin !== BROWSER_EXTENSION_ORIGIN) {
          return reply.code(403).send({ error: 'origin not allowed' });
        }
      },
    },
    (socket) => browser.handleSocket(socket),
  );
  // Outside `/api`, so the guard above leaves it alone: it takes tokens of its
  // own and not the API's.
  toolServers.register(app, (origin) => isAllowedWsOrigin(origin, CONFIG.port));
  // The packaged app's window loads this server's origin, so the frontend has
  // to come from here too (spec § 1). `wildcard: false` leaves unmatched GETs
  // to the not-found handler below, which is what makes the SPA's real path
  // routes (`/sandbox`, and more coming) survive a reload.
  const staticDir = overrides.staticDir ?? process.env.ORBITAL_STATIC_DIR ?? undefined;
  if (staticDir) {
    await app.register(fastifyStatic, { root: staticDir, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.raw.url?.startsWith('/api') && !req.raw.url?.startsWith('/ws')) {
        return reply.sendFile('index.html');
      }
      return reply.code(404).send({ error: 'not found' });
    });
  }

  // The desktop app's port probe: `app === 'orbital'` is how it tells its own
  // server from any other service holding 4737, and `claudeCli.source ===
  // 'missing'` is what raises its missing-CLI dialog (spec §§ 1, 3). `static`
  // tells it whether this server has a web app to show at all: attached to a
  // dev server there is none here, and its window belongs on vite. All three
  // field names are a contract with it.
  // Without the token it answers only the first two: enough to tell Orbital
  // from another service, nothing about this machine.
  app.get('/api/health', (req) => !authenticated(req) ? { app: 'orbital', static: Boolean(staticDir) } : ({
    app: 'orbital',
    static: Boolean(staticDir),
    claudeCli: { source: claudeCli.source, path: claudeCli.path, version: claudeCodeVersion },
    // Which build this is, and whether a desktop app forked it: the desktop
    // reads both before it attaches, so it never adopts an orphan of a crashed
    // app or a server of another version (desktop `decideAttach`). Null on a
    // server started by hand, such as `npm run dev`.
    version: version ?? null,
    desktop: desktopParentPid() === null ? null : { pid: process.pid, parentPid: desktopParentPid() },
    // Settings → General reads these two: they are facts about how this
    // server was started, not preferences, so they ride the health payload
    // rather than becoming settings rows nothing would ever write.
    billing,
    paths: {
      claudeDirs: claudeDirs.list().map(({ id, path }) => ({ id, path })),
      dataDir,
      dbPath: overrides.dbPath ?? CONFIG.dbPath,
    },
  }));
  // The mobile remote (spec 2026-09-30-mobile-remote-design § 3). Built
  // whether or not it is enabled — `start()` is what reads the switch — so the
  // routes always have something to ask. `inject` is how a phone's REST call
  // enters: in-process, same routes, same host guard satisfied by the header.
  const presence = new Presence({ publish: (topic, payload) => hub.publish(topic, payload) });
  // `federation` is built right below; a channel, the only caller, cannot exist before `remote.start()`.
  const foreign = (id: string): boolean => federation.linkOf(id) !== null;
  const remote: RemoteService = new RemoteService({
    db, hub, dataDir, images, imagesDir, transcriptPath, trees, presence,
    serverVersion: version ?? 'dev',
    osVersion,
    // What another device's session asks is a session's here too.
    inject: async ({ bySession, ...req }) => {
      const res = await app.inject(remoteInjectOptions({ ...req, ...(bySession ? { control: controlKey } : {}) }, apiToken));
      return { statusCode: res.statusCode, body: res.body };
    },
    settings: settingsStore,
    allSettings: () => Object.fromEntries(db.select().from(settingsTable).all().map((r) => [r.key, r.value])),
    foreign,
    groupPresence: (): boolean => federation.presentElsewhere(),
    forkIn: forkStaging,
    // `dictation` is built further down, before `remote.start()`, which is when a channel can first ask.
    dictation: { transcribeForMember: (wav, command) => dictation.transcribeForMember(wav, command) },
    hidden: (id) => hidden.has(id),
    providerOf: (id) => {
      const provider = rowOf(id)?.provider;
      return provider === undefined || hidden.hides(provider) ? null : { provider, providerName: runner.providers.nameOf(provider) };
    },
  });
  // A connected phone rings from the `sessions` event itself; one that is
  // not connected is woken by the relay, with the armed-alert flag.
  alerts.onFired((alert) => {
    if (!hidden.has(alert.sessionId)) remote.wakeForAlert(alert.sessionId);
  });
  // A moment that came while the server was down, or while it was starting,
  // rings once someone can hear it: when this device's first window listens,
  // or after `ALERT_RECOVERY_WAIT_MS` for a server with no window of its own,
  // whose phones are then woken through the relay.
  let alertsRecovered = false;
  const recoverAlerts = (): void => {
    if (alertsRecovered) return;
    alertsRecovered = true;
    clearTimeout(alertRecoveryTimer);
    alerts.recover();
  };
  const alertRecoveryTimer = setTimeout(recoverAlerts, ALERT_RECOVERY_WAIT_MS);
  alertRecoveryTimer.unref();
  hub.onFirstLocalSubscriber((topic) => {
    if (topic === 'sessions') recoverAlerts();
  });
  overrides.exposeRemote?.(remote);
  // Every other member's sessions in this hub (spec 2026-10-16-device-group-design § 7).
  const federation: FederationService = new FederationService({
    hub, remote, localTags: () => db.select().from(tagsTable).all(), snapshots: new MemberSnapshotStore(db),
    localSession: (id) => db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, id)).get() !== undefined,
    onLimits: () => limits.membersChanged(),
    hides: (provider) => hidden.hides(provider),
  });
  memberProviderOf = (id) => federation.senderOf(id)?.provider ?? null;
  // Every member's limits beside this device's own (spec 2026-10-20-limit-suns-design § 1).
  limits.members = federation;
  overrides.exposeFederation?.(federation);
  overrides.exposeHub?.(hub);
  // Where an update of this server comes from; before the settings sync, whose
  // values can change the update channel it follows.
  const updateBackend = overrides.updateBackend ?? startUpdateBackend();
  // A headless server's apt source follows the group's channel (spec
  // 2026-11-02-experimental-release-channel-design § On the Linux server):
  // written now, and again whenever the setting changes.
  const updateChannelChanged = updateBackend instanceof AptUpdateBackend
    ? () => updateBackend.setChannel(parseUpdateChannel(settingsStore.get(UPDATE_CHANNEL_KEY)))
    : undefined;
  updateChannelChanged?.();
  // Voice dictation, Labs (spec 2026-12-29-voice-dictation-design). Before
  // the shared settings, whose changes it follows.
  const dictationStore = new AssetStore(join(dataDir, 'dictation'), fetch, {
    transcriber: transcriberOverride(process.env),
    onFailure: (failure) => errors.record({
      source: 'server',
      kind: 'dictation_download_failed',
      message: `Dictation's download failed (${failure.code})${failure.asset ? ` at ${failure.asset}` : ''}: ${failure.cause}`,
      context: failure,
    }),
  });
  const dictationEngine = new DictationEngine(dictationStore);
  const unavailableReason = dictationUnavailableReason(process.platform, process.arch, release());
  const dictation = createDictation({
    available: unavailableReason === null,
    unavailableReason,
    settings: () => parseDictationSettings(Object.fromEntries(
      db.select().from(settingsTable).where(inArray(settingsTable.key, Object.values(DICTATION_SETTING))).all()
        .map((row) => [row.key, row.value]),
    )),
    store: dictationStore,
    engine: dictationEngine,
    commandNames: () => commandNames(db),
    onTranscriptionFailed: (failure) => errors.record({ source: 'server', kind: 'dictation_failed', ...failure }),
  });
  // An exit that does not wait for `stop` (a second signal, a close past its
  // deadline) still takes whisper-server with it.
  killOnExit(dictationEngine);
  // The settings the group shares (spec 2026-10-24-group-shared-settings-design).
  const sharedSettings = new SharedSettingsSync({
    store: new SharedSettingsStore(db, () => remote.selfId()),
    tags: new SharedTagsStore(db, () => remote.selfId()),
    remote,
    granted: (id) => memberHasGrant(parseGrants(settingsStore.get('remote_grants')), id, 'settings'),
    // What a PATCH of the same keys sets off, and this device's windows told (a local topic).
    applied: (changed) => {
      settingsChangedEffects(Object.keys(changed), { db, limits, branchStatus, delivery, updateChannelChanged, alerts, dictation, providersChanged, crewSwitched, standing });
      hub.publish(SETTINGS_TOPIC, { event: 'changed', settings: changed });
    },
    // A member's sessions show this device's tags of the same group id or name: read afresh.
    tagsApplied: () => {
      federation.tagsChanged();
      hub.publish(SETTINGS_TOPIC, { event: 'tags' });
      // The phone and the tag lists follow `TAGS_TOPIC`, as after a change made here.
      hub.publish(TAGS_TOPIC, { event: 'changed' } satisfies TagsChangedFrame);
    },
  });
  // Someone who decided about compaction in Claude Code itself keeps that, so
  // the message that Orbital holds the full window would be wrong for them —
  // unless another of their profiles leaves it to Orbital.
  if (
    settingsStore.get(AUTO_COMPACT_NOTICE_KEY) === AUTO_COMPACT_NOTICE_PENDING
    && claudeDirs.list().filter(isClaudes).every((dir) => decidesOwnCompaction(dir.path))
  ) {
    settingsStore.set(AUTO_COMPACT_NOTICE_KEY, AUTO_COMPACT_NOTICE_ENDED);
  }
  // A newer Claude Code than the one this server spawns (spec
  // 2026-12-29-claude-code-update-notice-design). Only for the user's own
  // CLI: with none there is nothing to compare, and the SDK's bundled one
  // (development) is updated with the SDK. Not under test, where it would
  // ask the registry for real.
  const claudeCodeUpdate =
    claudeCli.path && claudeCli.source !== 'bundled' && !process.env.VITEST
      ? new ClaudeCodeUpdateService({
          cliPath: claudeCli.path,
          settings: settingsStore,
          publish: (changed) => hub.publish(SETTINGS_TOPIC, { event: 'changed', settings: changed }),
          readVersion: claudeCliVersion,
          claudeDir: () => claudeDirs.get(claudeDirs.defaultId())?.path ?? null,
          // A newer CLI lists newer models: every directory's catalog asks it again.
          onInstalledChanged: () => {
            for (const dir of claudeDirs.list()) void claudeDirs.context(dir.id)?.models.refresh(true);
          },
        })
      : null;
  if (claudeCodeUpdate) claudeCodeUpdate.start();
  else clearClaudeCodeUpdate(settingsStore);
  // Before the routes: a request for a member's session must never reach a
  // local handler, which would answer it as an unknown session of this device.
  const senders = new MessageSenders(db, {
    sessionOf: (id) => federation.senderOf(id),
    memberName: (id) => federation.memberName(id),
  });
  hidden.guard(app);
  guardCrews(app, crew);
  guardRounds(app, standing);
  registerUnknownProviderGuard(app, { providerOf: (id) => memberProviderOf(id), providers: runner.providers });
  registerFederationRoutes(app, federation, () => remote.selfId(), imagesDir, images, (req) => {
    const caller = callerSession(req.headers, controlKey);
    return caller === null ? null : senders.describe(caller);
  }, (req) => isControlRequest(req.headers, controlKey));
  // Updating this server from the group (spec 2026-10-19-headless-server-design § Updating from the group).
  const updates = new UpdateService({
    backend: updateBackend,
    running: version ?? 'dev',
    markerPath: join(dataDir, UPDATE_MARKER_FILE),
    // What an update would cut off: a turn running or a decision waiting.
    sessions: () => runner.busyCount(),
  });
  registerServerUpdateRoutes(app, updates, remote);
  registerBrowserRoutes(app, browser);
  // Its `preClose` hook stops the transcriber before `app.close()` waits for requests in flight.
  registerDictationRoutes(app, dictation);
  registerRoutes(app, {
    db, registry, runner, claudeDirs, transcriptPath, hub, subagents, subagentTranscripts, backgroundTasks, terminals, recentTools, errors,
    images, imagesDir, files, titler, narrator, git, ide, branchStatus, delivery, harness, remote, presence, trees, progress,
    views, notes, alerts, foreign, browser, contextWindows, dictation, senders, hidden, crew, crewTemplates, crewSwitched, standing,
    // About no one session: the default directory's account. What of another account's goes in, `houston/routes.ts` decides.
    askHouston: (prompt, opts) => askHouston(overrides.titleQueryFn ?? query, prompt, {
      ...opts, claudeExecutablePath: claudeCli.path, env: envForDir(claudeDirs.defaultId()),
    }),
    // About no session: the default directory's account, as the harness drafter.
    // Bounded: a stuck call would otherwise keep its `claude` process and the
    // rail's "Checking…" for as long as the dialog stays open.
    checkDuplicates: (draft, model) =>
      checkDuplicates(draft, {
        list: () => listIssues(),
        ask: async (prompt) => {
          const abortController = new AbortController();
          const timer = setTimeout(() => abortController.abort(), DUPLICATE_CHECK_TIMEOUT_MS);
          try {
            return await askOnce(overrides.titleQueryFn ?? query, prompt, {
              systemPrompt: DUPLICATE_SYSTEM_PROMPT, model, claudeExecutablePath: claudeCli.path,
              env: envForDir(claudeDirs.defaultId()), abortController,
            });
          } catch (err) {
            errors.record({
              source: 'server',
              kind: 'api_request',
              message: abortController.signal.aborted
                ? `The duplicate check did not answer within ${DUPLICATE_CHECK_TIMEOUT_MS / 1000} s`
                : err instanceof Error ? err.message : String(err),
              detail: err instanceof Error ? (err.stack ?? null) : null,
              context: { while: 'checking an issue for duplicates', model },
            });
            throw err;
          } finally {
            clearTimeout(timer);
          }
        },
      }),
    settings: settingsStore,
    sharedSettings,
    updateChannelChanged,
    providersChanged,
    conversations, keptStats,
    mcpFor,
    limits,
    logins,
    setups,
    pendingMoves,
    controlKey,
    devTools: overrides.devTools ?? process.env.ORBITAL_DEV_TOOLS === '1',
    rewindStopTimeoutMs: overrides.rewindStopTimeoutMs,
    retention: {
      sweep: runRetentionSweep,
      preview: (value: string) =>
        countSweepable(db, retentionCutoff(parseRetentionDays(value), Date.now())),
    },
    // Names a worktree's branch at launch, under the account the session will run under.
    // A failure is recorded; the user gets the temporary name and no word of it.
    nameBranch: async ({ sessionId, prompt, recentNames }) =>
      helperRefusal(sessionId) ? null : nameBranch(
        {
          queryFn: overrides.titleQueryFn ?? query, claudeExecutablePath: claudeCli.path, maxPromptChars: MAX_PROMPT_CHARS,
          userRules: () => settingsStore.get(NAME_RULES_KEY),
          onFailure: (failure) => errors.record({
            source: 'server', kind: 'branch_naming_failed', sessionId,
            message: failure.message, detail: failure.detail, context: { reason: failure.reason },
          }),
        },
        { prompt, recentNames, ...askedUnder(sessionId) },
      ),
    spawnOnMember: async (machine, body) => {
      const link = federation.link(machine);
      if (!link) return UNKNOWN_DEVICE;
      return launchOnMember((method, path, sent) => federation.request(link, method, path, sent), body);
    },
    fork: {
      // Under the session's own account (adr helper-queries-run-under-the-sessions-account).
      writeHandoff: (sessionId, opts) =>
        writeHandoff(overrides.titleQueryFn ?? query, {
          sessionId, cwd: opts.cwd, model: opts.model, instructions: opts.instructions,
          claudeExecutablePath: claudeCli.path, ...askedUnder(sessionId),
        }),
      memberRefuses: async (machine, provider) => {
        const link = federation.link(machine);
        return link ? refusalToRun((method, path, sent) => federation.request(link, method, path, sent), provider) : UNKNOWN_DEVICE;
      },
      forkOnMember: (machine, transcript, body) => federation.forkOnMember(machine, transcript, body),
      staging: forkStaging,
    },
  });
  // The session's own way into these routes (spec
  // 2026-10-13-orbital-controls-itself-design): in-process like a phone's
  // request, with the token, but not through the phone's allowlist — the
  // operation catalog is its list.
  runner.control = async (req) => {
    const res = await app.inject(remoteInjectOptions({ ...req, control: controlKey }, apiToken));
    return { statusCode: res.statusCode, body: res.body };
  };
  remote.start();
  federation.start();
  sharedSettings.start();
  // After the routes, which give it the path into a session: a wait that fell
  // due while the server was down fires now.
  limits.start();
  // After the routes too: a round is started through them.
  standing.start();
  app.addHook('onClose', (_instance, done) => {
    // First, while the db is still open — and guarded, so nothing it throws
    // can skip the runner and the db below and leave close hanging.
    sharedSettings.stop();
    keptStats.close();
    try {
      federation.stop();
    } catch (err) {
      console.warn(`[federation] stop failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      remote.stop();
    } catch (err) {
      console.warn(`[remote] stop failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    crew.dispose();
    standing.close();
    limits.dispose();
    // Every login still running is killed: nobody is left to finish it.
    logins.dispose();
    updates.stop();
    claudeCodeUpdate?.stop();
    presence.dispose();
    runner.dispose();
    for (const driver of runner.providers.list()) driver.dispose?.();
    registry.close();
    branchStatus.close();
    delivery.close();
    git.close();
    ide.close();
    browser.dispose();
    // After the registry and the editors are closed, so stopping the
    // contexts announces nothing on the way out.
    claudeDirs.close();
    for (const tail of tails.values()) tail.stop();
    for (const follower of followers.values()) follower.stop();
    backgroundTasks.dispose();
    terminals.dispose();
    harness.dispose();
    clearTimeout(alertRecoveryTimer);
    alerts.dispose();
    titler.dispose();
    db.$client.close();
    done();
  });
  return app;
}

/** The desktop app that forked this server, from `ORBITAL_PARENT_PID`; null when none did. */
function desktopParentPid(): number | null {
  const pid = Number(process.env.ORBITAL_PARENT_PID);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

/** The update backend this process runs under (`chooseUpdateBackend`), started. */
function startUpdateBackend(): UpdateBackend {
  const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort;
  const kind = chooseUpdateBackend({
    headless: process.env.ORBITAL_HEADLESS === '1',
    entry: process.argv[1],
    packageRoot: PACKAGE_ROOT,
    desktopParent: desktopParentPid() !== null,
    parentPort: parentPort !== undefined,
  });
  if (kind === 'apt') {
    const apt = new AptUpdateBackend();
    apt.start();
    return apt;
  }
  if (kind === 'desktop' && parentPort) return new DesktopUpdateBackend(parentPort);
  return new NoUpdateBackend();
}

/** How often a forked server checks that the desktop app that forked it is still there. */
const PARENT_POLL_MS = 2_000;
/** How long a server whose parent died gets to close cleanly before it just exits. */
const ORPHAN_CLOSE_TIMEOUT_MS = 5_000;

/**
 * A server the desktop app forked dies with it. The app kills it on a normal
 * quit; a crash or a force-quit kills nothing, and the orphan would keep the
 * port and the database for a next launch that may be another version. So the
 * child polls: reparented (to launchd) or the parent's pid gone means it is on
 * its own, and it closes.
 */
function exitWithParent(app: FastifyInstance, parentPid: number): void {
  const startPpid = process.ppid;
  const timer = setInterval(() => {
    let alive = process.ppid === startPpid;
    if (alive) {
      try {
        process.kill(parentPid, 0);
      } catch (err) {
        // EPERM means something is there that we may not signal: not ours,
        // but not gone either — only ESRCH says the parent is gone.
        alive = (err as NodeJS.ErrnoException).code !== 'ESRCH';
      }
    }
    if (alive) return;
    clearInterval(timer);
    if (shuttingDown) return;
    console.log('orbital: the desktop app that started this server is gone; stopping');
    shutDown(app, ORPHAN_CLOSE_TIMEOUT_MS);
  }, PARENT_POLL_MS);
  timer.unref();
}

/**
 * How long a signalled server gets to close before it just exits. Below the
 * desktop's `CHILD_EXIT_TIMEOUT_MS` (desktop/src/main.ts), after which it
 * SIGKILLs this process and no exit path of ours runs: exiting first lets the
 * `exit` backstop (`killOnExit`) take whisper-server along. Above the
 * transcriber's `KILL_GRACE_MS`, so a whisper-server that ignores SIGTERM is
 * SIGKILLed by its own stop, with a little left for the rest of `onClose`.
 */
const SIGNAL_CLOSE_TIMEOUT_MS = KILL_GRACE_MS + 1_500;

/** Set once a shutdown has begun, by a signal or by the parent's loss; a second one never starts. */
let shuttingDown = false;

/** Closes the server, so every `onClose` hook runs, and exits; after `deadlineMs` it exits regardless. */
function shutDown(app: FastifyInstance, deadlineMs: number): void {
  shuttingDown = true;
  setTimeout(() => process.exit(0), deadlineMs).unref();
  app.close().then(
    () => process.exit(0),
    () => process.exit(1),
  );
}

/**
 * The desktop app stops its server with SIGTERM, and Ctrl-C sends SIGINT.
 * Node's default for both exits at once, skipping `onClose` — and with it the
 * transcriber's stop, which would leave whisper-server running on its own.
 * So both close the server first; a second signal exits at once.
 */
function closeOnSignals(app: FastifyInstance): void {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      if (shuttingDown) process.exit(0);
      console.log(`orbital: ${signal}; stopping`);
      shutDown(app, SIGNAL_CLOSE_TIMEOUT_MS);
    });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // Before anything writes into it: a data dir an older build made open to the
  // group is closed once, here; one that is another user's stops the start.
  try {
    const warning = ensureDataDir(CONFIG.dataDir, process.platform, process.getuid?.());
    if (warning) console.warn(`orbital: ${warning}`);
  } catch (err) {
    if (!(err instanceof DataDirNotOwned)) throw err;
    console.error(`orbital: ${err.message}`);
    process.exit(1);
  }
  const apiToken = loadOrCreateApiToken(CONFIG.dataDir);
  const app = await buildServer({ apiToken });
  const parentPid = desktopParentPid();
  if (parentPid !== null) exitWithParent(app, parentPid);
  closeOnSignals(app);
  await app.listen({ host: '127.0.0.1', port: CONFIG.port });
  for (const line of startupLines({
    port: CONFIG.port,
    headless: process.env.ORBITAL_HEADLESS === '1',
    desktopParent: parentPid !== null,
    servesWeb: Boolean(process.env.ORBITAL_STATIC_DIR),
    devWebPort: DEV_WEB_PORT,
    apiToken,
  })) {
    console.log(line);
  }
}
