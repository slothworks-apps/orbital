import type { SessionGalaxy } from '@orbital/shared/galaxies'
import type { CrewSummary } from '@orbital/shared/crew'
import type { GroupEnded, GroupStatus, MemberState as SharedMemberState, NotPrimary, PrimaryRef } from '@orbital/shared/remote/group'
import type { JoinResult, Joining, PendingPair } from '@orbital/shared/remote/ceremony'
import type { MachineRef } from '@orbital/shared/remote/device'
import { deliveryWord, type SessionDelivery } from '@orbital/shared/delivery'
import { asksForHuman, crewWaits, gateWaits, loginLost } from '@orbital/shared/parked'
import type { LiveHookNotice } from '@orbital/shared/hookNotice'
import type { ContextReport } from '@orbital/shared/contextReport'
import type { AlertLogEntry, SessionAlert } from '@orbital/shared/alerts'
import type { ProgressRow } from './progressList'
import type { Capabilities } from '@orbital/shared/providers'
import type { SessionSetup } from '@orbital/shared/worktree'
import type { VIEW_TOOL } from '@orbital/shared/views'
import type { SenderSession } from '@orbital/shared/sessionMessages'
import type { Crossing } from '@orbital/shared/crossing'
import type { ToolAction, ToolActionKind } from '@orbital/shared/toolActions'
import type { ProviderStats } from '@orbital/shared/stats'

/** What a crew's quiet line in the transcript says (canvas `Feature - Crew` 86c, 86d AFTERWARDS). */
export type CrewLine =
  | { kind: 'proposal'; proposalId: number }
  | { kind: 'saved'; name: string }
  /** `asked`: it was a question, not a permission. */
  | { kind: 'answered'; allowed: boolean; asked: boolean; who: string; what: string }

export type SessionStatus = 'working' | 'needs_input' | 'idle' | 'ended'
export type SessionSource = 'terminal' | 'web'
/** Ordered by escalating autonomy; `lib/permissionModes.ts` carries the copy
 * and the dot colour for each. Claude's modes, which the pickers offer; a
 * session's own `permissionMode` can be any word of its provider's. The
 * server's list is `server/src/providers/claude/modes.ts`. */
export type PermissionMode = 'plan' | 'acceptEdits' | 'auto' | 'bypassPermissions'

/**
 * The desktop's launch settings as `GET /api/sessions/defaults` answers them
 * — what the phone's New Session screen preselects from (spec
 * 2026-10-02-mobile-app-design § 6.4).
 */
export interface SessionDefaults {
  permissionMode: PermissionMode
  model: string | null
  rememberModelPerProject: boolean
  /**
   * The configured Claude directories, names only, and the two the New
   * session choice falls back to (spec
   * 2026-10-04-multiple-claude-directories-design § 6). `lastClaudeDir` is
   * null when nothing launched yet or that directory is gone.
   *
   * Optional: a phone may talk to a Mac from before the feature, which sends
   * none of the three.
   */
  claudeDirs?: ClaudeDirName[]
  defaultClaudeDir?: number
  lastClaudeDir?: number | null
  /** The default profile of every provider that has any, and the last one launched, by the provider's id. */
  defaultProfiles?: Record<string, number>
  lastProfiles?: Record<string, number>
  /**
   * Whether New session offers the progress list switch: the Labs setting,
   * which the phone cannot read (spec 2026-11-09-progress-list-design).
   * Absent from a Mac older than the feature.
   */
  progressListEnabled?: boolean
}

/**
 * A configured Claude directory as the session mark and the New session
 * choice need it: the name, and for the mark's tooltip and the pickers' sub
 * line its path, account and presence on disk. Those three are optional: a
 * Mac from before them sends the id and the name only.
 */
export interface ClaudeDirName {
  id: number
  name: string
  /** Absolute; the path in effect. */
  path?: string
  /** The signed-in account's e-mail, when the directory's `.claude.json` names one. */
  account?: string | null
  /** False when the directory is missing on disk: shown, but not chosen (canvas 44f). */
  exists?: boolean
  /** The provider whose sessions run under it. Absent from an older Mac: Claude's. */
  provider?: string
}

/** One row of `GET /api/claude-dirs` (Mac only). Mirrors `server/src/claudeDirs/service.ts`. */
export interface ClaudeDirInfo extends ClaudeDirName {
  /** Absolute; the path in effect, `ORBITAL_CLAUDE_DIR`'s when that overrides it. */
  path: string
  overriddenByEnv: boolean
  isDefault: boolean
  /** The directory is on disk now. */
  exists: boolean
  /** The provider whose sessions run under it. Absent from an older Mac. */
  provider?: string
  /** The signed-in account's e-mail, when the directory's `.claude.json` names one. */
  account: string | null
}

/**
 * A recent tool call. Includes the tool name and an optional summary derived
 * from its input (a path, command, pattern, etc.). Mirrors
 * `server/src/transcript/recentTools.ts`.
 */
export interface RecentTool {
  name: string
  /** Absent from an older server or group member: read it through `recentToolKind`. */
  kind?: ToolActionKind
  summary: string | null
  at: number
}

/** The member of the device group a session runs on: `MachineRef` in `shared/src/remote/device.ts`. */
export type { MachineRef }
/** The `/context` report as data: `ContextReport` in `shared/src/contextReport.ts`. */
export type { ContextReport }

