import { randomUUID } from 'node:crypto';
import { sql, getTableColumns } from 'drizzle-orm';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { DEFAULT_PROVIDER } from '@orbital/shared/providers';
import type {
  CrewAssignmentState, CrewMessagePart, CrewPause, CrewProposal, CrewRole,
} from '@orbital/shared/crew';
import type { RoundEnd, StandingDraft, StandingProposal } from '@orbital/shared/standing';
import type { SenderSession } from '@orbital/shared/sessionMessages';
import {
  sqliteTable,
  text,
  integer,
  real,
  primaryKey,
  index,
  uniqueIndex,
  check,
} from 'drizzle-orm/sqlite-core';
import type {
  ErrorKind,
  ErrorSource,
  PermissionMode,
  SessionPurpose,
  SessionSource,
  SessionStatus,
  TagRule,
  TitleSource,
} from '../types.js';
import type { TakenCost } from '../stats/taken.js';
import type { PermissionOutcome, SubagentModelUsage, ToolStat } from '../stats/compute.js';
import type { AgentStart,
  HarnessEventKind, HarnessInput, HarnessMessageKind, HarnessOptions, HarnessStep, PauseKind, StepState,
} from '../harness/types.js';

export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    projectDir: text('project_dir').notNull(),
    cwd: text('cwd').notNull().default(''),
    title: text('title').notNull().default(''),
    /** Who named this session — only `manual` is a person's word, and nothing overwrites it. */
    titleSource: text('title_source').$type<TitleSource>().notNull().default('derived'),
    firstAt: integer('first_at'),
    lastAt: integer('last_at'),
    messageCount: integer('message_count').notNull().default(0),
    fileSize: integer('file_size').notNull().default(0),
    source: text('source').$type<SessionSource>().notNull().default('terminal'),
    permissionMode: text('permission_mode').$type<PermissionMode>(),
    /** The model Orbital ASKED for — an SDK `value` such as `opus[1m]`. Null for terminal sessions. */
    model: text('model'),
    /** The model that actually ran, as the transcript/SDK reports it (`claude-opus-5`). */
    resolvedModel: text('resolved_model'),
    indexedMtime: integer('indexed_mtime').notNull().default(0),
    indexedSize: integer('indexed_size').notNull().default(0),
    /**
     * How many tokens the session's context held at the end of its last turn
     * — the numerator of the map's context arc (spec `context-fill-arc`).
     * Written by the Runner at the end of each turn — from the CLI's own
     * `get_context_usage` answer, or the turn's last main-loop API call when
     * it cannot answer — and re-set at a `compact_boundary`. Never from a
     * `result`'s usage, which totals the turn's requests rather than
     * measuring the window (fix: context-arc-summed-the-whole-turn). Null means "not measured": every terminal session
     * (the indexer extracts no usage at all) and every web session before its
     * first turn ends. Declared last so it sits where `ALTER TABLE ... ADD
     * COLUMN` actually puts it, keeping `sessionColumns` in physical order.
     */
    contextUsedTokens: integer('context_used_tokens'),
    /**
     * The manual exemption from the map's release timer (spec
     * 2026-09-20-pinned-sessions-design): epoch ms of the moment the user
     * pinned the session, null when it is not pinned. The stamp is a time
     * rather than a flag because the sidebar's PINNED section keeps pin
     * order, and `GET /api/sessions` sorts on it.
     *
     * Declared last for the same reason as `contextUsedTokens`: `ALTER TABLE
     * ... ADD COLUMN` appends, and `sessionColumns` has to stay in physical
     * order.
     */
    pinnedAt: integer('pinned_at'),
    /**
     * The status the Runner last held for this session, and null when it does
     * not own it (spec 2026-09-21-session-autoheal-design). The asymmetry is
     * the point: a stopped process clears it and a killed one cannot, so a
     * non-null value at boot means the server that wrote it never got to
     * finish. Boot clears every one it finds, and a `working` one marks the
     * session interrupted (spec 2026-09-24-sessions-end-only-by-hand-design
     * § 5). Only Orbital's own sessions ever carry it; a terminal session is
     * read, never owned.
     *
     * Declared last for the same reason as `contextUsedTokens` and
     * `pinnedAt`: `ALTER TABLE ... ADD COLUMN` appends, and `sessionColumns`
     * has to stay in physical order.
     */
    runnerStatus: text('runner_status').$type<SessionStatus>(),
    /**
     * When a restart cut this session off mid-turn (epoch ms), null
     * otherwise. Set by the boot reconciliation for the sessions it finds at
     * `working`, and cleared the next time the session actually runs a turn.
     * On the row rather than only on the wire so the mark survives a reload.
     */
    interruptedAt: integer('interrupted_at'),
    /**
     * When the user ended this session (epoch ms), null while it has not been
     * ended (spec 2026-09-24-sessions-end-only-by-hand-design § 1). Only the
     * user's gestures write it — End, Clear on the old session, the trash —
     * and only a delivered message or Reopen clears it; a process that exits,
     * crashes or dies with the server leaves it alone. It means something
     * only for Orbital's own sessions: a terminal session nobody is running
     * is over whatever this says.
     */
    endedAt: integer('ended_at'),
    /**
     * The session whose `spawn_session` call started this one, null for every
     * session the user started (spec 2026-09-30-a-session-spawns-sessions-design
     * § Chains). Nothing reads it yet: it is kept so a limit on chains can be
     * added later without guessing which sessions were spawned. The group both
     * end up in is written at the launch (`GalaxyService.joinParent`), not
     * read from here. Declared last
     * for the same reason as `runnerStatus`.
     */
    spawnedBy: text('spawned_by'),
    /**
     * Why Orbital started this session, null for an ordinary one.
     * `harness_draft` is the "Draft in a conversation" session: shown on the
     * map while it is open, listed nowhere, and gone once it ends (spec
     * 2026-10-02-harness-redesign-design § Overruled). Declared last for the
     * same reason as `runnerStatus`.
     */
    purpose: text('purpose').$type<SessionPurpose>(),
    /**
     * The Claude directory (`claude_dirs.id`) this session belongs to (spec
     * 2026-10-04-multiple-claude-directories-design § 1). Written when the
     * session is first indexed or launched, and not moved to another
     * configured directory after that (adr
     * a-session-belongs-to-the-first-directory-that-indexed-it). A row whose
     * directory is no longer configured is hidden, not deleted, and the
     * directory that indexes its transcript next takes it over.
     * `UNOWNED_CLAUDE_DIR_ID` marks a row whose directory changed its path.
     * Declared last for the same reason as `runnerStatus`.
     */
    claudeDirId: integer('claude_dir_id').notNull().default(1),
    /**
     * The session was started with a progress list (spec
     * 2026-11-09-progress-list-design): every start of it, resumes included,
     * gives it the list's tool. Set at launch and never after, since a
     * running session cannot be given one. The list itself lives in the
     * transcript. Declared last for the same reason as `runnerStatus`.
     */
    progressList: integer('progress_list', { mode: 'boolean' }).notNull().default(false),
    /**
     * When a harness was first attached to this session while it had a
     * progress list: the list is frozen from then on, for good — removing the
     * harness, or Labs turning the harness off, does not give the tool back
     * (spec 2026-11-09-progress-list-design § Turning it on). Null while it is
     * not frozen. Declared last for the same reason as `runnerStatus`.
     */
    progressFrozenAt: integer('progress_frozen_at'),
    /**
     * What the New session dialog's progress list switch said at launch, null
     * for a session whose launch offered none — a `spawn_session` child, a
     * Clear, the control API, a terminal session. Only these choices are
     * remembered per directory. Declared last for the same reason as
     * `runnerStatus`.
     */
    progressListChoice: integer('progress_list_choice', { mode: 'boolean' }),
    /**
     * The transcript's length in bytes when the session was last moved to
     * another folder, null for a session never moved (spec
     * 2026-12-08-move-a-session-to-another-folder-design § The home moves).
     * Set, it says two things: `cwd` was written by the move, so the indexer
     * no longer rewrites it from the transcript's first `cwd`; and the
     * transcript's entries before this offset are older than the move, so
     * their `cwd` does not name where the session works now. Declared last
     * for the same reason as `runnerStatus`.
     */
    relocatedOffset: integer('relocated_offset'),
    /**
     * The folder a move waits to take the session to, null when none waits
     * (spec 2026-12-08-move-a-session-to-another-folder-design § Moving a
     * session by hand): a working session moves once its turn ends. On the
     * row so a restart carries it out instead of forgetting it. Declared last
     * for the same reason as `runnerStatus`.
     */
    pendingMove: text('pending_move'),
    /**
     * The provider whose agent runs the session (spec
     * 2026-12-29-more-than-one-ai-provider-design § 2c): kept for its whole
     * life, and handed to a fork or a Clear's successor. A plain string on
     * the way out: a newer Orbital may have written one this one has no
     * driver for. Declared last for the same reason as `runnerStatus`.
     */
    provider: text('provider').notNull().default(DEFAULT_PROVIDER),
    /**
     * The provider's own id of the conversation, null when it equals `id`,
     * as every Claude session's does. Declared last for the same reason as
     * `runnerStatus`.
     */
    providerSessionId: text('provider_session_id'),
    /**
     * How hard the model was asked to think, in the provider's own word, null
     * when nobody chose or the provider has no levels. Declared last for the
     * same reason as `runnerStatus`.
     */
    effort: text('effort'),
    /**
     * The window the session compacts against, in tokens, as the CLI said at
     * the end of its last turn (spec 2026-12-30-auto-compact-window-design);
     * null when it never said. Declared last for the same reason as
     * `runnerStatus`.
     */
    compactWindow: integer('compact_window'),
    /**
     * The group the session is in (`galaxies.id`), null for none (spec
     * 2026-12-29-galaxy-design). Kept when the session ends: a group is what
     * its sessions that have not ended make of it (`GalaxyService`). Declared
     * last for the same reason as `runnerStatus`.
     */
    galaxyId: text('galaxy_id'),
    /**
     * When the user took this session out of a group (epoch ms), null when
     * they did not: what it starts then makes no group with it. Declared last
     * for the same reason as `runnerStatus`.
     */
    ungroupedAt: integer('ungrouped_at'),
  },
  (table) => [
    index('idx_sessions_last_at').on(sql`${table.lastAt} DESC`),
    // `GET /api/models`' recent models: one directory's sessions, newest first.
    index('idx_sessions_claude_dir_last_at').on(table.claudeDirId, table.lastAt),
    // Which session a conversation of a provider is, asked for each one it lists.
    index('idx_sessions_provider_session').on(table.provider, table.providerSessionId),
    // A group's sessions, asked with every change to one.
    index('idx_sessions_galaxy').on(table.galaxyId),
  ],
);