export interface ApiSession {
  id: string
  cwd: string
  title: string
  firstAt: number | null
  lastAt: number | null
  messageCount: number
  source: SessionSource
  /** The provider's own word for it. */
  permissionMode: string | null
  model: string | null
  resolvedModel: string | null
  /**
   * Context tokens at the end of the session's last turn, or null when it was
   * never measured — the numerator of the map's context arc (spec
   * `context-fill-arc`). Only sessions Orbital runs itself ever carry one; a
   * terminal session's is permanently null, the indexer having no usage to
   * read. Mirrors `server/src/api/shape.ts`.
   *
   * Optional here for the same reason as `pendingDecision`: the server always
   * sends the field, absent and null mean the same thing to every reader, and
   * requiring it would rewrite every session fixture in the suite.
   */
  contextUsedTokens?: number | null
  /** The provider whose agent runs the session. No control may go by it: ask `sessionHas`. Absent from an older Mac. */
  provider?: string
  /** What to call it, for one this build does not know (`isKnownProvider`): `providerNameOf(provider, providerName)`. Absent from an older Mac. */
  providerName?: string
  /** How hard the model was asked to think, in the provider's own word, or null. Absent from an older Mac. */
  effort?: string | null
  /** What can be done with the session, read through `sessionHas`. Absent from an older Mac. Mirrors `server/src/api/shape.ts`. */
  capabilities?: Partial<Capabilities>
  /**
   * The context window of the model that ran, as the Mac running the session
   * knows it, or null. What `contextWindowFor` tries first: the Mac showing
   * the session — a group member, or the phone's Mac — may never have run that
   * model. Absent from an older Mac. Mirrors `server/src/api/shape.ts`.
   */
  contextWindow?: number | null
  /**
   * The window the session compacts against, as the CLI last said, or null.
   * Absent from an older Mac. Mirrors `server/src/api/shape.ts`.
   */
  compactWindow?: number | null
  /**
   * When the session's kept `/context` report was taken (epoch ms), or null
   * when the Mac keeps none — the newer of a typed `/context` and one taken
   * from the context read-out. Absent from an older Mac, which keeps none and
   * has no route to ask (spec 2026-11-19-context-report-dialog-design §
   * Opening it from the context read-out). Mirrors `server/src/api/shape.ts`.
   */
  contextReportAt?: number | null
  /**
   * When the user pinned this session (epoch ms), or null. A pinned session
   * stays on the map even once it has ended (spec
   * 2026-09-20-pinned-sessions-design, spec
   * 2026-09-24-sessions-end-only-by-hand-design § 3). A time rather than a
   * flag because the sidebar's PINNED section keeps pin order. Mirrors
   * `server/src/api/shape.ts`.
   *
   * Optional here for the same reason as `contextUsedTokens`: the server
   * always sends the field, absent and null mean the same thing to every
   * reader, and requiring it would rewrite every session fixture in the suite.
   */
  pinnedAt?: number | null
  /**
   * When the user ended this session (epoch ms), null while it is open and
   * for every terminal session, whose end is its CLI exiting rather than a
   * stamp (spec 2026-09-24-sessions-end-only-by-hand-design § 1).
   * Mirrors `server/src/api/shape.ts`.
   *
   * Optional here for the same reason as `pinnedAt`.
   */
  endedAt?: number | null
  /**
   * When a server restart cut this session's turn short (epoch ms), null
   * otherwise (spec 2026-09-21-session-autoheal-design). The session itself
   * was resumed and holds its whole context; what is missing is the rest of
   * that one turn. Cleared the next time it runs a turn. Mirrors
   * `server/src/api/shape.ts`.
   *
   * Optional here for the same reason as `pinnedAt`: the server always sends
   * the field, absent and null mean the same thing to every reader, and
   * requiring it would rewrite every session fixture in the suite.
   */
  interruptedAt?: number | null
  /**
   * The group the session is in (spec 2026-12-29-galaxy-design); an ended
   * session still names its own. Read it through `lib/galaxies.ts`, which
   * knows when a group is shown. Absent from an older Mac.
   */
  galaxy?: SessionGalaxy | null
  /** The session that started this one. Absent from an older Mac. */
  spawnedBy?: string | null
  /**
   * The crew the session leads (spec 2026-12-29-crew-design). `status` is then
   * the whole crew's: what is about the lead alone reads `ownStatus`
   * (`lib/crew.ts`). Absent for a session that leads none.
   */
  crew?: CrewSummary
  /** The lead of the crew the session is a member of. A member is in no list; it is read from its lead. */
  crewLeadId?: string
  tagIds: number[]
  status: SessionStatus
  /**
   * `working`, but only because of `subagents`: the session's own turn is
   * over and it is waiting for what it launched, which comes back without the
   * human doing anything. The readout says `WAITING FOR AGENT` rather than
   * counting it as a fifth state — see `server/src/api/shape.ts`.
   *
   * Optional here for the same reason as `interruptedAt`: absent and false
   * mean the same thing to every reader.
   */
  awaitingSubagents?: boolean
  /**
   * The list and its upserts carry the running subagents (the map's moons);
   * `GET /api/sessions/:id` carries every one the session has had, and the
   * store keeps the ended ones it learnt that way across later upserts
   * (`mergeListed`). So the selected session holds its whole history, any
   * other only what runs. An older Mac sends every agent in the list too.
   */
  subagents: Subagent[]
  /**
   * The other member of the device group this session runs on; absent for a
   * session of this device (`deviceOf` in `lib/devices.ts`).
   */
  machine?: MachineRef
  /**
   * How many subagents the session has had, ended included, however many
   * `subagents` holds. Absent from an older Mac: fall back to
   * `subagents.length`, which is the whole history there.
   */
  subagentCount?: number
  /**
   * Background tasks — shell, monitor, workflow, MCP task — in start order
   * (spec 2026-09-28-background-tasks-design § 2), held the way `subagents`
   * is: the running ones for every session, the whole history for the
   * selected one. Optional for the same reason as `interruptedAt`: absent
   * and empty mean the same thing to every reader, and requiring it would
   * rewrite every session fixture.
   */
  backgroundTasks?: BackgroundTask[]
  /** How many background tasks the session has had, ended included; `subagentCount`'s fallback applies. */
  backgroundTaskCount?: number
  /**
   * The last 30 tool calls this session has made, in order. Used by
   * Archipelago ships and Desk cards to show the latest call (spec
   * 2026-10-01-map-themes-design § 5). Empty for terminal sessions and when
   * no tool has been called yet. Mirrors `server/src/api/shape.ts`.
   *
   * Optional here for the same reason as `backgroundTasks`: the server
   * always sends the field, absent and empty mean the same thing to every
   * reader, and requiring it would rewrite every session fixture.
   */
  recentTools?: RecentTool[]
  /**
   * The question this session is blocked on, or null. Part of the session
   * snapshot precisely so a reload does not lose it (spec:
   * 2026-09-20-interactive-decisions-design § State and lifecycle) — the
   * `decision_pending` WS event is only heard by a tab that was already
   * connected. Mirrors `server/src/api/shape.ts`.
   *
   * Optional here (like `Tag.anchor_*`): the server always sends the field,
   * but absent and null mean the same thing to every reader, and requiring
   * it would rewrite every session fixture in the suite for no signal.
   */
  pendingDecision?: PendingDecision | null
  /**
   * Where this session's `cwd` sits in git right now, or null when it is not
   * inside a repository (spec 2026-09-22-git-location-indicator-design). The
   * live state of the directory, not a record of the session — an ended
   * session reads whatever its folder is on today (adr
   * `git-location-is-ambient-not-recorded`). Mirrors
   * `server/src/api/shape.ts`.
   *
   * Optional here for the same reason as `pendingDecision`: the server always
   * sends the field, and absent and null mean the same thing to every reader.
   */
  git?: GitLocation | null
  /**
   * The working-tree root the session works in now — the last `cwd` its
   * transcript recorded, resolved to its tree's root (spec
   * 2026-10-07-live-working-tree-design § 2). `cwd` stays the session's home
   * and keeps every other use; the header shows this as its path. `git` and
   * `branch` describe this tree. Optional because an older server does not
   * send it; read it through `workingDirOf`. Mirrors `server/src/api/shape.ts`.
   */
  workingDir?: string
  /**
   * The trees running subagents work in, other than `workingDir`, most
   * recently started first (spec § 2). Empty for an ended session. Optional
   * because an older server does not send it; absent reads as empty.
   * Mirrors `server/src/api/shape.ts`.
   */
  otherTrees?: OtherTree[]
  /**
   * How far this session's working tree has got: line changes against the
   * parent branch and the branch's pull request (spec
   * 2026-09-30-branch-pr-and-line-changes-design § The wire). Each half is
   * present only while its setting is on and a reading exists; the key is
   * absent otherwise. Live state of a directory, like `git`. Mirrors
   * `server/src/api/shape.ts`.
   */
  branch?: BranchStatus
  /**
   * The pull request a DONE session handed its work over in (spec
   * 2026-12-30-done-says-pull-request-design). Absent while switched off,
   * without a pull request, and from an older Mac. Mirrors
   * `server/src/api/shape.ts`.
   */
  delivery?: SessionDelivery
  /**
   * The editor open on this session's workspace right now, or null when there
   * is none (spec 2026-09-23-ide-bridge-design). Live state of a directory
   * rather than a fact about the session, exactly as `git` is — two sessions in
   * one workspace always read the same selection (adr
   * `orbital-speaks-to-the-ide-itself`). Mirrors `server/src/api/shape.ts`.
   */
  ide?: IdeContext | null
  /**
   * Every connected editor with this session's workspace open, the one `ide`
   * names first and the rest by last use — one Open in row each in a path's
   * menu (spec 2026-11-02-bare-file-names-and-path-menu-design § Every editor,
   * not just the last used). Optional: an older server does not send it, and
   * then `ide` is the only editor known. Mirrors `server/src/api/shape.ts`.
   */
  ides?: IdeEditor[]
  /**
   * The compaction running in this session right now, or null — only ever
   * set for a session Orbital runs (spec 2026-09-28-context-compaction-design
   * § Live state). Mirrors `server/src/api/shape.ts`.
   *
   * Optional here, like every other snapshot field added after the fixtures.
   */
  compacting?: { startedAt: number; trigger: 'manual' | 'auto' } | null
  /**
   * The newest compaction failed and nothing has moved on from it yet — no
   * success, no new turn. Survives a restart; opening the session does not
   * clear it. Mirrors `server/src/api/shape.ts`.
   */
  lastCompactionFailed?: { at: number } | null
  /**
   * The newest compaction the server saw succeed in this process, for the
   * map's short `compacted · 186k → 22k` caption. Mirrors
   * `server/src/api/shape.ts`.
   */
  lastCompacted?: { at: number; preTokens: number | null; postTokens: number | null } | null
  /**
   * The rewind picked and not sent yet, or null: `hiddenCount` is the N the
   * client counted at pick time, `text` the picked message's. While it is
   * set the session reads `needs_input` and the transcript ends before the
   * picked message. Mirrors `server/src/api/shape.ts` (spec
   * 2026-09-29-rewind-design § Pending rewind).
   */
  rewindPending?: { hiddenCount: number; text: string } | null
  /**
   * Why Orbital started this session, or null. `harness_draft` is a harness
   * template's drafting conversation: shown on the map while it is open,
   * never in any list, history or picker. Mirrors `server/src/api/shape.ts`.
   */
  purpose?: 'harness_draft' | 'crew_member' | null
  /**
   * The session's harness stands at a gate: `waiting` is NEEDS YOUR OK (the
   * status then reads `needs_input`), `reviewing` is REVIEWER READING.
   * Mirrors `server/src/api/shape.ts` (spec 2026-10-02-harness-redesign-design § 2).
   */
  harnessGate?: HarnessGate | null
  /**
   * Where the live harness stands: `index` is the first step not done
   * (0-based), `total` the step count, `index === total` once every step is
   * done; null without a harness. Mirrors `server/src/api/shape.ts` (spec
   * 2026-10-05-mobile-next-design § 1 Server).
   */
  harnessStep?: { index: number; total: number } | null
  /**
   * The session's progress list as a figure: `done` of the `total` items not
   * dropped, and `frozen` — since `frozenAt` — once a harness was attached
   * and took its place, for good. Null for a session started without a list,
   * before its first is written, and while the Mac's Labs switch is off;
   * absent from a Mac older than the feature. The list itself is
   * folded from the `progress_write` calls in the transcript
   * (`@orbital/shared/progress`). Mirrors `server/src/api/shape.ts` (spec
   * 2026-11-09-progress-list-design).
   */
  progress?: { done: number; total: number; frozen: boolean; frozenAt: number | null } | null
  /**
   * How many standing notes the agent kept for the user in this session: a
   * number (0 once every note is deleted) whenever the session has had a
   * note and the Mac's Labs switch is on; null otherwise, absent from a Mac
   * older than the feature. The notes themselves come from `GET /api/sessions/:id/notes`.
   * Mirrors `server/src/api/shape.ts` (spec 2026-12-12-session-notes-design).
   */
  noteCount?: number | null
  /**
   * The session's armed alert and the agent's proposals (spec
   * 2026-12-21-armed-alert-design): null while the Mac's Labs switch is off
   * and for a session Orbital does not run, which has no bell; absent from
   * a Mac older than the feature. Mirrors `server/src/api/shape.ts`.
   */
  alert?: SessionAlert | null
  /**
   * The session ran out of a plan limit and waits for its window to reset,
   * or null (spec 2026-10-03-usage-limits-design § 1). While it waits the
   * status is `idle`; the wait is a label on it, like `interruptedAt`, not a
   * status of its own. Mirrors `server/src/api/shape.ts`.
   *
   * Optional here, like every other snapshot field added after the fixtures.
   */
  limitWait?: LimitWait | null
  /**
   * The Claude directory (`claude_dirs.id`) the session belongs to (spec
   * 2026-10-04-multiple-claude-directories-design § 6). Optional: absent
   * from a Mac from before the feature, and from the fixtures.
   */
  claudeDirId?: number
  /**
   * The session's latest turn ended on a lost login of its profile, and it
   * continues once that login is back (spec 2026-10-21-log-in-from-orbital-design
   * § 3, § 7), or null. A label on the session, like `limitWait`: NEEDS INPUT
   * while the login is lost, the limit wait's quiet rest while it `running`.
   * Optional: absent from an older Mac and from the fixtures. Mirrors
   * `server/src/api/shape.ts`.
   */
  loginWait?: LoginWait | null
  /**
   * A worktree launch's setup (spec 2026-11-09-worktree-setup-in-background-design):
   * present only for a session launched into a worktree by a Mac that sets it
   * up in the background. While it is there and not `ready` the session has
   * no process and `status` reads `idle`; `pendingSetup` and
   * `sessionStateKey` take it first. Optional: absent from an older Mac and
   * from the fixtures.
   */
  setup?: SessionSetup
}

/** Which login a profile can lose: its Claude account, or its Claude Design sign-in (spec 2026-10-21-log-in-from-orbital-design § 7). */
export type LoginKind = 'claude' | 'design'

/** `ApiSession.loginWait` (spec § 7). `startedBy` names the device a running login was started from. */
export interface LoginWait {
  kind: LoginKind
  claudeDirId: number
  running: boolean
  startedBy: string | null
}

/**
 * One login run, the running one or the last that ended, per profile and
 * kind (spec 2026-10-21-log-in-from-orbital-design § 7). Mirrors
 * `server/src/login/`.
 */
export interface LoginRun {
  kind: LoginKind
  claudeDirId: number
  state: 'running' | 'succeeded' | 'failed'
  /** `browser` while the browser path can still finish it; `code` once only a code can; `checking` after a code was handed over. */
  step: 'browser' | 'code' | 'checking'
  /** Started from another device: no browser opens on the Mac, only the code finishes it. */
  manualOnly: boolean
  /**
   * Local start only: the page to open, and to open again. Claude Design's
   * localhost-callback URL, or the login page of another provider.
   */
  url: string | null
  /** The page that shows a code, or with `userCode` the one that asks for it. */
  manualUrl: string | null
  /** The code to type in at `manualUrl`; nothing comes back to paste. Absent from an older Mac. */
  userCode?: string | null
  manualFirst: boolean
  /** null deviceId = the Mac itself. `name` is what the canvas shows ("Pixel 8"). */
  startedBy: { deviceId: string | null; name: string }
  /** failed: the sentence to show. */
  message: string | null
  /** succeeded: the account now logged in. */
  account: string | null
  /** Sessions on the profile's continuation list for this kind (spec § 3). */
  waiting: { sessionId: string; title: string }[]
  startedAt: string
  endedAt: string | null
}

/**
 * A profile's logins: `GET /api/claude-dirs/:id/login`, the other three
 * login routes' answer, and every event on `claude-dir-logins` (spec § 7).
 * `read` is false until a status read answered; the rest of its half is that
 * answer.
 */
export interface ProfileLogin {
  claudeDirId: number
  /** The profile's name ("Work"), from the Mac it lives on: another device knows no names of its profiles. */
  name: string | null
  /** Whose account it is. Absent from an older Mac: Claude's. */
  provider?: string
  /** `needed` false: the provider is set up to run without a login. Absent for Claude's. */
  account: { read: boolean; loggedIn: boolean; email: string | null; orgName: string | null; plan: string | null; needed?: boolean }
  design: { read: boolean; available: boolean; signedIn: boolean }
  runs: { claude: LoginRun | null; design: LoginRun | null }
  /** False when the Mac knows no Claude executable: Log in is disabled. */
  cliAvailable: boolean
}

/** A lost login, as its transcript notice carries it (spec § 7). The parser does not know the profile: `claudeDirId` null. */
export interface LoginLostNotice {
  kind: LoginKind
  claudeDirId: number | null
  email: string | null
  neverLoggedIn: boolean
}

/** A login restored, live only like `limit_reset` (spec § 7): the divider the notice folds into. */
export interface LoginRestoredNotice {
  kind: LoginKind
  email: string | null
  previousEmail: string | null
  continued: boolean
}

/**
 * A session's wait for a plan limit to reset. `willContinue` is the server's
 * answer to "will something be sent at the reset" — the setting, the wait's
 * own Cancel and the queued messages, read together. `queued` are the
 * messages the user wrote during the wait, in order; they go out at the
 * reset. Mirrors `server/src/types.ts`.
 */