/**
 * The groups of sessions (spec 2026-12-29-galaxy-design). Which sessions are
 * in one is `sessions.galaxy_id`; a row no session names is dropped.
 */
export const galaxies = sqliteTable('galaxies', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  /** Epoch ms. */
  createdAt: integer('created_at').notNull(),
});

/** Crew templates (spec 2026-12-29-crew-design § Templates and the editor). */
export const crewTemplates = sqliteTable('crew_templates', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  leadInstructions: text('lead_instructions').notNull().default(''),
  limit: integer('member_limit').notNull(),
  roles: text('roles', { mode: 'json' }).$type<CrewRole[]>().notNull().default([]),
  /** The project it belongs to (`projectRootOf`), null for a global one. */
  scopeRoot: text('scope_root'),
  /** Epoch ms. */
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** The crews, each named by its lead. A row is written once the user approved it. */
export const crews = sqliteTable('crews', {
  leadId: text('lead_id').primaryKey(),
  /** What it was made from, copied: editing the template changes no crew. */
  templateName: text('template_name'),
  leadInstructions: text('lead_instructions').notNull().default(''),
  roles: text('roles', { mode: 'json' }).$type<CrewRole[]>().notNull().default([]),
  limit: integer('member_limit').notNull(),
  paused: text('paused').$type<CrewPause>(),
  /** The sessions a pause stopped mid-turn, which Continue sends on. */
  pausedWorking: text('paused_working', { mode: 'json' }).$type<string[]>().notNull().default([]),
  /** Turns the crew's messages started in the lead since the user last wrote. */
  rounds: integer('rounds').notNull().default(0),
  /** The user stopped the lead: what the members send waits until they write to it. */
  held: integer('held').$type<0 | 1>().notNull().default(0),
  /** The members that ended with the lead and come back with it, and which of them were stopped mid-turn. */
  endedWith: text('ended_with', { mode: 'json' }).$type<{ id: string; cutOff: boolean }[]>(),
  createdAt: integer('created_at').notNull(),
});

export const crewMembers = sqliteTable('crew_members', {
  sessionId: text('session_id').primaryKey(),
  leadId: text('lead_id').notNull(),
  /** The session that started it: the lead or another member. */
  parentId: text('parent_id').notNull(),
  role: text('role', { mode: 'json' }).$type<CrewRole>().notNull(),
  label: text('label').notNull(),
  place: text('place').$type<'shared' | 'own'>().notNull(),
  /** The user stopped it: what its own members send waits until it goes on. */
  held: integer('held').$type<0 | 1>().notNull().default(0),
  createdAt: integer('created_at').notNull(),
}, (table) => [index('idx_crew_members_lead').on(table.leadId)]);

/** The board. */
export const crewAssignments = sqliteTable('crew_assignments', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  leadId: text('lead_id').notNull(),
  /** Null while it is planned. */
  memberId: text('member_id'),
  role: text('role').notNull(),
  parentId: text('parent_id').notNull(),
  title: text('title').notNull(),
  text: text('text').notNull(),
  place: text('place').$type<'shared' | 'own'>().notNull(),
  territory: text('territory', { mode: 'json' }).$type<string[]>().notNull().default([]),
  after: text('after_ids', { mode: 'json' }).$type<number[]>().notNull().default([]),
  state: text('state').$type<CrewAssignmentState>().notNull(),
  report: text('report'),
  unreported: integer('unreported').$type<0 | 1>().notNull().default(0),
  createdAt: integer('created_at').notNull(),
  openedAt: integer('opened_at'),
  closedAt: integer('closed_at'),
}, (table) => [index('idx_crew_assignments_lead').on(table.leadId)]);

/** What sessions of a crew wrote each other; one without `delivered_at` waits for its reader's turn to end. */
export const crewMessages = sqliteTable('crew_messages', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  leadId: text('lead_id').notNull(),
  fromId: text('from_id').notNull(),
  toId: text('to_id').notNull(),
  part: text('part', { mode: 'json' }).$type<CrewMessagePart>().notNull(),
  assignmentId: integer('assignment_id'),
  /** It starts no turn by itself and goes with the next message that does. */
  quiet: integer('quiet').$type<0 | 1>().notNull().default(0),
  at: integer('at').notNull(),
  deliveredAt: integer('delivered_at'),
}, (table) => [index('idx_crew_messages_to').on(table.toId, table.deliveredAt)]);

/** What the lead asked the user to approve. */
export const crewProposals = sqliteTable('crew_proposals', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  leadId: text('lead_id').notNull(),
  kind: text('kind').$type<CrewProposal['kind']>().notNull(),
  said: text('said').notNull(),
  roles: text('roles', { mode: 'json' }).$type<CrewRole[]>().notNull(),
  limit: integer('member_limit').notNull(),
  templateName: text('template_name'),
  forRole: text('for_role'),
  state: text('state').$type<CrewProposal['state']>().notNull(),
  savedAs: text('saved_as'),
  at: integer('at').notNull(),
  answeredAt: integer('answered_at'),
}, (table) => [index('idx_crew_proposals_lead').on(table.leadId)]);