export interface LimitWait {
  resetsAt: string
  windowKind: string
  windowLabel: string
  cancelled: boolean
  willContinue: boolean
  queued: string[]
  /**
   * The Mac's auto-continue setting and continuation text as the wait was
   * published, for a client that cannot read the settings (the phone).
   * Absent from a Mac older than spec 2026-10-05-mobile-next-design § 5.
   */
  autoContinue?: boolean
  continueText?: string
}

/**
 * A fired wait, as its divider reads it. Published live only — nothing in
 * the transcript file carries it, so a reload does not show it. Mirrors
 * `server/src/types.ts`.
 */
export interface LimitResetNotice {
  /** The window's reset, not the moment the wait fired. */
  resetsAt: string
  windowLabel: string
  /** Something was sent: the queued messages or the continuation text. */
  continued: boolean
  sent: string | null
}

/** The server's grading of a window; anything else it sends reads as `normal`. */
export type LimitSeverity = 'normal' | 'warning' | 'critical'

/** One row of the plan's usage, in the server's order (spec § 2 "Content"). */
export interface LimitWindow {
  kind: string
  label: string
  /** What the window covers, when the server names it ("all models"). */
  scope?: string | null
  percent: number
  resetsAt: string | null
  severity: string
  /** When it runs out at the current pace; absent from an older Mac, null when there is none to give. */
  estimate?: LimitEstimate | null
}

/**
 * A window's run-out estimate (spec 2026-10-20-limit-suns-design § 2).
 * `runsOutAt` is ISO when the limit runs out before the reset at this pace,
 * null when it lasts until the reset. `basis`: `recent` is the slope over
 * the recent readings, `window` the window's average so far.
 */
export interface LimitEstimate {
  runsOutAt: string | null
  basis: 'recent' | 'window'
  /** A spent window: ISO of the first reading that found it at the limit. */
  ranOutAt?: string
}

/** Extra usage; money in the currency's minor units. */
export interface ExtraUsage {
  enabled: boolean
  usedCredits: number | null
  monthlyLimit: number | null
  percent: number | null
  currency: string | null
}

/** One session waiting for a reset, as the limits view lists it. */
export interface LimitsWaitRow {
  sessionId: string
  title: string
  resetsAt: string
  windowLabel: string
  willContinue: boolean
}

/**
 * `GET /api/limits` and the `limits` topic's frames: one reading per
 * configured Claude directory, in the directories' order (spec
 * 2026-10-04-multiple-claude-directories-design § 5). Mirrors
 * `server/src/limits/logic.ts`.
 */
export interface LimitsSnapshot {
  dirs: ClaudeDirLimits[]
}

/** One Claude directory's plan limits. */
export interface ClaudeDirLimits {
  /** `claude_dirs.id`, on the device the directory is on. */
  id: number
  name: string
  /** Whose plan it is. Absent from an older Mac: Claude's. */
  provider?: string
  /** The account's e-mail, lower-cased; null when unknown, absent from an older Mac. */
  account?: string | null
  /**
   * The account and its organization, `accountUuid:organizationUuid`: one
   * e-mail can belong to two organizations, each with its own plan. Null
   * when unknown, absent from an older Mac.
   */
  accountId?: string | null
  /** The account's plan (`pro`, `max`, …); null when unknown, absent from an older Mac. */
  plan?: string | null
  /** Another member's directory, merged into this Mac's answer; absent on the Mac's own. */
  machine?: MachineRef
  /** False under an API key, or for an account with no plan windows (billed by usage). */
  tracked: boolean
  readAt: string | null
  /** The last read failed; what is shown is the one before it. */
  stale: boolean
  windows: LimitWindow[]
  extraUsage: ExtraUsage | null
  waits: LimitsWaitRow[]
}

/** Where the caret is, and what is selected under it. */
export interface IdeSelection {
  /** Absolute, as the extension reports it. */
  filePath: string
  /** 1-based, so it matches what the editor's gutter shows. */
  lineStart: number
  lineCount: number
  /** null when the caret moved and nothing is selected. */
  text: string | null
}

/**
 * The editor covering a session's workspace. Mirrors
 * `server/src/ide/protocol.ts` — the two must move together.
 */
export interface IdeContext {
  /** As the lock reports it: the product (`WebStorm`), not the vendor. */
  ideName: string
  workspaceRoot: string
  selection: IdeSelection | null
}

/**
 * One connected editor with a session's workspace open. `id` is what
 * `POST /api/sessions/:id/ide/open-file` takes to address it; opaque here.
 * Mirrors `IdeEditor` in `server/src/ide/protocol.ts`.
 */
export interface IdeEditor {
  id: string
  ideName: string
  workspaceRoot: string
}

/** How severe the editor thinks one of its findings is. */
export type IdeDiagnosticSeverity = 'error' | 'warning' | 'info' | 'hint'

/**
 * One of the editor's own findings — an inspection no test run reports
 * (spec § Talking back to the editor). `line` is 1-based, like a selection's.
 */
export interface IdeDiagnostic {
  filePath: string
  line: number
  severity: IdeDiagnosticSeverity
  message: string
  source: string | null
}

/**
 * The facts the header's git suffix is drawn from. The mark is not on the
 * wire: the browser picks trunk (default branch or detached), fork (any other
 * branch) or tree (worktree) from these three flags, so the canvas can change
 * its vocabulary without the server moving (canvas `Feature - Git worktree`
 * 1e, M1).
 */
export interface GitLocation {
  /** Branch name, or the abbreviated sha when `detached`. */
  ref: string
  detached: boolean
  worktree: boolean
  /** Always false for a worktree or a detached HEAD, which draw their own mark. */
  defaultBranch: boolean
  /** A worktree's main checkout, absolute; absent elsewhere and from an older Mac. */
  main?: string
}

/**
 * A tree running subagents work in, other than the session's own (spec
 * 2026-10-07-live-working-tree-design § 2). Mirrors `server/src/api/shape.ts`.
 */
export interface OtherTree {
  /** The working-tree root. */
  root: string
  /** Where that root sits in git, read the same way as the session's own. */
  git: GitLocation | null
  /** The running subagents' short task descriptions — the `Agent` call's `description`. */
  agents: string[]
}

/** Where a session works now: `workingDir`, or its home when the server did not say. */
export function workingDirOf(session: Pick<ApiSession, 'cwd' | 'workingDir'>): string {
  return session.workingDir ?? session.cwd
}

/** Mirrors `server/src/git/branchStatus.ts`. */
export interface LineCounts {
  added: number
  removed: number
}

export interface BranchLines {
  /** The branch the count is taken against; null: no parent, uncommitted only. */
  parent: string | null
  committed: LineCounts
  uncommitted: LineCounts
}

export interface BranchPr {
  number: number
  url: string
  state: 'open' | 'draft' | 'merged' | 'closed'
  review: 'approved' | 'changes_requested' | 'review_required' | null
  /** Null: the PR has no checks at all. */
  checks: { passed: number; failed: number; pending: number } | null
  /** The PR's base branch — the parent the line count is taken against. */
  base: string
}

export interface BranchStatus {
  lines?: BranchLines
  pr?: BranchPr
}

/** `GET /api/gh-status`. `brew` is absent from a Mac older than the report-to-GitHub change. */
export interface GhStatusAnswer {
  status: GhAvailability
  brew?: boolean
}

/** `GET /api/gh-status`: whether the PR switch can be on, and if not, why. */
export type GhAvailability = 'ready' | 'missing' | 'logged_out'

/**
 * One option row of an `AskUserQuestion` question. `preview` is what the
 * focused row reveals below the block; most options do not carry one.
 * Mirrors the SDK's `AskUserQuestionInput`.
 */
export interface QuestionOption {
  label: string
  description: string
  preview?: string
}

/** One question of an `AskUserQuestion` call: 2–4 options, single or multi. */
export interface QuestionSpec {
  question: string
  /** The chip over the question — capped and uppercased by the card. */
  header: string
  options: QuestionOption[]
  multiSelect: boolean
}

/** The tool call's input as the SDK delivers it: 1–4 questions. */
export interface AskUserQuestionInput {
  questions: QuestionSpec[]
}

/**
 * What surface a parked decision needs. Mirrors `DecisionKind` in
 * `server/src/runner/runner.ts` — this repo has no shared types package, so
 * the two must move together.
 */
export type DecisionKind = 'question' | 'permission' | 'plan' | 'view'

/**
 * A decision the session is blocked on — the CLI is inside a `canUseTool`
 * call and nothing moves until the browser answers.
 *
 * `id` IS the blocked tool_use's `toolUseId`, which is what lets a transcript
 * card recognise itself as the pending one without any extra correlation
 * state.
 *
 * A union rather than one widened interface: the two arms are answered
 * through different endpoints' bodies and drawn by different components, and
 * only the `question` arm has `input.questions` at all. Narrowing on `kind`
 * is what stops a permission prompt being read as a question — which on the
 * server would mean merging an `answers` key into a shell command
 * (spec 2026-09-23-permission-and-plan-decisions-design).
 */
export type PendingDecision = PendingQuestionDecision | PendingVerdictDecision | PendingViewDecision

export interface PendingQuestionDecision {
  id: string
  kind: 'question'
  input: AskUserQuestionInput
  createdAt: number
}

/** The answer to a `PendingVerdictDecision`. Mirrors `server/src/types.ts`. */
export interface DecisionVerdict {
  approved: boolean
  /** What the model reads back from a refusal. */
  message?: string
  /** A yes for the rest of the session, where the ask offered it (`offersSession`). */
  forSession?: boolean
}

/** A permission prompt or a plan approval: answered yes/no, not in words. */
export interface PendingVerdictDecision {
  id: string
  kind: 'permission' | 'plan'
  /** The tool's own input, verbatim — `{plan}` for a plan approval. */
  input: Record<string, unknown>
  createdAt: number
  /** The tool being asked about. */
  toolName?: string
  /** What the call would do. Absent from an older server: read it through `actionOf`. */
  action?: ToolAction
  /**
   * The CLI bridge's own prompt copy, when it sent any. Preferred over
   * anything reconstructed here: the bridge writes the sentence the terminal
   * shows, and two hosts wording the same ask differently is how they come to
   * disagree about what a tool is about to do.
   */
  title?: string
  displayName?: string
  description?: string
  /** The CLI flagged this ask as one no stray keystroke may approve. */
  defaultToNo?: boolean
  /** The agent takes a yes for the rest of the session too (`DecisionVerdict.forSession`). Mirrors `server/src/types.ts`. */
  offersSession?: boolean
  /** What of the ask lies outside the agent's sandbox, for an agent that has one. Mirrors `server/src/runner/runner.ts`. */
  crossing?: Crossing
}

/**
 * A generated view that waits on the user (spec
 * 2026-11-18-generated-views-design): the session waits as it does on a
 * question, and a message typed meanwhile answers the view. Answered from
 * the view itself, never through a decision route's body.
 */
export interface PendingViewDecision {
  id: string
  kind: 'view'
  input: { viewId: string; title: string }
  createdAt: number
  toolName: typeof VIEW_TOOL
  /** The view's title. */
  title: string
}

/**
 * How loudly a notice row speaks — the SDK's own vocabulary. Mirrors
 * `server/src/types.ts`.
 */
export type NoticeLevel = 'info' | 'notice' | 'suggestion' | 'warning'


/**
 * What one compaction left behind (spec 2026-09-28-context-compaction-design).
 * A figure the CLI did not report is null, never estimated. Mirrors
 * `server/src/types.ts`.
 */
export interface CompactionMark {
  outcome: 'success' | 'failed'
  trigger: 'manual' | 'auto'
  preTokens: number | null
  postTokens: number | null
  durationMs: number | null
  /** Success only. */
  summary?: string
  /** Failure only: verbatim, null when the CLI gave no reason. */
  error?: string | null
}