/** Standing agents (spec 2027-01-02-standing-agents-design): what the user decided about each, and its own notes. */
export const standingAgents = sqliteTable('standing_agents', {
  id: text('id').primaryKey(),
  draft: text('draft', { mode: 'json' }).$type<StandingDraft>().notNull(),
  notes: text('notes').notNull().default(''),
  pausedAt: integer('paused_at'),
  /** When its wakings were last set (null before this column: created_at). */
  scheduledAt: integer('scheduled_at'),
  openedAt: integer('opened_at').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** One waking. It outlives its session, which the retention sweep takes. */
export const standingRounds = sqliteTable('standing_rounds', {
  id: text('id').primaryKey(),
  agentId: text('agent_id').notNull(),
  sessionId: text('session_id').notNull(),
  place: text('place').notNull(),
  /** The branch it works on, and its worktree while it has one; null outside a repository. */
  branch: text('branch'),
  tree: text('tree'),
  startedAt: integer('started_at').notNull(),
  endedAt: integer('ended_at'),
  end: text('end').$type<RoundEnd>(),
  words: text('words').notNull().default(''),
}, (table) => [
  index('idx_standing_rounds_agent').on(table.agentId, table.startedAt), index('idx_standing_rounds_session').on(table.sessionId),
]);

/** What a round left; `seen_at` is when the user dealt with it. */
export const standingResults = sqliteTable('standing_results', {
  id: text('id').primaryKey(),
  agentId: text('agent_id').notNull(),
  roundId: text('round_id').notNull(),
  at: integer('at').notNull(),
  title: text('title').notNull(),
  text: text('text').notNull(),
  url: text('url'),
  seenAt: integer('seen_at'),
}, (table) => [index('idx_standing_results_agent').on(table.agentId, table.at)]);

/** What a session proposed with `standing_propose`. */
export const standingProposals = sqliteTable('standing_proposals', {
  id: text('id').primaryKey(),
  sessionId: text('session_id').notNull(),
  said: text('said').notNull(),
  draft: text('draft', { mode: 'json' }).$type<StandingDraft>().notNull(),
  agentId: text('agent_id'),
  was: text('was', { mode: 'json' }).$type<StandingDraft>(),
  state: text('state').$type<StandingProposal['state']>().notNull(),
  at: integer('at').notNull(),
  answeredAt: integer('answered_at'),
}, (table) => [index('idx_standing_proposals_session').on(table.sessionId)]);

/**
 * The Claude configuration directories Orbital watches and launches under
 * (spec 2026-10-04-multiple-claude-directories-design § 1): `~/.claude`, a
 * work `~/.claude-work`, … Row 1 is seeded at boot, not by the migration,
 * because only the running server knows the home directory.
 *
 * `path` is stored `~`-expanded and `path.resolve`d, never `realpath`ed: the
 * CLI keys its keychain login on the exact `CLAUDE_CONFIG_DIR` string, so the
 * spelling the user gave is the one that is passed. Autoincrement, so an id
 * is never handed out twice and a removed directory's rows can never be
 * claimed by a later one through a reused id.
 */
export const claudeDirs = sqliteTable('claude_dirs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  /** The user's label — `Personal`, `Work`. */
  name: text('name').notNull(),
  path: text('path').notNull().unique(),
  /** Epoch ms. */
  createdAt: integer('created_at').notNull(),
  /**
   * The provider whose sessions run under this directory. Declared last, as
   * a column added to an existing table is.
   */
  provider: text('provider').notNull().default(DEFAULT_PROVIDER),
});

/**
 * The domains a session allowed its generated views to fetch from (spec
 * 2026-11-18-generated-views-design § Isolation and network): one row per
 * domain, wherever the click was made. A cleared session's successor starts
 * with none.
 */
export const viewDomainApprovals = sqliteTable(
  'view_domain_approvals',
  {
    sessionId: text('session_id').notNull(),
    /** Lower case, no scheme (`normaliseLiveDomain`). */
    domain: text('domain').notNull(),
    /** Epoch ms. */
    approvedAt: integer('approved_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.sessionId, table.domain] })],
);

/**
 * A session's armed alert (spec 2026-12-21-armed-alert-design): one row per
 * armed moment, keyed by `momentKey` (`stop`, `checklist`, `step:<id>`). A
 * moment that rings or is dropped loses its row; the user's route replaces
 * the set. Survives a restart, so a moment that came while the server was
 * down can still ring on start (`AlertsService.recover`).
 */
export const armedAlerts = sqliteTable(
  'armed_alerts',
  {
    sessionId: text('session_id').notNull(),
    momentKey: text('moment_key').notNull(),
    /** Epoch ms. */
    armedAt: integer('armed_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.sessionId, table.momentKey] })],
);

/**
 * What the agent proposed with `propose_alert` and what the user made of it
 * (spec 2026-12-21-armed-alert-design § 7). Kept after it is answered: the
 * transcript's card reads its state, and a moment is never proposed twice in
 * one session.
 */
export const alertProposals = sqliteTable(
  'alert_proposals',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id').notNull(),
    momentKey: text('moment_key').notNull(),
    reason: text('reason').notNull(),
    state: text('state').$type<'pending' | 'allowed' | 'declined' | 'superseded' | 'late'>().notNull(),
    /** Epoch ms. */
    createdAt: integer('created_at').notNull(),
    answeredAt: integer('answered_at'),
    /** Allowed ones: what became of the moment. */
    outcome: text('outcome').$type<'rang' | 'cancelled'>(),
    outcomeAt: integer('outcome_at'),
  },
  (table) => [index('idx_alert_proposals_session').on(table.sessionId, table.createdAt)],
);

/**
 * The ORBITAL rows armed alerts leave in a session's transcript: each ring,
 * and moments dropped without ringing (spec 2026-12-21-armed-alert-design
 * § 10). Merged into the messages at their time, as failed compactions are.
 */
export const alertLog = sqliteTable(
  'alert_log',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    sessionId: text('session_id').notNull(),
    /** Epoch ms. */
    at: integer('at').notNull(),
    kind: text('kind').$type<'rang' | 'dropped'>().notNull(),
    text: text('text').notNull(),
    /** `momentKey`s. */
    moments: text('moments', { mode: 'json' }).$type<string[]>().notNull(),
    /** `rang`: the `AlertReason`; `dropped`: `{ cause }`. */
    detail: text('detail', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  },
  (table) => [index('idx_alert_log_session').on(table.sessionId, table.at)],
);

/**
 * The notes the agent keeps for the user in a session (spec
 * 2026-12-12-session-notes-design): a one-line title and a markdown body,
 * listed newest first. Not in the transcript, so a rewind
 * keeps them. A fork, a handoff or a Clear on the same device copies them to
 * the new session under the same ids; deleting the session deletes them
 * (`deleteSessionRows`), archiving keeps them. The user's deletion only
 * marks a note (`deleted_at`), so it can be restored.
 */
export const sessionNotes = sqliteTable(
  'session_notes',
  {
    /**
     * Short and opaque; the agent sees it through `notes_list` and its tools'
     * results. Unique within its session only: a fork's copy keeps the ids
     * the forked conversation remembers.
     */
    id: text('id').notNull(),
    sessionId: text('session_id').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    /** The user asked for the note (`notes_add`'s `asked`); false, the agent saved it on its own. */
    asked: integer('asked', { mode: 'boolean' }).notNull().default(false),
    /** Epoch ms. */
    createdAt: integer('created_at').notNull(),
    /** Epoch ms. */
    updatedAt: integer('updated_at').notNull(),
    /**
     * Epoch ms of the user's deletion; null while the note stands. Restorable
     * for ever; the agent's `notes_remove` deletes the row instead.
     */
    deletedAt: integer('deleted_at'),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.id] }),
    index('idx_session_notes_session').on(table.sessionId, table.createdAt),
  ],
);

/**
 * Orbital's fingerprint of each `.mcp.json` server the user allowed through
 * it (spec 2026-10-08-mcpjson-approval-design § Behaviour 4). The CLI keys an
 * approval by name alone; a server whose entry no longer hashes to its row
 * here counts as undecided again. Denied servers have no row.
 */
export const mcpjsonApprovals = sqliteTable(
  'mcpjson_approvals',
  {
    /** The project's real path, as the CLI keys its project entries. */
    project: text('project').notNull(),
    /** The server's name as `.mcp.json` writes it. */
    name: text('name').notNull(),
    /** `entryHash` of the server's `.mcp.json` entry when it was allowed. */
    hash: text('hash').notNull(),
    /** Epoch ms. */
    approvedAt: integer('approved_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.project, table.name] })],
);

/**
 * One rolled-up row per session, written by the indexer and the watcher tail
 * from `computeStats` (spec `2026-09-20-session-stats-design` § Data model).
 *
 * Money is deliberately absent: cost is derived at read time from these token
 * columns and the pricing table that ships with the build, so a price change
 * reprices history without a reindex. `statsVersion` records which definition
 * of these columns produced the row — the indexer recomputes when it is stale,
 * even for a file whose mtime and size have not moved.
 */
export const sessionStats = sqliteTable('session_stats', {
  sessionId: text('session_id')
    .primaryKey()
    .references(() => sessions.id, { onDelete: 'cascade' }),
  apiMs: integer('api_ms').notNull().default(0),
  localToolMs: integer('local_tool_ms').notNull().default(0),
  mcpMs: integer('mcp_ms').notNull().default(0),
  subagentMs: integer('subagent_ms').notNull().default(0),
  turns: integer('turns').notNull().default(0),
  inputTokens: integer('input_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  cacheReadTokens: integer('cache_read_tokens').notNull().default(0),
  cacheCreationTokens: integer('cache_creation_tokens').notNull().default(0),
  cacheCreation5mTokens: integer('cache_creation_5m_tokens').notNull().default(0),
  cacheCreation1hTokens: integer('cache_creation_1h_tokens').notNull().default(0),
  thinkingTokens: integer('thinking_tokens').notNull().default(0),
  /** The flat display sum of sidechain usage; `subagentUsage` is its priceable form. */
  subagentTokens: integer('subagent_tokens').notNull().default(0),
  /** Sidechain usage per the subagent's own model id — subagents often run a cheaper one. */
  subagentUsage: text('subagent_usage', { mode: 'json' })
    .$type<Record<string, SubagentModelUsage>>()
    .notNull()
    .default({}),
  toolCalls: integer('tool_calls').notNull().default(0),
  toolErrors: integer('tool_errors').notNull().default(0),
  toolBreakdown: text('tool_breakdown', { mode: 'json' })
    .$type<Record<string, ToolStat>>()
    .notNull()
    .default({}),
  statsVersion: integer('stats_version').notNull().default(0),
  /**
   * When the conversation was read for this, epoch ms: a session that did
   * something later is counted again. Null for one whose conversation is in a
   * file, which the indexer watches.
   */
  countedAt: integer('counted_at'),
  /** Waiting on the user inside tool calls — never part of the four work columns above. */
  humanWaitMs: integer('human_wait_ms').notNull().default(0),
  /** `AskUserQuestion` and `ExitPlanMode` runs, kept out of `toolBreakdown`. */
  humanBreakdown: text('human_breakdown', { mode: 'json' })
    .$type<Record<string, ToolStat>>()
    .notNull()
    .default({}),
  /** Permission waits by the prompted tool's name; `ms` and `buckets` are the wait. */
  permissionBreakdown: text('permission_breakdown', { mode: 'json' })
    .$type<Record<string, ToolStat>>()
    .notNull()
    .default({}),
  /**
   * What the session's driver counted its answers to cost. Null for Claude's,
   * whose tokens are priced at read time, and where it was not told.
   */
  takenCost: text('taken_cost', { mode: 'json' }).$type<TakenCost>(),
});

/**
 * Every permission prompt the Runner parked and then settled — shown and
 * answered — for the sessions Orbital runs (ADR
 * `permission-waits-are-measured-by-the-runner-only`). `computeStats` reads a
 * session's rows beside its transcript to cut the wait out of the prompted
 * tool. Question and plan decisions are not here: the transcript times them.
 */
export const permissionWaits = sqliteTable(
  'permission_waits',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    sessionId: text('session_id').notNull(),
    /** The prompted tool's `tool_use` id — a sidechain one for a subagent's prompt. */
    toolUseId: text('tool_use_id').notNull(),
    /** What the runner was asked about; the transcript's own name wins when it has one. */
    toolName: text('tool_name').notNull(),
    /** The main-chain `Agent` call a subagent's prompt came from; null for the main loop's own. */
    agentToolUseId: text('agent_tool_use_id'),
    /** Epoch ms. */
    shownAt: integer('shown_at').notNull(),
    /** Epoch ms. */
    answeredAt: integer('answered_at').notNull(),
    outcome: text('outcome').$type<PermissionOutcome>().notNull(),
  },
  (table) => [
    index('idx_permission_waits_session').on(table.sessionId),
    check('permission_wait_outcome_check', sql`${table.outcome} IN ('allowed','denied','aborted')`),
  ],
);

export const tags = sqliteTable('tags', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  hue: integer('hue').notNull(),
  isDefault: integer('is_default').notNull().default(0),
  /**
   * The tag clump's home spot on the space map, in world units — written
   * when the user drops a dragged body somewhere new (tag clusters, agreed
   * 2026-09-18). Null = the automatic circle layout places it. Both set or
   * both null; the client is what maintains that.
   */
  anchorX: real('anchor_x'),
  anchorY: real('anchor_y'),
  /**
   * Where the tag stands in every tag list, ascending; the user sets it by
   * dragging (spec 2026-10-25-tag-toggles-and-order-design § 2). A new tag
   * takes the last one. Ties, which only a seed can leave, fall back to id.
   */
  position: integer('position').notNull().default(0),
  /**
   * The tag's id across the group (spec 2026-10-24-group-shared-settings-design
   * § Tags): a rename on one member renames the same tag on every other.
   * Never null in practice: a row inserted without one gets one from the
   * `tags_uuid_on_insert` trigger (migration `0035_group_shared_tags`).
   */
  uuid: text('uuid').$defaultFn(() => randomUUID()),
  /** When the shared fields (name, hue, default) were last set, as a shared setting's stamp; the anchor is not one of them. */
  stampAt: integer('stamp_at').notNull().default(0),
  /** The device they were set on; empty for this device itself. */
  stampOrigin: text('stamp_origin').notNull().default(''),
}, (table) => [
  // Exactly one default tag: untagged sessions fall back to it, and a second
  // one would be undeletable dead weight (the delete route refuses defaults).
  uniqueIndex('tags_one_default').on(table.isDefault).where(sql`${table.isDefault} = 1`),
  uniqueIndex('tags_uuid').on(table.uuid),
]);

/**
 * Tags deleted in the group (spec 2026-10-24-group-shared-settings-design §
 * Tags → Deleting): the stamp travels so an offline member deletes the tag
 * at its catch-up, and a later re-create of the same name wins over it.
 */
export const tagTombstones = sqliteTable('tag_tombstones', {
  uuid: text('uuid').primaryKey(),
  name: text('name').notNull(),
  stampAt: integer('stamp_at').notNull(),
  stampOrigin: text('stamp_origin').notNull(),
});

export const sessionTags = sqliteTable(
  'session_tags',
  {
    sessionId: text('session_id').notNull(),
    tagId: integer('tag_id').notNull(),
    origin: text('origin').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.tagId, table.origin] }),
    check('origin_check', sql`${table.origin} IN ('rule','manual','manual_removed')`),
  ],
);

export const tagRules = sqliteTable(
  'tag_rules',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    tagId: integer('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    enabled: integer('enabled').$type<0 | 1>().notNull().default(1),
    condition: text('condition').$type<TagRule['condition']>().notNull(),
    pattern: text('pattern').notNull(),
  },
  (table) => [
    check(
      'condition_check',
      sql`${table.condition} IN ('path_matches','title_contains','permission_is')`,
    ),
  ],
);

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  /**
   * When a shared value was set (spec 2026-10-24-group-shared-settings-design,
   * `SettingStamp`): wall-clock ms; 0 for a seeded default or a value from
   * before sync, -1 after this device joined a group. Read only for the keys
   * in `SHARED_SETTING_KEYS`.
   */
  stampAt: integer('stamp_at').notNull().default(0),
  /** The device the shared value was set on; empty for this device itself. */
  stampOrigin: text('stamp_origin').notNull().default(''),
});

/**
 * Sessions the retention sweep removed, so the indexer does not put them
 * straight back (spec 2026-09-21-settings-sections-design § 4).
 *
 * This table exists because deleting the row is not enough: `indexProjects`
 * walks every `.jsonl` under `<claudeDir>/projects` and inserts anything the
 * database lacks, at boot and on every file event, so a swept session whose
 * transcript is still on disk would reappear within seconds. Orbital only
 * ever reads `~/.claude` — deleting the transcript is not on the table — so
 * the alternative is remembering the decision here.
 *
 * `sweptAt` is what keeps this from becoming a permanent blocklist. A
 * transcript whose mtime is NEWER than its tombstone has been written to
 * since the sweep, which means the session was resumed — the user is using
 * it again, and it has to come back. The indexer drops the tombstone and
 * indexes it normally. Only a file that has not moved since the sweep stays
 * hidden.
 */
export const sweptSessions = sqliteTable('swept_sessions', {
  /** The session id, which is also its transcript's filename stem, or the provider's own id of the conversation where that is another. */
  id: text('id').primaryKey(),
  /** Epoch ms of the sweep that removed it. Compared against file mtime. */
  sweptAt: integer('swept_at').notNull(),
});

/**
 * Context compactions the CLI reported as failed (spec
 * 2026-09-28-context-compaction-design § Failure). The CLI writes nothing
 * about a failure into the transcript, so without this table the mark would
 * disappear on reload.
 *
 * `id` is the transcript row's own id, so the live mark and the reloaded one
 * are the same row to the client. `preTokens` is the session's context
 * reading when the compaction started. `clearedAt` is when the failure
 * stopped being the session's current state — the next turn started, or a
 * compaction succeeded — which is how `lastCompactionFailed` survives a
 * restart without a second source of truth. The mark itself stays.
 */
export const compactionFailures = sqliteTable(
  'compaction_failures',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id').notNull(),
    /** Epoch ms. */
    at: integer('at').notNull(),
    error: text('error'),
    preTokens: integer('pre_tokens'),
    trigger: text('trigger').$type<'manual' | 'auto'>().notNull(),
    durationMs: integer('duration_ms'),
    clearedAt: integer('cleared_at'),
  },
  (table) => [index('idx_compaction_failures_session').on(table.sessionId, table.at)],
);

/**
 * Every background task an Orbital session has had — shells, monitors,
 * workflows, MCP tasks — so ended tasks, their exit codes and the path to
 * their output survive a restart of the server (spec
 * 2026-09-28-background-tasks-design § 2 Persistence). One row per task,
 * written through by `BackgroundTaskStore` on every change; the columns are
 * the wire's `BackgroundTaskInfo` plus `outputPath`, which never leaves the
 * server. A row still `running` at boot is ended without a status: its CLI
 * died with the previous server.
 *
 * The foreign key documents the ownership; SQLite does not enforce it here
 * (`foreign_keys` is off), so the retention sweep deletes these rows itself.
 */
export const backgroundTasks = sqliteTable(
  'background_tasks',
  {
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    taskId: text('task_id').notNull(),
    kind: text('kind').$type<'shell' | 'monitor' | 'workflow' | 'mcp'>().notNull(),
    label: text('label').notNull(),
    command: text('command'),
    state: text('state').$type<'running' | 'ended'>().notNull(),
    status: text('status').$type<'completed' | 'failed' | 'stopped'>(),
    exitCode: integer('exit_code'),
    /** Epoch ms. */
    startedAt: integer('started_at').notNull(),
    endedAt: integer('ended_at'),
    toolUseId: text('tool_use_id'),
    /** Where the CLI writes the task's output, as the CLI named it — never built by Orbital. */
    outputPath: text('output_path'),
  },
  (table) => [primaryKey({ columns: [table.sessionId, table.taskId] })],
);

/**
 * A rewind the user picked and has not sent yet, one per session at most
 * (spec 2026-09-29-rewind-design § Pending rewind). Nothing about the
 * transcript file changes until the next send, so this row is what makes the
 * cut stick: while it exists the messages API ends the live branch before
 * `targetUuid`, and every revive path resumes at `forkUuid` instead of the
 * file's newest leaf. It survives a restart for the same reason.
 */