export interface ChatMessage {
  id: string
  /**
   * `thinking` is Claude's reasoning block, published ahead of any prose or
   * tool call for the turn. Its own role rather than a flag on `assistant`
   * or a side array, because the transcript renders it as a distinct block
   * interleaved in publish order with everything else. Mirrors
   * `server/src/types.ts`. See
   * `docs/superpowers/specs/2026-09-22-subagent-transcript-panel-design.md` § 7.
   *
   * `notice` is the CLI speaking for itself rather than through the model —
   * a locally-answered slash command's output (`/context`, `/usage`, `/mcp`),
   * a hook's feedback. Rendered by `NoticeRow`, never by `MessageView`.
   *
   * `compaction` is the permanent mark a context compaction leaves, its facts
   * in `compaction`. Rendered by `CompactionMark`; never a bubble, never
   * folded into a tool run.
   *
   * `rewind` is the divider where the transcript passes a rewind, its count
   * in `rewind` (null for one done in the terminal). A mark like
   * `compaction` (spec 2026-09-29-rewind-design).
   *
   * `harness` is client-only, never on the wire: an event of the session's
   * harness log laid into the transcript where it happened, its line in
   * `text` (`withHarnessRows`, canvas 30b). A dashed ◆ row.
   *
   * `progress` is client-only too: a call of the progress list's tool that
   * wrote, changed or replaced the list, or Orbital's mark where a harness
   * froze it, its facts in `progressRow` (`withProgressRows`, canvas 67d).
   */
  role: 'user' | 'assistant' | 'thinking' | 'tool_use' | 'tool_result' | 'notice' | 'compaction' | 'rewind' | 'harness' | 'progress'
  /** `progress` rows only (client-only): what the row says. */
  progressRow?: ProgressRow
  /**
   * The transcript entry this message came from — what a rewind names. On
   * every message read from the file and every live one whose frame carried
   * it; the user's own turn gets it from the send response. Mirrors
   * `server/src/types.ts`.
   */
  uuid?: string
  /** A message the CLI folded into a running turn: the uuid it was sent under. Mirrors `server/src/types.ts`. */
  sentUuid?: string
  /** `user` rows only: can be picked as a rewind target. Absent means not. */
  rewindable?: true
  /**
   * `user` rows only: Orbital sent this on a harness's account (kickoff,
   * sent on, nudge, reviewer findings) — draw it as a dashed ◆ row, never a
   * bubble. `step` is 0-based. Mirrors `server/src/types.ts` (spec
   * 2026-10-02-harness-redesign-design § 3).
   */
  harnessMessage?: { kind: HarnessMessageKind; step: number }
  /**
   * `user` rows only: another session sent this, not the user. Orbital knows it
   * from its own record of the delivery, never from the text. Absent from an older
   * Mac. Mirrors `server/src/types.ts`.
   */
  fromSession?: SenderSession
  /** A line about the crew, laid in where it happened (`withCrewRows`); no transcript holds one. */
  crewLine?: CrewLine
  /**
   * The `cwd` of the transcript entry this message came from — what a
   * relative path in it is resolved against when pressed (spec
   * 2026-10-07-live-working-tree-design § 4). Absent from an older server and
   * on messages Orbital makes itself. Mirrors `server/src/types.ts`.
   */
  cwd?: string
  text?: string
  toolName?: string
  toolInput?: unknown
  /**
   * `tool_use` rows only: what the call does. Absent from an older server:
   * read it through `actionOf` (`shared/src/toolActions.ts`). Mirrors
   * `server/src/types.ts`.
   */
  action?: ToolAction
  toolUseId?: string
  timestamp?: string
  /** Resolved model that produced this assistant message. */
  model?: string
  /**
   * A user turn's machine wrapping (slash-command expansion, system
   * reminders), split off server-side so `text` is only what the human
   * typed. Folded behind a chip in `MessageView` (spec:
   * 2026-09-18-transcript-folding-design). `walkthrough` is the turn's own
   * walkthrough tag, read from a top-level block only. Mirrors
   * `server/src/types.ts`.
   */
  command?: {
    name: string | null
    body: string
    blocks: number
    walkthrough?: WalkthroughTag
  }
  /** tool_result only: the block carried `is_error: true`. */
  isError?: boolean
  /**
   * tool_result of a call that was to make a picture, where the provider
   * tells this only once it is over: where the file is, what was drawn, and
   * that it was not because the plan's limit is reached. Mirrors
   * `server/src/types.ts`.
   */
  picture?: { path?: string; prompt?: string; limit?: { resetsAt: string | null } }
  /**
   * `orbital`: `text` is Orbital's own sentence about what happened, for a
   * provider that did not say. It is never quoted as the provider's. Absent:
   * the words are the provider's or the tool's. Mirrors `server/src/types.ts`.
   */
  saidBy?: 'orbital'
  /**
   * tool_result of an `AskUserQuestion` only: the answers, keyed by the exact
   * question text, as the CLI recorded them. Absent from an older Mac, and
   * when the CLI recorded none.
   */
  answers?: Record<string, string>
  /**
   * `notice` rows only. `command` is the slash command whose output this is
   * (`/context`), absent when the CLI did not name one. Mirrors
   * `server/src/types.ts`.
   *
   * `kind: 'limit_reset'` is Orbital's own row where a limit wait fired
   * (spec 2026-10-03-usage-limits-design § 1), its facts in `limitReset`.
   * Drawn as a divider, not as a printout.
   */
  notice?: {
    level: NoticeLevel
    command?: string
    /**
     * `move_failed`: a scheduled move to another folder did not happen
     * (canvas `Feature - Move session folder` 75e), drawn as 20c's printout
     * under ORBITAL and a `move` chip.
     */
    kind?: 'limit_reset' | 'login_lost' | 'login_restored' | 'move_failed' | 'alert'
    limitReset?: LimitResetNotice
    /**
     * `login_lost` and `login_restored` rows (spec 2026-10-21-log-in-from-orbital-design
     * § 3): the lost login, drawn as the four-state notice, and the divider a
     * restored one folds into. The row's `text` is the CLI's sentence.
     */
    login?: LoginLostNotice | LoginRestoredNotice
    /**
     * `kind: 'alert'` rows: an armed alert rang, or its moments were dropped
     * without ringing (spec 2026-12-21-armed-alert-design § 10). `text` is
     * the row's line ("Rang · finished step 2"). Mirrors `server/src/types.ts`.
     */
    alert?: AlertLogEntry
    /**
     * The live row while hooks hold the session (`live_notice`; canvas
     * `Feature - Stop hook`), drawn from this. A Mac that predates it sends
     * only `text`.
     */
    hook?: LiveHookNotice
    /**
     * `/context` answers only: the report as data, drawn as the summary row
     * and the report dialog (spec 2026-11-19-context-report-dialog-design).
     * Absent from an older Mac or CLI, where `text` is drawn as before.
     */
    contextReport?: ContextReport
  }
  /** `compaction` rows only. Mirrors `server/src/types.ts`. */
  compaction?: CompactionMark
  /** `rewind` rows only: N, or null for a rewind done in the terminal. Mirrors `server/src/types.ts`. */
  rewind?: { hiddenCount: number | null }
  /** Images this message carries — refs into the server's image store
   * (`GET /api/images/<ref>`), never bytes. Mirrors `server/src/types.ts`.
   * Spec: 2026-09-18-transcript-images-design. */
  images?: ImageRefEntry[]
  /**
   * Local-only provenance for the images above, keyed by ref — never on the
   * wire, never persisted. Set by `sendPrompt` on the optimistic turn and
   * carried across the WS replacement, which is the whole window in which the
   * transcript can caption a thumbnail (spec: 2026-09-20-composer-design
   * § The transcript side).
   */
  imageProvenance?: Record<string, ImageProvenance>
  /**
   * `assistant` rows only: what came of an answer that was cut off. Not in the
   * provider's history, so gone after a reload. Mirrors `server/src/types.ts`.
   */
  cutOff?: true
  /**
   * The row is still being streamed: its text is what the `delta` events
   * have delivered so far. Cleared when the complete block replaces it or
   * the turn ends. Never set on a message read from the file (spec:
   * 2026-09-24-streaming-output-design). Mirrors `server/src/types.ts`.
   */
  partial?: true
}

/** Walkthrough wire shape — mirrors server/src/walkthrough/types.ts (spec: 2026-09-23-walkthrough-design). */

/** A walkthrough turn's tag, as the parser reads it (spec § The wire format). Mirrors `server/src/walkthrough/tag.ts`. */
export type WalkthroughTag =
  | { kind: 'narrate' }
  | { kind: 'ask'; step: string; n: number | null }

/** How a later step treated an earlier step's work (spec § Blind alleys). */
export type FateKind = 'revised' | 'reverted'

/** A writing call as the transcript carries it, joined to its result; the browser builds the diff. */
export interface StepCall {
  call: ChatMessage
  result: ChatMessage | null
}

/** A later step that revised or reverted this step's work on `path`. */
export interface StepFate {
  kind: FateKind
  byStep: string
  path: string
}

/**
 * A run's direct writing calls, or one writing dispatch in it. `id` is the
 * `toolUseId` of its first writing call (falling back to that message's id),
 * stable while the transcript grows.
 */
export interface WalkthroughStep {
  id: string
  ordinal: number
  narration: string
  calls: StepCall[]
  folded: Record<string, number>
  subagent: { name: string; prompt: string; steps: WalkthroughStep[] } | null
  fate: StepFate[]
  durationMs: number | null
}

/** Everything between two steps: tool calls folded per tool, subagents that changed nothing, and what the agent said. */
export interface Gap {
  kind: 'gap'
  durationMs: number | null
  folded: Record<string, number>
  subagents: string[]
  said: string
}

/** Steps and gaps interleaved, in transcript order. */
export type TimelineEntry = { kind: 'step'; id: string } | Gap

/**
 * One path the session wrote: the steps that wrote it, whether it was
 * created, its last fate, and whether a call on it failed with no later
 * successful writing call on the same path (a retried failure is not open).
 */
export interface FileSummary {
  path: string
  steps: string[]
  created: boolean
  fate: FateKind | null
  notApplied: boolean
}

/** One intent the narration grouped steps under (spec § Narration). */
export interface NarrationIntent {
  title: string
  summary: string
  steps: string[]
  considered: string[]
  abandoned: boolean
}

/** The last finished narration, laid over the current steps. */
export interface Narration {
  intents: NarrationIntent[]
  /** Current steps no stored intent names — added since the narration. */
  staleSteps: number
}

/** Why the last narrate query failed (spec 2026-09-30-narrate-out-of-band-design § Failure). */
export type NarrationFailure = 'refused' | 'unparsable' | 'error'

/**
 * What the walkthrough page is built from. The spine is rebuilt from the
 * transcript on every request; the narration fields come from the stored
 * narration. `narration` is the last *finished* run's; `narrationPending`
 * says a newer run is in flight; `narrationFailure` is set exactly when
 * `narrationFailed` is.
 */
export interface Walkthrough {
  steps: WalkthroughStep[]
  timeline: TimelineEntry[]
  files: FileSummary[]
  narration: Narration | null
  narrationFailed: boolean
  narrationPending: boolean
  narrationFailure: NarrationFailure | null
  lastMessageId: string | null
}

/** `GET /api/sessions/:id/walkthrough/summary` — the header's entry control asks this; it is the same parse, smaller answer. */
export interface WalkthroughSummary {
  steps: number
  files: number
  blindAlleys: number
  subagents: number
}

/**
 * One stored transcript image: a pointer the browser turns into an
 * `<img src="/api/images/<ref>">`. `w`/`h` are the stored pixel size so the
 * box can be reserved before decode; null when the server couldn't sniff
 * them.
 */
export interface ImageRefEntry {
  ref: string
  w: number | null
  h: number | null
  bytes: number
}

/** One image or PDF of a session (`GET /api/sessions/:id/media`) — shared with the server and the phone. */
export type { MediaItem } from '@orbital/shared/media'