export const pendingRewinds = sqliteTable('pending_rewinds', {
  sessionId: text('session_id').primaryKey(),
  /** The picked user entry — the start of the turn being dropped. */
  targetUuid: text('target_uuid').notNull(),
  /** The target's `parentUuid`: what `resumeSessionAt` receives. */
  forkUuid: text('fork_uuid').notNull(),
  /**
   * What `resumeDropsTurn` receives: the target, but only when it was the
   * newest human prompt of the live branch. The CLI's guard refuses a range
   * holding a second prompt, so a deeper rewind goes unguarded (null).
   */
  dropsTurn: text('drops_turn'),
  /** N, as the client counted it at pick time. */
  hiddenCount: integer('hidden_count').notNull(),
  /** The picked message's text, for the composer. */
  text: text('text').notNull(),
  /** What the composer held before the pick, handed back on Cancel. */
  priorDraft: text('prior_draft').notNull(),
  /** Epoch ms. */
  createdAt: integer('created_at').notNull(),
});

/**
 * Rewinds that were sent — what gives the divider at a fork its count
 * (spec § Pending rewind). A fork on the live branch with no row here was
 * rewound in the terminal. `targetUuid` is kept beyond the spec's columns:
 * until the new prompt lands in the file the target is still on the live
 * branch, and the messages API keeps cutting there meanwhile.
 */
export const rewinds = sqliteTable(
  'rewinds',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    sessionId: text('session_id').notNull(),
    forkUuid: text('fork_uuid').notNull(),
    targetUuid: text('target_uuid').notNull(),
    hiddenCount: integer('hidden_count').notNull(),
    /** Epoch ms. */
    at: integer('at').notNull(),
  },
  (table) => [index('idx_rewinds_session').on(table.sessionId, table.at)],
);

/**
 * The walkthrough narration, one row per session, replaced on each run (spec
 * 2026-09-30-narrate-out-of-band-design § Storage and state). Written only
 * by `NarrationStore`. `intents` is the last `done` run's answer: a new run
 * leaves it standing while `running`, so the page keeps its grouping until
 * the new answer lands, and a `failed` run clears it. A row still
 * `running` at boot is `failed` / `error`: its query died with the previous
 * server.
 */
export const narrations = sqliteTable(
  'narrations',
  {
    sessionId: text('session_id').primaryKey(),
    status: text('status').$type<'running' | 'done' | 'failed'>().notNull(),
    /** The model the query was asked on, as the setting named it; empty for a provider's own default. */
    model: text('model').notNull(),
    /** `NarrationIntent[]` as JSON text. Read it through `NarrationStore`, never raw. */
    intents: text('intents'),
    failure: text('failure').$type<'refused' | 'unparsable' | 'error'>(),
    /** Epoch ms. */
    startedAt: integer('started_at').notNull(),
    finishedAt: integer('finished_at'),
  },
  (table) => [
    check('narration_status_check', sql`${table.status} IN ('running','done','failed')`),
  ],
);

/**
 * Phones paired with this Mac (spec 2026-09-30-mobile-remote-design § 3).
 * `id` is the phone's device id (its public key, base64url). `notifications`
 * is the phone's own five rows as JSON — copied from the desktop's at pairing
 * and edited only from the phone (§ 5).
 */
export const remoteDevices = sqliteTable('remote_devices', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  platform: text('platform').notNull(),
  kind: text('kind'),
  pairedAt: integer('paired_at').notNull(),
  lastSeenAt: integer('last_seen_at'),
  notifications: text('notifications').notNull(),
});
export type RemoteDeviceRow = typeof remoteDevices.$inferSelect;

/**
 * The roster this device holds of its group (ADR
 * the-group-has-one-primary-device): the document the primary signs. At
 * most one row; none while this device is alone. `remote_devices` holds only
 * the devices this one has a relay pair with.
 */
export const groupRoster = sqliteTable('group_roster', {
  /** The founder's id: the group's id, which a hand-over of the primary role does not change. */
  groupId: text('group_id').primaryKey(),
  /** The random id the primary chose when it founded this group. */
  founding: text('founding').notNull(),
  version: integer('version').notNull(),
  dissolved: integer('dissolved', { mode: 'boolean' }).notNull(),
  /** The primary's signature over the document. */
  sig: text('sig').notNull(),
  /** The document's hand-overs of the primary role (`RosterDoc.handovers`) as JSON; null while there was none. */
  handovers: text('handovers'),
});

/** The members the document names, with the kind each one's pairing proved and the version that added it. */
export const groupMembers = sqliteTable('group_members', {
  id: text('id').primaryKey(),
  kind: text('kind').notNull(),
  addedAt: integer('added_at').notNull(),
  addedVersion: integer('added_version').notNull(),
});

/**
 * The group this device belongs to, or is joining by a ceremony, at most
 * one row (`Membership`): its primary's id, its founding id (null while a
 * ceremony named only the primary), the highest version taken of it, and
 * whether this device is still a member. Kept apart from the document, so a
 * device whose document was dropped takes only its own primary's, above that version.
 */
export const groupMembership = sqliteTable('group_membership', {
  groupId: text('group_id').primaryKey(),
  founding: text('founding'),
  version: integer('version').notNull(),
  member: integer('member', { mode: 'boolean' }).notNull(),
  /** `Membership.left`: the founding and version of the group left before, joined again by a ceremony; both or neither. */
  leftFounding: text('left_founding'),
  leftVersion: integer('left_version'),
  /** `Membership.ended`: why the primary ended this device's membership, and its id and name, until acknowledged; all or none. */
  endedWhy: text('ended_why'),
  endedBy: text('ended_by'),
  endedByName: text('ended_by_name'),
  /** `Membership.expires`: while a join waits for its primary's first roster, when its code stops working. */
  joinExpires: integer('join_expires'),
});

/**
 * Pairs that end once the document that ends them (`state`, a roster state
 * as JSON) reached the device and it acknowledged it; nothing is served to
 * it meanwhile.
 */
export const groupExits = sqliteTable('group_exits', {
  id: text('id').primaryKey(),
  state: text('state').notNull(),
  /** When the exit began: past `EXIT_MAX_MS` the pair ends anyway. */
  since: integer('since').notNull(),
});

/** Each member's description, signed by the member itself or by the primary. */
export const groupDescriptions = sqliteTable('group_descriptions', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  os: text('os').notNull(),
  links: integer('links', { mode: 'boolean' }).notNull(),
  describedAt: integer('described_at').notNull(),
  describedBy: text('described_by').notNull(),
  sig: text('sig').notNull(),
});

/** The notices of members that left, each signed by the member that left, while they hold. */
export const groupLeft = sqliteTable('group_left', {
  id: text('id').primaryKey(),
  groupId: text('group_id').notNull(),
  founding: text('founding').notNull(),
  version: integer('version').notNull(),
  at: integer('at').notNull(),
  sig: text('sig').notNull(),
});

/**
 * Pairs this device revoked while the relay could not be told: each is
 * posted to `/pair/revoke` at the next relay `ok`, and goes once the relay
 * answers it.
 */