/**
 * Where an attachment came from — the composer's two desktop intakes (spec:
 * 2026-09-20-composer-design § Image intake) and the phone's two photo
 * buttons (spec 2026-10-02-mobile-app-design § 6.2). It decides the chip's
 * name and the transcript caption's: a paste is honestly `Clipboard image`,
 * never a made-up filename, while a dropped file or a photo wears its own.
 */
export type AttachmentSource = 'clipboard' | 'file' | 'camera' | 'gallery'

/**
 * An attachment that is not an image: the agent reads it by path (spec:
 * 2026-10-01-file-attachments-design). What the upload route answers for a
 * file it kept in the server's file store, and what the composer builds
 * itself for a desktop drop that already has a path. Mirrors
 * `server/src/files/store.ts`.
 */
export interface FileEntry {
  kind: 'file'
  path: string
  name: string
  bytes: number
}

/**
 * What the client knows about one sent image that the wire does not. An SDK
 * image block carries no name, so this is LOCAL-ONLY state: it exists on the
 * optimistic message and on the WS replacement that supersedes it, and is gone
 * after a reload — which is exactly why a history turn renders captionless
 * (spec § The transcript side).
 */
export interface ImageProvenance {
  name: string
  source: AttachmentSource
  /** A screenshot from the browser, whose line in the text is its caption. */
  fromBrowser?: true
}

/**
 * One attachment upload as the composer consumes it — the client mirror of
 * `POST /api/sessions/:id/attachments`. Shaped like `FilePreview`: the three
 * refusals are chip/hint-line states carrying a measured fact, not errors, so
 * `api.uploadAttachment` reads them out of the 413/415/400 bodies instead of
 * throwing. Only a status outside the contract is a real failure.
 */
export type AttachmentUpload =
  | { kind: 'ok'; entry: ImageRefEntry | FileEntry }
  /** `truncated` means the server stopped at its 2× wall — the size is a floor. */
  | { kind: 'too_large'; size: number; truncated: boolean }
  | { kind: 'not_image'; mediaType: string }
  | { kind: 'empty' }
  /** The session runs on another device of the group, which only an image reaches. */
  | { kind: 'not_on_device' }

/** One model as every Orbital surface consumes it. Duplicated from the
 * server's `server/src/models/catalog.ts` — this repo has no shared types
 * package, so the two declarations must be kept field-for-field in sync. */
export interface OrbitalModel {
  value: string
  resolvedModel: string
  family: string
  version: string
  shortVersion: string
  variant: string | null
  blurb: string
  contextWindow: number | null
}

/**
 * `POST /api/models/validate` — whether Claude Code will start on a model id
 * the SDK catalog does not list. `reason` is Claude Code's own sentence.
 */
export type ModelValidation =
  | { ok: true; model: string; resolvedModel: string | null; contextWindow: number | null }
  | { ok: false; model: string; reason: string }

export interface Tag {
  id: number
  name: string
  hue: number
  is_default: 0 | 1
  /**
   * The clump's stored home spot on the map, in world units — written when
   * the user drops a dragged body somewhere new; null (or absent, in old
   * fixtures) means the automatic circle layout places the tag. Both set or
   * both null; a half-set pair falls back to the automatic layout.
   */
  anchor_x?: number | null
  anchor_y?: number | null
}

export interface TagRule {
  id: number
  tag_id: number
  position: number
  enabled: 0 | 1
  condition: 'path_matches' | 'title_contains' | 'permission_is'
  pattern: string
}

/**
 * Mirrors `SubagentInfo` in `server/src/transcript/subagents.ts` —
 * the two must move together.
 */
export interface Subagent {
  id: string
  name: string
  state: 'materializing' | 'working' | 'idle' | 'needs_input' | 'ended'
  /**
   * The `Agent` tool_use this agent was launched from, when the SDK's
   * `task_started` carried one — `task_started.tool_use_id` is optional, so
   * this can be absent even for a real, running agent. It is what joins a
   * moon (or the parent transcript's own `Agent` row) back to its buffer:
   * `subagentMessages(sessionId, toolUseId)` and the
   * `subagent:<sessionId>:<toolUseId>` WS topic both key on it. A moon whose
   * `SubagentInfo` has none of this cannot be opened at all (spec
   * 2026-09-22-subagent-transcript-panel-design.md § 5) — it is decoration,
   * not a broken control.
   */
  toolUseId?: string
  /** Epoch ms when this agent was first seen. */
  startedAt: number
  /**
   * How the agent ended, from the SDK's own `task_notification` — absent
   * while it runs, and still absent if a `background_tasks_changed`
   * retirement closed it out with no notification to read a status from.
   */
  status?: 'completed' | 'failed' | 'stopped'
  /**
   * Epoch ms when this agent ended, stamped by the tracker wherever it sets
   * `state` to `'ended'` — the `task_notification`, the
   * `background_tasks_changed` retirement, and `feed()`'s `tool_result` on
   * the transcript path. Absent while it runs; a resume drops it along with
   * `status`.
   * Frozen at the first end, so the subagent list can show a finished row's
   * duration without opening its buffer (subagent list spec § 3).
   */
  endedAt?: number
}

/** What started a background task: `Bash` or `Monitor`, a `Workflow`, an MCP tool. */
export type BackgroundTaskKind = 'shell' | 'monitor' | 'workflow' | 'mcp'

/**
 * Mirrors `BackgroundTaskInfo` in `server/src/transcript/backgroundTasks.ts`
 * — the two must move together (spec 2026-09-28-background-tasks-design
 * § 2).
 */
export interface BackgroundTask {
  /** The SDK's `task_id` — what the stop and output routes key on. */
  id: string
  kind: BackgroundTaskKind
  label: string
  /** Shells and monitors only: the launching call's `command`. */
  command?: string
  /**
   * Shells only: what the agent said the shell is for — `wait` when it waits
   * for it to end, `keep` when it left it running (a dev server). Absent
   * reads as `wait`. A kept shell does not hold its session `working` (spec
   * 2026-10-08-kept-shells-design § 4).
   */
  intent?: 'wait' | 'keep'
  state: 'running' | 'ended'
  /** Once ended; absent when it ended without the SDK saying how — the list's "unknown". */
  status?: 'completed' | 'failed' | 'stopped'
  /** Shells and monitors only, read off the output file's closing line. */
  exitCode?: number
  startedAt: number
  endedAt?: number
  /** The launching call, which the transcript row joins on for `OUTPUT →`. */
  toolUseId?: string
  /** Whether there is an output file to open. */
  hasOutput: boolean
}

/** The body of `GET /api/sessions/:id/tasks/:taskId/output`: the file's tail and the byte range it covers. */
export interface TaskOutputTail {
  text: string
  start: number
  end: number
}

/**
 * The body of `GET /api/sessions/:id/subagents/:toolUseId/messages` — mirrors
 * `SubagentTranscript` in `server/src/transcript/subagents.ts`. `messages` is
 * in publish order; `droppedCount` is how many earlier ones the server's ring
 * buffer evicted to make room, for the panel's TRUNCATED chip (spec
 * `2026-09-22-subagent-transcript-panel-design.md` §§ 3, 9).
 */
export interface SubagentTranscript {
  messages: ChatMessage[]
  droppedCount: number
}

/**
 * The client's cap on an open panel's message list, evicted from the front —
 * the same number and the same rule as the server's ring buffer
 * (`MAX_SUBAGENT_MESSAGES` in `server/src/transcript/subagents.ts`, spec
 * § 3). Restated here rather than fetched because the two workspaces share
 * no runtime code; it is deliberately a copy that must move together, not a
 * client-side policy of its own.
 *
 * Without it the panel's list grew without bound off the WS while the
 * server's stayed at 2 000 — so a long run could render TRUNCATED's "buffer
 * 3,412 steps", a figure the buffer it is reporting on cannot produce.
 */
export const MAX_SUBAGENT_MESSAGES = 2000

/**
 * A tag's colour as a body: dots, rims, bars, borders and fills. Its hue is
 * the user's; lightness and chroma come from the colour theme's kind
 * (`--tb-l` / `--tb-c` in `theme.css`, canvas `Feature - Colour themes` 1m),
 * 80% .13 on a dark theme as always, darker on a light one.
 */
export const tagColor = (hue: number) => `oklch(var(--tb-l) var(--tb-c) ${hue})`

/** A tag's colour as text (mat names, cluster labels, tag counts): `--tt-l` / `--tt-c`, readable on a light panel too (1m). */
export const tagTextColor = (hue: number, alpha?: number) =>
  alpha === undefined ? `oklch(var(--tt-l) var(--tt-c) ${hue})` : `oklch(var(--tt-l) var(--tt-c) ${hue} / ${alpha})`

/**
 * How many of a session's subagents are still out working, when that is the
 * ONLY reason the session is busy — zero whenever the session is doing
 * something of its own, or is not working at all.
 *
 * `awaitingSubagents` is the server's judgement (it alone can see the main
 * loop's turn boundaries); the count comes off the moons the map is already
 * drawing, so the readout and the orbit can never disagree about how many.
 */
export function awaitingSubagentCount(
  session: Pick<ApiSession, 'status' | 'awaitingSubagents' | 'subagents'>,
): number {
  if (session.status !== 'working' || !session.awaitingSubagents) return 0
  return session.subagents.filter((agent) => agent.state !== 'ended').length
}

/**
 * What a session that is only waiting on what it launched is waiting FOR:
 * its running subagents and the kinds of its running background tasks. Both
 * empty whenever the session is doing something of its own, or is not
 * working at all — the same gate as `awaitingSubagentCount`, whose server
 * flag now covers background tasks too (spec 2026-09-28-background-tasks-design
 * § 2, "Working while a task runs").
 */
export interface AwaitedWork {
  agents: number
  tasks: BackgroundTaskKind[]
}

export function awaitedWork(
  session: Pick<ApiSession, 'status' | 'awaitingSubagents' | 'subagents' | 'backgroundTasks'>,
): AwaitedWork {
  if (session.status !== 'working' || !session.awaitingSubagents) return { agents: 0, tasks: [] }
  return {
    agents: session.subagents.filter((agent) => agent.state !== 'ended').length,
    // A kept shell is still running, but nothing waits for it.
    tasks: (session.backgroundTasks ?? [])
      .filter((task) => task.state === 'running' && task.intent !== 'keep')
      .map((task) => task.kind),
  }
}

export const awaitedCount = (work: AwaitedWork): number => work.agents + work.tasks.length

const TASK_NOUNS: Record<BackgroundTaskKind | 'mixed', [string, string]> = {
  shell: ['shell', 'shells'],
  monitor: ['monitor', 'monitors'],
  workflow: ['workflow', 'workflows'],
  mcp: ['MCP task', 'MCP tasks'],
  mixed: ['task', 'tasks'],
}

/**
 * The running tasks as a noun phrase (canvas 26d): one kind is named, mixed
 * kinds are `tasks`. `dropOne` leaves a count of one out (`shell`, not
 * `1 shell`) — the pill's form; the chips always count.
 */
export function taskPhrase(kinds: readonly BackgroundTaskKind[], dropOne: boolean): string {
  if (kinds.length === 0) return ''
  const distinct = new Set(kinds)
  const [one, many] = TASK_NOUNS[distinct.size === 1 ? kinds[0] : 'mixed']
  if (kinds.length === 1) return dropOne ? one : `1 ${one}`
  return `${kinds.length} ${many}`
}

/** The agents as the chips read them: `1 agent`, `2 agents`. */
export const agentPhrase = (count: number): string => (count === 1 ? '1 agent' : `${count} agents`)

/**
 * The readout for a session that is only waiting on what it launched — the
 * map's pill (canvas 26d). Agents first, then tasks, joined by `+`, never
 * more than those two terms; a count of one is dropped, from two it shows
 * (`WAITING FOR 2 AGENTS + SHELL`). The detail row says only `WAITING FOR`
 * and lets its chips carry the nouns.
 */
export function waitingLabel(work: AwaitedWork): string {
  const terms: string[] = []
  if (work.agents > 0) terms.push(work.agents === 1 ? 'agent' : agentPhrase(work.agents))
  if (work.tasks.length > 0) terms.push(taskPhrase(work.tasks, true))
  return `WAITING FOR ${terms.join(' + ')}`.toUpperCase()
}

/**
 * What a `needs_input` session actually wants, in a word.
 *
 * `needs_input` covers two situations the server cannot tell apart with a
 * status, because the CLI parks on stdin for both: it asked something and is
 * blocked on the answer (`pendingDecision` — a permission request or an
 * `AskUserQuestion`), or it simply finished its turn and the next move is
 * yours. Only the first is anyone being *waited for*, so only the first says
 * NEEDS INPUT; a session that is merely done says DONE.
 *
 * DONE, not ENDED: `ended` already means the session itself is over. This one
 * is alive and can be written to.
 *
 * Reads the snapshot's `pendingDecision`, which the server republishes on both
 * edges of a park precisely so the map — where nothing is selected and the
 * `decision_pending` event is never heard — can answer this too.
 */
export const parkedLabel = (session: Pick<ApiSession, 'pendingDecision' | 'harnessGate' | 'loginWait' | 'crew' | 'crewLeadId' | 'delivery'>): string =>
  // Inside a crew a member's question and its permission both read as the crew does (`Feature - Crew` 86a).
  session.pendingDecision && session.crewLeadId ? 'NEEDS YOUR OK' : session.pendingDecision || loginLost(session) ? 'NEEDS INPUT' : gateWaits(session) || crewWaits(session) ? 'NEEDS YOUR OK' : doneLabel(session.delivery)

/**
 * DONE, and the pull request it is done in: `DONE · PR`, `DONE · MERGED`,
 * `DONE · PR + CHANGES`. `short` leaves DONE out where a pull request says
 * more, for the sidebar row's narrow column and the phone.
 */
export function doneLabel(delivery: SessionDelivery | undefined, short = false): string {
  const word = deliveryWord(delivery)?.toUpperCase()
  if (!word) return 'DONE'
  return short ? word : `DONE · ${word}`
}

/**
 * The status the map draws and counts. While its profile's login runs, a
 * session stopped on it rests the way a limit wait does — idle: hollow core,
 * no badge, not counted (spec § 3). The Mac says so itself as it does for a
 * limit; this holds the same rest for a status that still reads
 * `needs_input`, so the map does not depend on which of the two arrives
 * first.
 */
export function shownStatus(session: Pick<ApiSession, 'status' | 'loginWait'>): SessionStatus {
  return session.status === 'needs_input' && session.loginWait?.running ? 'idle' : session.status
}

/**
 * `gateWaits` — a harness gate waiting for the user's OK — and `asksForHuman`
 * — the NEEDS INPUT half of `parkedLabel`, as a boolean, and the test
 * `sessionStateKey` splits NEEDS INPUT from DONE with — live in shared, where
 * the notifier reads the same split (ADR a-finished-turn-is-done-not-needs-input).
 * The map's "you are being waited for" signals (the amber ripple ring, the
 * breathing dot) follow that key, so a DONE or an interrupted planet goes
 * without both (ADR what-a-session-waits-for-is-a-label). One predicate, so
 * the pill's word, the planet's ring and the notification cannot disagree.
 */
export { asksForHuman, gateWaits, loginLost }

/**
 * Which of the state words a session wears — the one answer every
 * state surface reads (the map pill, the summary line, the sidebar row, the
 * detail chip, the needs-input ripple). How each is drawn lives in
 * `lib/stateStyle.ts`; this only decides which state it is.
 *
 * Most specific first. A worktree launch that has not started (`setup`) is
 * SETTING UP or NOT STARTED, whatever its `idle` status says. INTERRUPTED
 * displaces whatever status the session has: a restart cut its turn short,
 * and that is the thing to say. A
 * `needs_input` session splits by WHY it stopped (`parkedLabel`): NEEDS INPUT
 * when something is parked on the human, DONE when the turn merely finished.
 * A `working` session whose work is all happening in its moons is WAITING —
 * labelled so the map does not read as "something is going on here" when the
 * only thing going on is out in orbit.
 */
export type SessionStateKey =
  | 'needs_input'
  | 'waiting'
  | 'interrupted'
  | 'done'
  | 'working'
  | 'setting_up'
  | 'not_started'
  | 'idle'
  | 'ended'

/**
 * The setup of a worktree launch that has not started its session yet
 * (SETTING UP or NOT STARTED), null otherwise. The session has no process
 * meanwhile, whatever `status` says.
 */
export const pendingSetup = (session: Pick<ApiSession, 'setup'>): SessionSetup | null =>
  session.setup != null && session.setup.phase !== 'ready' ? session.setup : null

/**
 * SETTING UP while the worktree is being made, NOT STARTED once making it
 * failed, null for every session that has started (or never had a setup).
 */
export function setupStateKey(session: Pick<ApiSession, 'setup'>): 'setting_up' | 'not_started' | null {
  const phase = session.setup?.phase
  if (phase == null || phase === 'ready') return null
  return phase === 'failed' ? 'not_started' : 'setting_up'
}

export function sessionStateKey(
  session: Pick<ApiSession, 'status' | 'interruptedAt' | 'pendingDecision' | 'awaitingSubagents' | 'subagents' | 'backgroundTasks' | 'harnessGate' | 'loginWait' | 'setup' | 'crew'>,
): SessionStateKey {
  // A worktree still being made: no process, so nothing else about it holds.
  const setup = setupStateKey(session)
  if (setup) return setup
  if (session.interruptedAt) return 'interrupted'
  const status = shownStatus(session)
  // A lost login is the human's to restore, like a parked decision (`asksForHuman`).
  if (status === 'needs_input') return asksForHuman(session) ? 'needs_input' : 'done'
  if (status === 'working') return awaitedCount(awaitedWork(session)) > 0 ? 'waiting' : 'working'
  return status
}

/**
 * The map's state pill for a session: which state it is and its word, or
 * null when the planet wears none. One function for the pill `Planet` draws
 * and the room the simulation keeps around it.
 *
 * Only the states that say something the planet's own body does not get a
 * pill: NEEDS INPUT, DONE, INTERRUPTED, WAITING and NOT STARTED. WORKING,
 * SETTING UP, IDLE and ENDED are already told by the planet's pulse, rings
 * and dimming (canvas 24c, 66b).
 */
export function statePill(
  session: Pick<ApiSession, 'status' | 'interruptedAt' | 'pendingDecision' | 'awaitingSubagents' | 'subagents' | 'backgroundTasks' | 'harnessGate' | 'loginWait' | 'setup' | 'crew' | 'crewLeadId' | 'delivery'>,
): { key: SessionStateKey; label: string } | null {
  const key = sessionStateKey(session)
  switch (key) {
    case 'interrupted':
      return { key, label: 'INTERRUPTED' }
    // A still planet says nothing about why it never began (canvas 66b);
    // SETTING UP's breathing core does, and goes without one.
    case 'not_started':
      return { key, label: 'NOT STARTED' }
    case 'needs_input':
    case 'done':
      return { key, label: parkedLabel(session) }
    case 'waiting':
      return { key, label: waitingLabel(awaitedWork(session)) }
    default:
      return null
  }
}

/**
 * True for a session Orbital does not own: one it indexed from another
 * terminal and that is still running there. The composer refuses input on
 * these and the sidebar badges them; the server's 409 on
 * `POST /sessions/:id/messages` is the real backstop.
 *
 * An `ended` terminal session is NOT read-only — `continue` resumes it as a
 * new `source: web` session — which is why status is part of the test.
 */
export const isReadOnly = (session: Pick<ApiSession, 'source' | 'status'>): boolean =>
  session.source === 'terminal' && session.status !== 'ended'

/**
 * Whether a read-only session can be taken over (spec
 * 2026-10-21-take-over-terminal-session-design): a terminal holds it and it
 * has a conversation. A CLI that has not taken a first message has no
 * transcript yet, so there is nothing for Orbital to go on with.
 */
export const canTakeOver = (session: Pick<ApiSession, 'source' | 'status' | 'firstAt'>): boolean =>
  isReadOnly(session) && session.firstAt != null

/**
 * One file as the viewer sees it — the client-side mirror of the server's
 * `PreviewResult` (spec: 2026-09-19-file-viewer-design § Server). The four
 * non-`ok` kinds are viewer states, never errors: `api.filePreview` reads
 * them out of the 403/404/413/415 bodies instead of throwing.
 */
export type FilePreview =
  | { kind: 'ok'; content: string; size: number; mtimeMs: number; lines: number }
  | { kind: 'not_found' }
  | { kind: 'outside' }
  | { kind: 'too_large'; size: number }
  | { kind: 'binary'; size: number; mediaType: string }

/**
 * Which of the two completion sources a session key resolves against: a live
 * session id in the detail panel, the chosen directory in the New Session
 * dialog (spec: 2026-09-20-composer-design § Server). One shape, so
 * `api.commands` / `api.filesComplete` have one signature and the composer has
 * one prop.
 */
/**
 * A session, or the New session dialog's directory plus the Claude directory
 * it would run under — whose user and plugin commands the catalog lists.
 */
/** `machine`: the member the completions are read on (New session on another device); absent, this one. */
export type CompletionKey = { session: string } | { cwd: string; claudeDir?: number; machine?: string }

/** Where a slash command comes from — the popup's right-hand badge (canvas 9b). */
export type CommandSource = 'user' | 'project' | 'plugin' | `plugin:${string}` | 'built-in'

/** One row of `GET /api/commands`. */
export interface SlashCommand {
  /** With or without a leading slash; `commandNameSet` normalises it. */
  name: string
  description: string
  source: CommandSource
  /** What the command takes, ghosted after `/name ` in the composer (spec:
   * 2026-09-29-composer-rich-editor-design § 3). */
  argumentHint?: string
}

/** `GET /api/commands/content` — the file behind one catalog command, for the
 * skill viewer (spec: 2026-09-30-skill-preview-design). */
export interface CommandContent {
  name: string
  source: CommandSource
  /** Absolute path of the SKILL.md or command file. */
  path: string
  description: string
  /** The markdown with its frontmatter stripped. */
  body: string
}

/** One row of `GET /api/files/complete`. `size` is absent for directories. */
export interface FileCompletionEntry {
  name: string
  dir: boolean
  size?: number
  /**
   * The row's path relative to the session's cwd, sent ONLY when the row does
   * not live in the directory the typed prefix names — an open editor tab
   * reached by its base name from somewhere else in the tree (spec
   * 2026-09-23-ide-bridge-design § Open files). Absent means the old rule: the
   * prefix's directory part plus `name`.
   */
  path?: string
  /** The file is open in the editor right now. Absent means not. */
  open?: boolean
  /** It is the tab the caret is in — it wears the editor slot's caret bar
   * (canvas `Feature - IDE bridge` 20c). */
  active?: boolean
  /** The caret's line in the active tab, which its mark slot reads (20c). */
  line?: number
}

/**
 * Where an error was caught. The browser posts its own failures to
 * `POST /api/errors` so both sides land in one list. Mirrored in
 * `server/src/types.ts` — the two must move together. See
 * `docs/superpowers/specs/2026-09-17-error-surface-design.md`.
 */
export type ErrorSource = 'server' | 'web'

/**
 * What kind of thing failed. A short machine label, not a message.
 *
 * `sessions_healed` is legacy: the boot-time resume that recorded it is gone
 * (spec 2026-09-24-sessions-end-only-by-hand-design § 5) and nothing produces
 * it now, but rows written before still carry it.
 *
 * `transcript_gap` is not a failure anyone saw as one: the open panel was
 * missing a message its transcript file had, and the transcript check filled
 * it in (spec 2026-09-28-transcript-check-design). Logged so the gap's cause
 * can be read off a real occurrence.
 */