export const pendingRevokes = sqliteTable('pending_revokes', {
  id: text('id').primaryKey(),
});

/**
 * The last sessions and tags each group member showed this device, as the
 * member sent them, so a member that is offline at a restart is still on
 * the map, dimmed. `seen_at`: when the member was last heard from.
 */
export const memberSnapshots = sqliteTable('member_snapshots', {
  memberId: text('member_id').primaryKey(),
  sessions: text('sessions').notNull(),
  tags: text('tags').notNull(),
  seenAt: integer('seen_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/**
 * Every failure Orbital caught, from either side of the wire. See
 * `docs/superpowers/specs/2026-09-17-error-surface-design.md`.
 *
 * Nothing here is trimmed or redacted on the way in — a local tool has no one
 * to hide a stack trace from, and the whole point is that the real text
 * arrives. Retention is a cap, not a clock: `ErrorLog.record` prunes to the
 * newest 1000 rows, which is only a runaway guard.
 *
 * `context` is JSON *text* on disk and a parsed object on the wire; the
 * parsing (and the tolerance for a row whose JSON is corrupt) lives in
 * `src/errors/log.ts`, so nothing else has to remember which side it is on.
 */
export const errors = sqliteTable(
  'errors',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** Epoch ms. */
    at: integer('at').notNull(),
    source: text('source').$type<ErrorSource>().notNull(),
    kind: text('kind').$type<ErrorKind>().notNull(),
    sessionId: text('session_id'),
    message: text('message').notNull(),
    detail: text('detail'),
    /** JSON object as text. Read it through `ErrorLog`, never raw. */
    context: text('context'),
    /** When the user marked this row read. Null while it still sits in the
     * unread inbox; a stamped row leaves the list but stays in the table. */
    seenAt: integer('seen_at'),
    /** The issue this row was reported as on Orbital's GitHub; null until it is. */
    issueUrl: text('issue_url'),
  },
  (table) => [
    index('idx_errors_at').on(sql`${table.at} DESC`),
    check('error_source_check', sql`${table.source} IN ('server','web')`),
  ],
);

/**
 * Harness templates: a checklist written down once for one kind of work
 * (spec 2026-09-30-session-harness-design § Template). Steps and inputs are
 * stored whole — the editor saves a template as one document.
 */
export const harnessTemplates = sqliteTable('harness_templates', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  tags: text('tags', { mode: 'json' }).$type<string[]>().notNull().default([]),
  inputs: text('inputs', { mode: 'json' }).$type<HarnessInput[]>().notNull().default([]),
  steps: text('steps', { mode: 'json' }).$type<HarnessStep[]>().notNull().default([]),
  /** Read through `normalizeOptions`: a field missing here is at its default. */
  options: text('options', { mode: 'json' }).$type<Partial<HarnessOptions>>().notNull().default({}),
  /** Epoch ms. */
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  /**
   * The project the template belongs to (`projectRootOf`), null for a global
   * one (spec 2026-10-02-harness-redesign-design § Template scope).
   */
  scopeRoot: text('scope_root'),
  /** 1 while it is a drafting conversation's draft the user has not saved. */
  draft: integer('draft').$type<0 | 1>().notNull().default(0),
  /**
   * The ids of the steps the user marked to ring (spec
   * 2026-12-21-armed-alert-design § 1). Written only by the user's own route;
   * a save of the template keeps those of its steps that still exist.
   */
  ringSteps: text('ring_steps', { mode: 'json' }).$type<string[]>().notNull().default([]),
  /** Whether a session's agent may start it (`AgentStart`). */
  agentStart: text('agent_start').$type<AgentStart>().notNull().default('offer'),
  /** 1 from an agent's change until the user saves it. */
  byAgent: integer('by_agent').$type<0 | 1>().notNull().default(0),
});

/**
 * A session's harness: a snapshot of the template's steps with the inputs
 * filled in, so editing the template never moves a session already running
 * it. `template_id` is not a foreign key — the template may be deleted.
 */
export const sessionHarnesses = sqliteTable('session_harnesses', {
  sessionId: text('session_id').primaryKey(),
  templateId: integer('template_id'),
  name: text('name').notNull(),
  steps: text('steps', { mode: 'json' }).$type<HarnessStep[]>().notNull(),
  inputs: text('inputs', { mode: 'json' }).$type<Record<string, string>>().notNull(),
  state: text('state', { mode: 'json' }).$type<StepState[]>().notNull(),
  options: text('options', { mode: 'json' }).$type<Partial<HarnessOptions>>().notNull().default({}),
  paused: integer('paused').$type<0 | 1>().notNull().default(0),
  pauseReason: text('pause_reason'),
  autoRounds: integer('auto_rounds').notNull().default(0),
  idleNudges: integer('idle_nudges').notNull().default(0),
  /** Epoch ms. */
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  pauseKind: text('pause_kind').$type<PauseKind>(),
  /** Epoch ms. */
  pausedAt: integer('paused_at'),
  /**
   * When the user removed the harness (epoch ms). The row stays so the step
   * records stay readable; a new harness replaces it.
   */
  removedAt: integer('removed_at'),
});

/**
 * The messages Orbital sent into a session on a harness's account, by the
 * uuid of the user entry they became — so the transcript, read back from the
 * file after any restart, can show them as Orbital's and not the user's
 * (spec 2026-10-02-harness-redesign-design § 3).
 */
export const harnessMessages = sqliteTable(
  'harness_messages',
  {
    uuid: text('uuid').primaryKey(),
    sessionId: text('session_id').notNull(),
    kind: text('kind').$type<HarnessMessageKind>().notNull(),
    /** The step (0-based) the message is about. */
    stepIndex: integer('step_index').notNull(),
    /** Epoch ms. */
    at: integer('at').notNull(),
  },
  (table) => [index('idx_harness_messages_session').on(table.sessionId)],
);

/**
 * The messages other sessions sent into a session, by the uuid of the user
 * entry each became, with the sender as it was then (adr
 * a-message-from-another-session-is-known-by-orbitals-own-record).
 */
export const messageSenders = sqliteTable(
  'message_senders',
  {
    sessionId: text('session_id').notNull(),
    uuid: text('uuid').notNull(),
    sender: text('sender', { mode: 'json' }).$type<SenderSession>().notNull(),
    /** Epoch ms. */
    at: integer('at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.sessionId, table.uuid] })],
);

/**
 * A "Draft in a conversation" session's brief: where its template is saved,
 * and the draft it already saved, so a corrected save updates it instead of
 * adding a second one.
 */
export const harnessInterviews = sqliteTable('harness_interviews', {
  sessionId: text('session_id').primaryKey(),
  /** Null: global. */
  scopeRoot: text('scope_root'),
  model: text('model').notNull(),
  templateId: integer('template_id'),
  /** Epoch ms. */
  createdAt: integer('created_at').notNull(),
});

/**
 * A session waiting for a usage-limit window to reset (spec
 * 2026-10-03-usage-limits-design § Persistence). One per session. Stored
 * whatever the auto-continue setting says, which is read only when it fires.
 */
export const limitWaits = sqliteTable('limit_waits', {
  sessionId: text('session_id').primaryKey(),
  /** Epoch ms. */
  resetsAt: integer('resets_at').notNull(),
  /** The event's `rateLimitType`. */
  windowKind: text('window_kind').notNull(),
  windowLabel: text('window_label').notNull(),
  /** 1 once Cancel was pressed for this wait. */
  cancelled: integer('cancelled').notNull().default(0),
  /** What the user wrote during the wait, in order — `{ text, attachments? }[]`. */
  queued: text('queued', { mode: 'json' }).$type<{ text: string; attachments?: string[] }[]>().notNull().default([]),
  /** Epoch ms. */
  createdAt: integer('created_at').notNull(),
});

/**
 * A session launched into a worktree whose worktree is made in the
 * background (spec 2026-11-09-worktree-setup-in-background-design § Data).
 * One per session, from the launch until it is discarded; kept as `ready`
 * once the session started, so its setup block can still say how long it
 * took.
 */
export const sessionSetups = sqliteTable('session_setups', {
  sessionId: text('session_id').primaryKey(),
  /**
   * `SetupPhase`, or `discarded`: the session is gone and the row stays
   * until what its setup made is rolled back.
   */
  phase: text('phase').$type<'naming' | 'checkout' | 'copy' | 'failed' | 'ready' | 'discarded'>().notNull(),
  /** The step running, or for `failed` the one that failed. */
  step: integer('step').notNull(),
  branch: text('branch'),
  /** The worktree's directory, once reserved. */
  path: text('path'),
  /** The main checkout the worktree is made from. */
  repoRoot: text('repo_root').notNull(),
  /**
   * What the setup has made on disk so far, for a rollback after a restart:
   * `worktree` a reserved directory and a `git worktree add` that may have
   * run. `none` once rolled back.
   */
  made: text('made').$type<'none' | 'worktree'>().notNull().default('none'),
  /** The naming call's name for the session, applied when it starts. */
  title: text('title'),
  /** `SetupLaunchSettings`. */
  launch: text('launch', { mode: 'json' }).$type<{
    cwd: string; base: string; branch?: string; permissionMode: string; model?: string; tagId?: number; claudeDirId?: number;
  }>().notNull(),
  prompt: text('prompt').notNull().default(''),
  attachments: text('attachments', { mode: 'json' }).$type<string[]>().notNull().default([]),
  /** The `.mcp.json` answers New Session sent, written into the worktree too. */
  mcpjson: text('mcpjson', { mode: 'json' }).$type<{ allow: string[]; deny: string[] }>(),
  /** What the user wrote before the session started, in order — `{ text, attachments? }[]`. */
  queued: text('queued', { mode: 'json' }).$type<{ text: string; attachments?: string[] }[]>().notNull().default([]),
  /** 1 once the session process started: the queue is being handed over and nothing is rolled back. */
  sessionStarted: integer('session_started').notNull().default(0),
  /** For `failed`: the plain sentence. */
  message: text('message'),
  errorId: integer('error_id'),
  /** Epoch ms. */
  startedAt: integer('started_at').notNull(),
  readyInMs: integer('ready_in_ms'),
});

/**
 * Past readings of each plan window, what the run-out estimate paces from
 * (spec 2026-10-20-limit-suns-design § 2). Kept per account, pruned to the
 * window as it stands now: a reset, or a percent that fell, drops what came
 * before (`LimitHistory`).
 */
export const limitReadings = sqliteTable(
  'limit_readings',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** The account's e-mail, or `dir:<id>` for a directory whose account is unknown. */
    readingKey: text('reading_key').notNull(),
    /** `windowKeyOf`: the window's kind and label. */
    window: text('window').notNull(),
    percent: real('percent').notNull(),
    /** Epoch ms. */
    resetsAt: integer('resets_at').notNull(),
    /** Epoch ms. */
    readAt: integer('read_at').notNull(),
  },
  (table) => [index('idx_limit_readings_window').on(table.readingKey, table.window, table.readAt)],
);

/**
 * What a harness did and why: ticks, verify failures, nudges, the watcher's
 * verdicts, approvals. The panel's log, and the labelled data a trained
 * continue-judge would need later (spec § What we ruled out).
 */
export const harnessEvents = sqliteTable(
  'harness_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    sessionId: text('session_id').notNull(),
    /** Epoch ms. */
    at: integer('at').notNull(),
    kind: text('kind').$type<HarnessEventKind>().notNull(),
    detail: text('detail', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  },
  (table) => [index('idx_harness_events_session').on(table.sessionId, table.at)],
);

/**
 * The latest `/context` report of each session, whichever way it was taken
 * (spec 2026-11-19-context-report-dialog-design § Opening it from the context
 * read-out): a typed `/context`'s twin, which the indexer reads off the
 * transcript, or one taken on demand from the context read-out, which only
 * lives here. A newer one replaces the row; nothing older is kept. `report`
 * is the wire's `ContextReport`, as JSON. No foreign key is enforced here, so
 * the retention sweep deletes these rows itself.
 */
export const contextReports = sqliteTable('context_reports', {
  sessionId: text('session_id').primaryKey(),
  /** Epoch ms: when the report was taken. */
  takenAt: integer('taken_at').notNull(),
  report: text('report').notNull(),
  /** `transcript` — a typed `/context`'s twin, at `entryUuid`; `readout` — taken from the read-out. */
  origin: text('origin', { enum: ['transcript', 'readout'] }).notNull(),
  /** The `/context` answer's entry uuid when `origin` is `transcript`, else null. */
  entryUuid: text('entry_uuid'),
});

/**
 * Projects a table's columns keyed by their actual DB column name
 * (snake_case) rather than the JS-side camelCase accessor used elsewhere in
 * this file. Passed straight into `db.select(...)`, this keeps the JSON
 * wire format of the raw-passthrough endpoints (e.g. `is_default`,
 * `tag_id`) identical to what the pre-Drizzle `SELECT *` queries produced,
 * without hand-maintaining a parallel column list per table. Key order
 * follows declaration order (`Object.values` over `getTableColumns`
 * preserves insertion order), matching what `SELECT *` would have produced.
 */
type ColumnsByDbName<T extends SQLiteTable> = {
  [C in T['_']['columns'][keyof T['_']['columns']] as C['_']['name']]: C;
};

function snakeColumns<T extends SQLiteTable>(table: T): ColumnsByDbName<T> {
  return Object.fromEntries(
    Object.values(getTableColumns(table)).map((c) => [c.name, c]),
  ) as ColumnsByDbName<T>;
}

export const sessionColumns = snakeColumns(sessions);
export const tagColumns = snakeColumns(tags);
export const tagRuleColumns = snakeColumns(tagRules);

export type ClaudeDirRow = typeof claudeDirs.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type NewSession = typeof sessions.$inferInsert;
export type Tag = typeof tags.$inferSelect;
export type NewTag = typeof tags.$inferInsert;
export type SessionTag = typeof sessionTags.$inferSelect;
export type NewSessionTag = typeof sessionTags.$inferInsert;
export type TagRuleRow = typeof tagRules.$inferSelect;
export type NewTagRule = typeof tagRules.$inferInsert;
export type SettingRow = typeof settings.$inferSelect;
export type NewSettingRow = typeof settings.$inferInsert;
export type ErrorRow = typeof errors.$inferSelect;
export type NewErrorRow = typeof errors.$inferInsert;
export type SessionStatsRow = typeof sessionStats.$inferSelect;
export type NewSessionStats = typeof sessionStats.$inferInsert;