export type ErrorKind =
  | 'session_failed'
  | 'api_request'
  | 'render_crash'
  | 'sessions_healed'
  | 'transcript_gap'
  | 'compaction_failed'
  | 'rewind_refused'
  | 'rewind_failed'
  | 'session_id_collision'
  | 'thumbnail_failed'
  | 'file_listing_failed'
  /** Git refused to remove a session's worktree, or a failed worktree launch could not be fully undone. */
  | 'worktree_failed'
  /** The call naming a worktree's branch failed or answered nothing usable; the temporary name stood in. */
  | 'branch_naming_failed'
  /** A live session refused the context report request from the read-out, or answered it with nothing readable. */
  | 'context_report_failed'
  | 'view_files_failed'
  | 'handoff_failed'
  /** A session could not be moved to another folder. Mirrors `server/src/types.ts`. */
  | 'move_failed'
  /** A note was written but publishing the change threw. Mirrors `server/src/types.ts`. */
  | 'notes_publish_failed'
  /** A dictation could not be transcribed, or its download failed. Mirrors `server/src/types.ts`. */
  | 'dictation_failed'
  | 'dictation_download_failed'

export interface ErrorRecord {
  id: number
  /** Epoch ms. */
  at: number
  source: ErrorSource
  kind: ErrorKind
  /** Set when the error belongs to one session, null otherwise. */
  sessionId: string | null
  /** The one line the toast shows. */
  message: string
  /** The long form — a stack, a `componentStack`, a response body. */
  detail: string | null
  /** Anything else worth keeping: `cwd`, `permissionMode`, `model`, request URL, HTTP status. */
  context: Record<string, unknown> | null
  /** When the error list showed this row. Null until then. */
  seenAt: number | null
  /** The issue this error was reported as on Orbital's GitHub; null until it is. */
  issueUrl: string | null
}

/* ---------------------------------------------------------------------------
   Stats (spec: 2026-09-20-session-stats-design). Every shape below mirrors
   what `server/src/api/stats.ts` returns — the two must move together. All
   numbers are raw: milliseconds, tokens and USD, never pre-formatted, because
   `stats/format.ts` owns how they read.
   --------------------------------------------------------------------------- */

/** The windows `GET /api/stats/overview` accepts; anything else is a 400. */
export type StatsWindow = '24h' | '7d' | '30d' | 'all'

export interface StatsTotals {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  /** cacheRead ÷ all priced input; null when the window priced no tokens at all. */
  cachedRatio: number | null
  apiMs: number
  localToolMs: number
  mcpMs: number
  subagentMs: number
  /** The four categories above, summed. Never the wall clock. */
  busyMs: number
  /**
   * Time the sessions spent waiting on the user inside tool calls — questions,
   * plan approvals, permission prompts. Never part of `busyMs` (spec
   * 2026-09-30-human-wait-tools-design).
   */
  humanWaitMs: number
  /** `AskUserQuestion` calls. */
  questionCount: number
  /** `ExitPlanMode` calls. */
  planCount: number
  /** Permission prompts, counted in Orbital-run sessions only. */
  permissionCount: number
  /** Sessions in range whose permission prompts were timed — Orbital-run ones. */
  timedSessionCount: number
  wallClockMs: number
  costTotal: number
  /** Null for a window with no priced session — there is nothing to average over. */
  costPerSession: number | null
  /**
   * The window holds sessions whose cost is not known, and `costTotal` is
   * what the others cost. Absent from an older Mac, whose sessions all have a
   * known cost.
   */
  costPartial?: boolean
  /** How much of `costTotal` is an estimate. Absent from an older Mac: none. */
  costEstimated?: number
  /** Sessions whose cost is not known, or only in part. Absent from an older Mac: none. */
  unpricedSessions?: number
  sessionCount: number
}

/** One column of the BUSY TIME PER DAY chart; `day` is a local `YYYY-MM-DD`. */
export interface StatsDayBusy {
  day: string
  apiMs: number
  localToolMs: number
  mcpMs: number
  subagentMs: number
  busyMs: number
  /** Beside the day's busy time, never inside it. */
  humanWaitMs: number
}

/** One point of the cache-hit trend; null on a day that priced no input. */
export interface StatsCacheRatioDay {
  day: string
  ratio: number | null
}

export interface StatsToolRow {
  tool: string
  isMcp: boolean
  calls: number
  errors: number
  ms: number
  /** Estimated from the merged duration histogram; null when the tool never ran. */
  p50Ms: number | null
  /** Characters of `toolUseResult` — the leaderboard's "most expensive" ranking. */
  resultChars: number
}

export type StatsHumanTool = 'AskUserQuestion' | 'ExitPlanMode' | 'permission'

/** One row of the leaderboard's YOU group: a wait on the user, not a tool's time. */
export interface StatsHumanRow {
  tool: StatsHumanTool
  calls: number
  ms: number
  p50Ms: number | null
  /** The permission row's calls per prompted tool; empty for the other two. */
  byTool: Record<string, number>
}

export interface StatsToolLeaderboard {
  slowest: StatsToolRow[]
  mostExpensive: StatsToolRow[]
  /** Never ranked with the tools above. The permission row is absent without an Orbital-run session in range. */
  human: StatsHumanRow[]
}

/** `GET /api/stats/overview`. */
export interface StatsOverview {
  /** `provider` is absent from an older Mac, which cannot filter by it. */
  filters: { window: StatsWindow; project: string | null; model: string | null; provider?: string | null }
  sessionCount: number
  /** Null for `window=all`, which starts at the first session there is. */
  windowStart: number | null
  windowEnd: number
  totals: StatsTotals
  /** The same-length window before this one; null for `window=all`. */
  previousTotals: StatsTotals | null
  /** Already a percentage, not a ratio. Null when there is no baseline to compare against. */
  costDeltaPct: number | null
  /**
   * Each provider that has sessions in range, the one with the most first. The
   * other filters apply and the provider's does not, so this is also what
   * there is to filter by. Absent from an older Mac.
   */
  byProvider?: ProviderStats[]
  daySeries: StatsDayBusy[]
  cacheRatioSeries: StatsCacheRatioDay[]
  toolLeaderboard: StatsToolLeaderboard
}

export interface StatsRollup {
  apiMs: number
  localToolMs: number
  mcpMs: number
  subagentMs: number
  turns: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  cacheCreation5mTokens: number
  cacheCreation1hTokens: number
  thinkingTokens: number
  subagentTokens: number
  subagentUsage: Record<
    string,
    {
      input: number
      output: number
      cacheRead: number
      cacheCreation: number
      cacheCreation5m: number
      cacheCreation1h: number
    }
  >
  toolCalls: number
  toolErrors: number
  toolBreakdown: Record<string, StatsToolStat>
  /** Every human wait, summed — never part of the four categories above. */
  humanWaitMs: number
  /** `AskUserQuestion` and `ExitPlanMode`: their time is the user answering. */
  humanBreakdown: Record<string, StatsToolStat>
  /** Permission waits keyed by the prompted tool; `ms` is the wait, not the tool. */
  permissionBreakdown: Record<string, StatsToolStat>
  /** An Orbital-run session: its permission prompts were timed and cut out of tool time. */
  permissionTimed: boolean
}

export interface StatsToolStat {
  calls: number
  errors: number
  ms: number
  resultChars: number
  buckets: number[]
}

/** One turn — one step of a message in the session page's list. Derived on demand, never stored. */
export interface StatsTurnSegment {
  requestId: string
  /** The turn's transcript entry uuid, its key in the list. Empty when the entry carried none. */
  uuid: string
  startTs: number
  apiMs: number
  /** Its model call plus the subagents it dispatched, so a message's steps add up to the message. */
  cost: number
  tokens: { input: number; output: number; cacheRead: number; cacheCreation: number }
  tools: Array<{
    name: string
    /** `human`: a question or a plan approval — its `ms` is the user answering. */
    kind: 'local' | 'mcp' | 'subagent' | 'human'
    ms: number
    /**
     * The permission-prompt wait cut out of this call, already gone from `ms`.
     * On an `Agent` call, the waits of the prompts its subagent raised.
     */
    waitMs?: number
    isError: boolean
    resultChars: number
    useId: string
    /**
     * A short label from the call's input: a `Bash` description or the start
     * of its command, a file tool's base name, a subagent's description.
     * Absent when the input has none of these.
     */
    label?: string
  }>
}

/**
 * One message the user sent, with every turn up to the next one (spec
 * `2026-12-21-session-stats-by-message-design`). The turns before the first
 * prompt of a resumed or forked session form one leading group without text.
 */
export interface StatsMessage {
  /** The prompt's entry uuid; '' for the leading group. */
  uuid: string
  /** 'leading' = turns before the first human prompt. */
  kind: 'prompt' | 'leading'
  /** When the prompt was sent; the first turn's start for the leading group. */
  at: number | null
  /** First non-empty line, cut; '' when the prompt had no text (an image only). */
  text: string
  apiMs: number
  localToolMs: number
  mcpMs: number
  subagentMs: number
  /** Sum of its turns' costs. */
  cost: number
  /** What its last turn put in front of the model. */
  contextTokens: number
  /** Compactions that happened during this message. */
  compactions: number
  turns: StatsTurnSegment[]
}

/** One subagent run of the session, matched to the call that dispatched it. */
export interface StatsSubagentRun {
  useId: string
  description: string
  agentType: string
  ms: number
  cost: number
}

/** `GET /api/stats/sessions/:id`. */
export interface SessionStatsDetail {
  session: {
    id: string
    title: string
    projectDir: string
    model: string | null
    resolvedModel: string | null
    firstAt: number | null
    lastAt: number | null
    turns: number
  }
  rollup: StatsRollup
  /** Derived at read time from the shipped pricing table; never persisted as money. */
  cost: {
    uncachedInput: number
    cacheRead: number
    cacheWrite: number
    output: number
    mainTotal: number
    subagentTotal: number
    total: number
    /**
     * False where the session's provider has no known price, and the zeros
     * above are no amount. Absent from an older Mac, whose sessions all have
     * one.
     */
    known?: boolean
    /** A part of `total`, or all of it, is an estimate. Absent from an older Mac: false. */
    estimated?: boolean
    /** A part of the session has no price: `total` is the least it can be. Absent from an older Mac: false. */
    partial?: boolean
    /**
     * False where only the totals are known and not what they were spent on:
     * `uncachedInput`, `cacheRead`, `cacheWrite` and `output` are then zero.
     * Absent from an older Mac: true.
     */
    split?: boolean
  }
  /** Empty without `?timeline=1`. */
  messages: StatsMessage[]
  /** Empty without `?timeline=1`. */
  subagents: StatsSubagentRun[]
  /**
   * Billed usage that belongs to no message — rewound turns, and subagent
   * runs matching no call — so messages plus this equal the session total.
   */
  offMessageCost: number
  /** The part of `offMessageCost` that is subagent runs matching no call. */
  unmatchedSubagentCost: number
}

/** Harness types (spec: 2026-09-30-session-harness-design). Mirrors server/src/harness/types.ts. */

export type StepMode = 'auto' | 'gate'

export interface HarnessInput {
  key: string
  label: string
  hint?: string
}

export interface HarnessStep {
  id: string
  title: string
  instructions: string
  mode: StepMode
  doneWhen: string
  verify?: string
}

export type StepStatus = 'pending' | 'active' | 'awaiting_approval' | 'done'

export interface HarnessOptions {
  commitPerStep: boolean
  maxAutoRounds: number
  maxIdleNudges: number
  maxReviewerReopens: number
  lucky: boolean
  /** The reviewer's model; null means the session's own. */
  reviewerModel: string | null
}

export const DEFAULT_HARNESS_OPTIONS: HarnessOptions = {
  commitPerStep: true,
  maxAutoRounds: 150,
  maxIdleNudges: 5,
  maxReviewerReopens: 5,
  lucky: false,
  reviewerModel: null,
}

export interface StepDecision {
  what: string
  why: string
  alternatives?: string
}

export interface StepReview {
  at: number
  verdict: 'approve' | 'reopen'
  uncertain: boolean
  reasoning: string
  checked: string[]
  findings: string[]
}

export interface StepState {
  status: StepStatus
  summary?: string
  decisions?: StepDecision[]
  openQuestions?: string[]
  /** Before step records; read-only. */
  evidence?: string
  startedAt?: number
  completedAt?: number
  startHead?: string
  endHead?: string
  startMessageUuid?: string
  nudges?: number
  approvedBy?: 'user' | 'reviewer'
  reviews?: StepReview[]
  reviewerReopens?: number
  /** A reviewer is reading this gate now: REVIEWER READING. Survives a reload, not a restart. */
  reviewing?: true
  /** The user took the gate from the reviewer ("Decide myself", or a restart cut the review off). */
  reviewerOff?: true
  /** The reviewer sent it back while paused; the findings go out on resume. */
  unsentFindings?: true
  /** Earlier runs of this step, oldest first: before the user reopened it or went back. */
  previousRuns?: PreviousRun[]
}

/** A step's record as it stood when the user reopened it (`reopened`) or went back past it (`went_back`, "before going back"). */
export interface PreviousRun extends Omit<StepState, 'previousRuns' | 'reviewing' | 'reviewerOff' | 'unsentFindings'> {
  endedAt: number
  reason: 'went_back' | 'reopened'
}

/** Whether an agent may start a template itself: it asks the user each time, starts without asking, or is never told of it. */
export type AgentStart = 'offer' | 'auto' | 'never'

/** Where a template is offered: every project, or one project's sessions only. */
export type TemplateScope = { kind: 'global' } | { kind: 'project'; root: string; name: string }

/** A project as scopes know it: a git repository's root (worktrees included), or a plain directory. */
export interface HarnessProject {
  root: string
  name: string
}

/** `GET /api/harness/projects`: the scope picker's ONE PROJECT list and the Settings filter chips. */
export interface KnownHarnessProject extends HarnessProject {
  lastAt: number | null
  /** Its templates, drafts included; > 0 is a filter chip. */
  templates: number
}

export type HarnessGate = 'waiting' | 'reviewing'

export type PauseKind = 'user' | 'nudge_cap' | 'message_cap' | 'review_failed' | 'send_failed' | 'session_ended'

export type HarnessMessageKind = 'kickoff' | 'advance' | 'nudge' | 'findings'

export type DraftModel = 'opus' | 'sonnet'

export interface HarnessTemplate {
  id: number
  name: string
  description: string
  tags: string[]
  inputs: HarnessInput[]
  steps: HarnessStep[]
  options: HarnessOptions
  scope: TemplateScope
  /** Written by a drafting conversation, not saved yet: listed, never offered to sessions. Save clears it. */
  draft: boolean
  /**
   * The steps the user marked to ring (spec 2026-12-21-armed-alert-design
   * § 1): shown, and switchable for that run, when a harness starts from the
   * template; they arm nothing by themselves. Written only through
   * `api.setTemplateRingSteps`; absent from a Mac older than the feature.
   */
  ringSteps?: string[]
  /** Whether a session's agent may start it; absent from a Mac older than the feature. */
  agentStart?: AgentStart
  /** An agent wrote or changed it, and the user has not saved it since. */
  byAgent?: boolean
  createdAt: number
  updatedAt: number
}

/** What the template routes take: `scope` without its display name; absent on update keeps it. */
export type HarnessTemplateBody = Omit<HarnessTemplate, 'id' | 'createdAt' | 'updatedAt' | 'scope' | 'draft' | 'options' | 'ringSteps' | 'byAgent'> & {
  options: Partial<HarnessOptions>
  scope?: { kind: 'global' } | { kind: 'project'; root: string }
  draft?: boolean
  byAgent?: boolean
}

/** A harness picked in New session, started as the session's first turn (spec 2026-11-09-harness-from-new-session-design). */
export interface HarnessLaunch {
  templateId: number
  inputs: Record<string, string>
  lucky: boolean
}

/** `GET /api/sessions/harness-templates`: what New session offers for a directory. */
export interface LaunchHarnessTemplates {
  project: HarnessProject | null
  templates: HarnessTemplate[]
  /** The template of the latest harness run in this project, when it is still offered; New session preselects it. */
  lastUsedId: number | null
}

export interface SessionHarness {
  sessionId: string
  templateId: number | null
  name: string
  steps: HarnessStep[]
  inputs: Record<string, string>
  state: StepState[]
  options: HarnessOptions
  paused: boolean
  pauseReason: string | null
  pauseKind: PauseKind | null
  pausedAt: number | null
  /** Set on a removed harness (read from `removed`); null on the live one. */
  removedAt: number | null
  autoRounds: number
  idleNudges: number
  createdAt: number
  updatedAt: number
}

export type HarnessEventKind =
  | 'attached'
  | 'ticked'
  | 'verify_failed'
  | 'advanced'
  | 'nudged'
  | 'watcher_stop'
  | 'approved'
  | 'reopened'
  | 'paused'
  | 'resumed'
  | 'finished'
  | 'review_started'
  | 'reviewed'
  | 'review_failed'
  | 'review_aborted'
  | 'options'
  | 'went_back'
  | 'removed'
  | 'carried_over'

export interface HarnessEvent {
  id: number
  sessionId: string
  at: number
  kind: HarnessEventKind
  detail: Record<string, unknown>
}

/**
 * One MCP server as the running session reports it (spec
 * 2026-10-01-mcp-servers-in-the-session-design § Runner). `status` is the
 * SDK's string, passed through — a newer CLI may send one this client does
 * not know. `name` is the key every action uses, `plugin:<plugin>:<server>`
 * for a plugin's server.
 */
export interface McpServerRow {
  name: string
  status: string
  error?: string
  /** The SDK's `source`, or `scope` on an older CLI: user, local, project, plugin, claudeai, managed … */
  origin?: string
  /** Parsed by the server out of a `plugin:<plugin>:<server>` name. */
  plugin?: string
  toolCount?: number
  /** False only for Orbital's own server. */
  toggleable: boolean
  /** Found in the user or local config — the two scopes Orbital writes. */
  editable: boolean
}

/** The scopes Orbital writes; `project` is never offered (adr mcp-config-is-written-by-the-cli-in-private-scopes). */
export type McpScope = 'local' | 'user'

export type McpTransport = 'stdio' | 'http' | 'sse'

/**
 * One server's definition: what the add/edit form sends (`POST …/mcp`, and
 * `PUT …/mcp/:name`, which may rename it or move its scope) and what
 * `GET …/mcp/:name/config` answers. Mirrors `McpServerDefinition` in
 * `server/src/types.ts`.
 */
export type McpServerDefinition =
  | {
      name: string
      scope: McpScope
      transport: 'stdio'
      command: string
      args: string[]
      env: Record<string, string>
    }
  | {
      name: string
      scope: McpScope
      transport: 'http' | 'sse'
      url: string
      headers: Record<string, string>
    }

/** What add, edit and remove answer: the new list, and whether the change needs a restart to reach the session. */
export interface McpMutationResult {
  servers: McpServerRow[]
  restartNeeded: boolean
}

/**
 * One paired phone. Mirrors `RemoteDevice` in `server/src/remote/devices.ts`
 * without its notification settings — those are the phone's own and are
 * edited only there — plus `online` from the status.
 */
export interface RemoteDevice {
  id: string
  name: string
  platform: string
  /** `desktop`, `headless` or `phone`; null for a Mac paired through a code that named none. */
  kind: string | null
  pairedAt: number
  lastSeenAt: number | null
  online: boolean
  /** The Mac refused this phone's app as too old when it last connected: its version, the minimum, and when (epoch ms). */
  needsUpdate: { version: string; needed: string; at: number } | null
}

/** How Settings shows a group member; `MemberState` in `shared/src/remote/group.ts`. */
export type MemberState = SharedMemberState

/** One member of the device group as the status lists it (`GroupStatus`). */
export type GroupMember = GroupStatus['members'][number]

/**
 * The group's primary, which alone adds and removes devices (ADR
 * the-group-has-one-primary-device), and why a device stopped being a
 * member by the primary's hand (`GroupEnded`).
 */
export type { PrimaryRef, NotPrimary, GroupEnded }

/**
 * The mobile remote as `GET /api/remote` answers it and the hub's `remote`
 * topic publishes it. Mirrors `RemoteStatus` in `server/src/remote/service.ts`.
 */
export interface RemoteStatus {
  enabled: boolean
  /** `too_old`: the relay is below the Mac's minimum; the remote stays down until "Try again" or the server's own re-check. */
  relay: 'off' | 'connecting' | 'online' | 'too_old'
  /** Both versions while `relay` is `too_old` (`relayVersion` null: the relay announced none); null otherwise. */
  relayTooOld: { relayVersion: string | null; needed: string } | null
  /** Consecutive failed connection attempts; back to 0 once the relay answers. */
  relayAttempts: number
  relayUrl: string
  macId: string | null
  macName: string
  devices: RemoteDevice[]
  /**
   * A phone asking to pair, and how many wrong codes it may still be sent
   * before the server rejects it. The code itself stays on the server: the
   * user types it from the phone (spec 2026-10-06-pairing-code-and-app-lock-design § 1).
   */
  pendingPair: PendingPair | null
  pairing: { expiresAt: number } | null
  /**
   * A device whose code this server redeemed and which has not confirmed
   * yet: `code` is what the user types on it, `expiresAt` when its code
   * stops working, `kind` its kind as its code named it — null from a code
   * without one (spec 2026-10-16-device-group-design § 3).
   */
  joining: Joining | null
  /** Why the last start failed; null while it is fine. */
  error: string | null
  /** The device group (`GroupStatus` in shared/src/remote/group.ts). */
  group: GroupStatus
}

/** The refusals `POST /api/remote/pair/confirm` answers with instead of `{ ok: true }`. */
export type PairConfirmError = 'no_pending' | 'mismatch' | 'code_mismatch' | 'code_rejected' | 'relay_error' | 'group_full'

/**
 * `code_mismatch`: a wrong code, the request still waits with `attemptsLeft`.
 * `code_rejected`: the last wrong code; the server rejected the request.
 * `group_full`: the group holds as many devices as it can; the server rejected the request.
 */
export type PairConfirmResult =
  | { ok: true }
  | { error: Exclude<PairConfirmError, 'code_mismatch'> }
  | { error: 'code_mismatch'; attemptsLeft: number }

/**
 * The answer to `api.joinGroup`: shared's `JoinResult`
 * (`shared/src/remote/ceremony.ts`, spec 2026-10-16-device-group-design § 3)
 * with `ok` added so a caller can narrow without checking for `error`'s
 * absence. A refusal the server never names itself (a network failure, an
 * unexpected status) reads as `relay_error`, like the rest of the remote
 * surface's refusals. `phone_to_phone` is a phone's alone: a server is no phone.
 */
export type JoinAnswer =
  | ({ ok: true } & Extract<JoinResult, { device: string }>)
  | ({ ok: false } & Exclude<JoinResult, { device: string } | { error: 'phone_to_phone' }>)

/** One level of a device's folders, for the folder chooser (`GET /api/dirs`). */
export interface DirListing {
  /** The absolute path listed. */
  path: string
  /** Sub-directories only, hidden ones left out, sorted case-insensitively. */
  dirs: { name: string; hasChildren: boolean }[]
  /** True when the server cut the list at its cap. */
  truncated: boolean
}

/** `GET /api/issues/similar`: an issue already on Orbital's GitHub that looks like the one under review. */
export interface SimilarIssue {
  number: number
  title: string
  url: string
  state: 'open' | 'closed'
}

/** `POST /api/issues/duplicates`: a filed issue Claude read as the same problem, and why. */
export interface DuplicateIssue extends SimilarIssue {
  why: string
}
