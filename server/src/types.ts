import type { WalkthroughTag } from './walkthrough/tag.js';
import type { RecentTool } from './transcript/recentTools.js';
import type { HarnessMessageKind } from './harness/types.js';
import type { LiveHookNotice } from '@orbital/shared/hookNotice';
import type { ContextReport } from '@orbital/shared/contextReport';
import type { AlertLogEntry } from '@orbital/shared/alerts';
import type { SenderSession } from '@orbital/shared/sessionMessages';
import type { ToolAction } from '@orbital/shared/toolActions';
export type { ContextReport };

export type SessionSource = 'terminal' | 'web';
/** Why Orbital started a session: a harness template's drafting conversation, or a crew's member. */
export type SessionPurpose = 'harness_draft' | 'crew_member' | 'standing_round';
export type SessionStatus = 'working' | 'needs_input' | 'idle' | 'ended';
/**
 * A permission mode, as the session's provider names it. Any word can be
 * stored: which ones a provider has is in its driver's `modes`, and what
 * becomes of one it lacks is `startMode`'s to say.
 */
export type PermissionMode = string;
export type SubagentState = 'materializing' | 'working' | 'idle' | 'needs_input' | 'ended';

// Re-export RecentTool for API use
export type { RecentTool };
/**
 * Where a session's title came from. `derived` is the indexer's read of the
 * first user turn, `auto` is the titler's, and `manual` is a person's — the
 * only one nothing may overwrite. See
 * `docs/superpowers/specs/2026-09-18-auto-title-design.md`.
 */
export type TitleSource = 'derived' | 'auto' | 'manual';

export interface SessionRow {
  id: string;
  project_dir: string;
  cwd: string;
  title: string;
  first_at: number | null;
  last_at: number | null;
  message_count: number;
  file_size: number;
  source: SessionSource;
  permission_mode: PermissionMode | null;
  model: string | null;
  resolved_model: string | null;
  indexed_mtime: number;
  indexed_size: number;
  /** Context tokens at the end of the last turn, or null if never measured.
   * See db/schema.ts. */
  context_used_tokens: number | null;
  /** The window the session compacts against, or null if the CLI never said. See db/schema.ts. */
  compact_window: number | null;
  /** When the user pinned this session (epoch ms), or null. See db/schema.ts. */
  pinned_at: number | null;
  /** The Runner's claim on this session, null when it holds none. See db/schema.ts. */
  runner_status: SessionStatus | null;
  /** When a restart cut a turn short (epoch ms), null otherwise. See db/schema.ts. */
  interrupted_at: number | null;
  /** When the user ended this session (epoch ms), or null. See db/schema.ts. */
  ended_at: number | null;
  /** The session whose `spawn_session` started this one, or null. See db/schema.ts. */
  spawned_by: string | null;
  /** Why Orbital started this session, or null. See db/schema.ts. */
  purpose: SessionPurpose | null;
  /** The Claude directory the session belongs to. See db/schema.ts. */
  claude_dir_id: number;
  /** The session was started with a progress list. See db/schema.ts. */
  progress_list: boolean;
  /** When the progress list was frozen by a harness, or null. See db/schema.ts. */
  progress_frozen_at: number | null;
  /** The New session dialog's progress list switch at launch, or null. See db/schema.ts. */
  progress_list_choice: boolean | null;
  /** The transcript's length when the session was last moved to another folder, or null. See db/schema.ts. */
  relocated_offset: number | null;
  /** The folder a waiting move takes the session to, or null. See db/schema.ts. */
  pending_move: string | null;
  /** The provider whose agent runs the session. See db/schema.ts. */
  provider: string;
  /** The provider's own id of the conversation, or null when it is `id`. See db/schema.ts. */
  provider_session_id: string | null;
  /** How hard the model was asked to think, or null. See db/schema.ts. */
  effort: string | null;
  /** The group the session is in, or null. See db/schema.ts. */
  galaxy_id: string | null;
  /** When the user took it out of a group (epoch ms), or null. See db/schema.ts. */
  ungrouped_at: number | null;
}

/**
 * One stored transcript image on the wire: a pointer into the server's
 * content-addressed store (`GET /api/images/<ref>`), never the bytes.
 * `w`/`h` are sniffed at store time so the client can reserve the box
 * before decode; null when the sniffer didn't recognise the payload.
 */
export interface ImageRefEntry {
  ref: string;
  w: number | null;
  h: number | null;
  bytes: number;
}

/**
 * How loudly a notice row speaks. The SDK's own vocabulary
 * (`SDKInformationalMessage.level`): `info` shows only in a transcript, which
 * is where Orbital puts it anyway; `notice` is the ordinary answer to a local
 * slash command; `suggestion` and `warning` are meant to stand out.
 */
export type NoticeLevel = 'info' | 'notice' | 'suggestion' | 'warning';

export interface ChatMessage {
  id: string;
  /**
   * `thinking` is Claude's reasoning block — the text it emits before the
   * assistant answer, ahead of any `tool_use`. It gets its own role rather
   * than riding along on an assistant message (a boolean flag, a side
   * array) because the transcript renders it as a distinct block,
   * interleaved in publish order with prose and tool rows rather than
   * folded into either. See
   * `docs/superpowers/specs/2026-09-22-subagent-transcript-panel-design.md` § 7.
   *
   * `notice` is the CLI speaking for itself rather than through the model —
   * a locally-answered slash command's output, a hook's feedback. It is not a
   * turn: nothing about it went to or came from the model, so it carries no
   * `model` and is never folded into a tool run
   * (`docs/domains/locally-answered-slash-commands.md`).
   *
   * `compaction` is the permanent mark a context compaction leaves, success
   * or failure; its facts ride in `compaction`. Like `notice` it is not a
   * turn and never folds into a tool run
   * (spec 2026-09-28-context-compaction-design).
   *
   * `rewind` is the divider where the live branch passes a rewind: one
   * Orbital sent, carrying its count, or one done in the terminal, without
   * one. Like `compaction` it is a mark, not a turn (spec
   * 2026-09-29-rewind-design § Pending rewind).
   */
  role: 'user' | 'assistant' | 'thinking' | 'tool_use' | 'tool_result' | 'notice' | 'compaction' | 'rewind';
  /**
   * The transcript entry this message came from — what a rewind names. Set on
   * every message read from the file and on every live one whose SDK frame
   * carried it. A user turn Orbital sends is not published live (the SDK does
   * not replay stdin); the send route answers with the uuid it set on it
   * instead (spec 2026-09-29-rewind-design § Ids).
   */
  uuid?: string;
  /**
   * `user` rows of a message the CLI folded into a running turn
   * (`foldedUserEntry`): the uuid it was sent under, which the file wrote
   * under `uuid` instead. What tells a sent turn is in the file.
   */
  sentUuid?: string;
  /**
   * The directory the agent was in when it wrote this: the `cwd` of the
   * transcript entry the message came from, the main transcript's or a
   * subagent's. A file link in the message is resolved against it — sent back
   * as `cwd` on `GET /api/files` and the phone's `file_get` (adr
   * a-file-link-resolves-against-the-cwd-it-was-written-in). A live row
   * carries the `cwd` its transcript recorded last when the frame arrived,
   * and none before the transcript recorded one.
   */
  cwd?: string;
  /**
   * `user` rows only: this message can be picked as a rewind target — a human
   * prompt on the live branch with conversation before it and no compaction
   * after it (spec § Which messages can be picked). Only the server knows the
   * chain, so it decides. Absent means not.
   */
  rewindable?: true;
  /**
   * `user` rows only: Orbital sent this on a harness's account — the kickoff,
   * a step it sent the agent on to, a nudge, or a reviewer's findings — so it
   * is Orbital speaking, not the user. `step` is 0-based. Known by the entry's
   * uuid, recorded when it was delivered (spec 2026-10-02-harness-redesign-design § 3).
   */
  harnessMessage?: { kind: HarnessMessageKind; step: number };
  /**
   * `user` rows only: another session sent this, not the user. Orbital knows it
   * from its own record of the delivery, never from the text.
   */
  fromSession?: SenderSession;
  text?: string;
  toolName?: string;
  toolInput?: unknown;
  /**
   * `tool_use` rows only: what the call does, whatever its tool is called.
   * Read through `actionOf`. The long texts stay in `toolInput`.
   */
  action?: ToolAction;
  toolUseId?: string;
  /**
   * `tool_result` of a call that was to make a picture (`action.kind`
   * `image`), where the provider tells this only once the call is over: where
   * the file is, what was drawn, and that it was not because the plan's usage
   * limit is reached, with its reset (ISO) where that is known.
   */
  picture?: { path?: string; prompt?: string; limit?: { resetsAt: string | null } };
  /**
   * `orbital`: `text` is Orbital's own sentence about what happened, for a
   * provider that did not say. It is never quoted as the provider's. Absent:
   * the words are the provider's or the tool's.
   */
  saidBy?: 'orbital';
  timestamp?: string;
  /** Resolved model that produced this assistant message. Absent on user turns. */
  model?: string;
  /**
   * A user turn's machine wrapping (slash-command expansion, system
   * reminders), split off by `splitUserText` so `text` is only what the
   * human typed. `name` verbatim from `<command-name>` incl. the slash,
   * `body` the raw tag blocks, `blocks` how many. The web folds this
   * behind a chip (spec: 2026-09-18-transcript-folding-design).
   * `walkthrough` is the turn's own walkthrough tag, read only from a
   * top-level block — one quoted inside another block is not the turn's
   * (spec: 2026-09-23-walkthrough-design § The wire format).
   */
  command?: { name: string | null; body: string; blocks: number; walkthrough?: WalkthroughTag };
  /** tool_result only: the block carried `is_error: true`. */
  isError?: boolean;
  /**
   * tool_result of an `AskUserQuestion` only: the answers, keyed by the exact
   * question text, as the CLI recorded them beside the prose it gives the
   * model (`toolUseResult.answers`). Absent when it recorded none.
   */
  answers?: Record<string, string>;
  /**
   * `notice` rows only. `command` is the slash command whose output this is
   * (`/context`), absent when the CLI did not say which — a refused command
   * carries no `local_command_run`, and a hook's banner names no command.
   */
  notice?: {
    level: NoticeLevel;
    command?: string;
    /**
     * `move_failed`: a scheduled move to another folder did not happen (spec 2026-12-08-move-a-session-to-another-folder-design).
     * `alert`: an armed alert rang, or its moments were dropped without ringing (spec 2026-12-21-armed-alert-design § 10), its facts in `alert`.
     */
    kind?: 'limit_reset' | 'login_lost' | 'login_restored' | 'move_failed' | 'alert';
    limitReset?: LimitResetNotice;
    /** `login_lost` and `login_restored` rows only. */
    login?: LoginLostNotice | LoginRestoredNotice;
    /** `alert` rows only: the row as the Mac logged it. */
    alert?: AlertLogEntry;
    /**
     * The live row while hooks hold the session (`live_notice`), drawn from
     * this; `text` says the same for a client that predates it.
     */
    hook?: LiveHookNotice;
    /**
     * `/context` answers only: the structured twin of the printout in
     * `text`, read tolerantly from the SDK frame's `context_usage` or the
     * file entry's `contextUsage` (`transcript/notices.ts`). Absent when the
     * CLI attached none or what it attached could not be read; `text` is
     * always there as the fallback.
     */
    contextReport?: ContextReport;
  };
  /** Images this message carries — refs into the image store, never data.
   * A pasted user image is its own message (no text); a tool_result keeps
   * its text beside them. Spec: 2026-09-18-transcript-images-design. */
  images?: ImageRefEntry[];
  /**
   * The row is still being streamed: its text is what the `delta` events
   * have delivered so far. Cleared when the complete block replaces it or
   * the turn ends. Never set on a message read from the file (spec:
   * 2026-09-24-streaming-output-design).
   */
  partial?: true;
  /**
   * The answer or the thinking was cut off, by an interrupt or a message, and
   * its agent keeps no half-written one: the row is gone once the
   * conversation is read again.
   */
  cutOff?: true;
  /** `compaction` rows only. */
  compaction?: CompactionMark;
  /**
   * `rewind` rows only. `hiddenCount` is the N the client counted when the
   * rewind was picked, null for a rewind done in the terminal, which Orbital
   * never counted.
   */
  rewind?: { hiddenCount: number | null };
}


/**
 * A `notice` row with `kind: 'limit_reset'`: a usage-limit wait fired (spec
 * 2026-10-03-usage-limits-design § What the user sees — the divider
 * "LIMIT RESET 15:00 · CONTINUED"). Published live on `session:<id>` only;
 * nothing in the transcript file carries it, so a reload does not show it.
 */
export interface LimitResetNotice {
  /** ISO — the window's reset, not the moment the wait fired. */
  resetsAt: string;
  windowLabel: string;
  /** Something was sent: the queued messages or the continuation text. */
  continued: boolean;
  /** The text sent, or null when nothing was. */
  sent: string | null;
}

/** Which login a notice is about: the profile's own, or its Claude Design sign-in. */
export type LoginKind = 'claude' | 'design';

/**
 * A `notice` row with `kind: 'login_lost'`: a turn ended on a lost login, or
 * a DesignSync call failed for want of a Claude Design sign-in (spec
 * 2026-10-21-log-in-from-orbital-design § 3, § 7). `text` is the CLI's
 * sentence. Built live by the runner and on reload by the transcript
 * parser, which knows no profile — its `claudeDirId` is null, and the web
 * uses the session's.
 */
export interface LoginLostNotice {
  kind: LoginKind;
  claudeDirId: number | null;
  /** The profile's account as the login was, when known. */
  email: string | null;
  /** The CLI says the profile was never logged in, not that its login lapsed. */
  neverLoggedIn: boolean;
}

/**
 * A `notice` row with `kind: 'login_restored'`: a login succeeded and the
 * session was continued — "Logged in as <e-mail> · continued". Published
 * live on `session:<id>` only, like `limit_reset`.
 */
export interface LoginRestoredNotice {
  kind: LoginKind;
  email: string | null;
  /** The account before the login, when it was another (`LOGGED IN AS <new>, NOT <old>`). */
  previousEmail: string | null;
  continued: boolean;
}

/**
 * What one compaction left behind, as both the live stream and the transcript
 * file can say it. Only what was reported: a figure the CLI did not give is
 * null, never estimated (spec 2026-09-28-context-compaction-design § What the
 * SDK and the transcript give us).
 */
export interface CompactionMark {
  outcome: 'success' | 'failed';
  trigger: 'manual' | 'auto';
  preTokens: number | null;
  /** Success only, and optional there too: absent in some real boundaries. */
  postTokens: number | null;
  durationMs: number | null;
  /** Success only: the summary Claude carries on from, when it was seen. */
  summary?: string;
  /** Failure only: the CLI's error text verbatim, null when it gave none. */
  error?: string | null;
}

export interface TagRule {
  id: number;
  tag_id: number;
  position: number;
  enabled: 0 | 1;
  condition: 'path_matches' | 'title_contains' | 'permission_is';
  pattern: string;
}

/**
 * Where an error was caught. `web` rows arrive through `POST /api/errors` —
 * the browser's own failures are recorded in the same table as the server's,
 * so there is one list to read rather than two.
 *
 * Mirrored in `web/src/lib/types.ts`; this repo has no shared types package,
 * so the two must move together. See
 * `docs/superpowers/specs/2026-09-17-error-surface-design.md`.
 */
export type ErrorSource = 'server' | 'web';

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
 *
 * `compaction_failed` is a context compaction the CLI reported as failed, so
 * it can be read even when the session is not open (spec
 * 2026-09-28-context-compaction-design § Failure).
 *
 * `rewind_refused` is the CLI refusing a truncating resume: the rewind was
 * undone and the hidden messages restored. `rewind_failed` is a rewind that
 * could not stop the session it was taking back (spec
 * 2026-09-29-rewind-design § Runner).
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
  /** A transcript whose session id another Claude directory already owns. */
  | 'session_id_collision'
  /** A phone thumbnail `sharp` could not load for, encode or write; the image went whole. */
  | 'thumbnail_failed'
  /** `git ls-files` failed or timed out for a file name lookup (the walk stood in), or a listing failed outright. */
  | 'file_listing_failed'
  /** Git refused to remove a session's worktree, or a failed worktree launch could not be fully undone. */
  | 'worktree_failed'
  /** The call naming a worktree's branch failed, timed out or answered nothing usable; the temporary name stood in. */
  | 'branch_naming_failed'
  /** A live session refused the context report request from the read-out, or answered it with nothing readable. */
  | 'context_report_failed'
  /** The retention sweep could not remove a swept session's generated-view files; they were left. */
  | 'view_files_failed'
  /** A handoff started its new session but could not end the original (spec 2026-11-29-fork-and-handoff-design). */
  | 'handoff_failed'
  /** A session could not be moved to another folder: its process would not stop (spec 2026-12-08-move-a-session-to-another-folder-design). */
  | 'move_failed'
  /** A note was written but publishing the change to the clients threw; the write stands (spec 2026-12-12-session-notes-design). */
  | 'notes_publish_failed'
  /** A dictation the transcriber could not turn into text (spec 2026-12-29-voice-dictation-design). */
  | 'dictation_failed'
  /** Dictation's model, speech detection or transcriber could not be downloaded. */
  | 'dictation_download_failed';

export interface ErrorRecord {
  id: number;
  /** Epoch ms. */
  at: number;
  source: ErrorSource;
  kind: ErrorKind;
  /** Set when the error belongs to one session, null otherwise. */
  sessionId: string | null;
  /** The one line a toast can show. */
  message: string;
  /** The long form — a stack, a `componentStack`, a response body. */
  detail: string | null;
  /** Anything else worth keeping: `cwd`, `permissionMode`, `model`, request URL, HTTP status. */
  context: Record<string, unknown> | null;
  /** When the error list showed this row. Null until then. */
  seenAt: number | null;
  /** The issue this error was reported as on Orbital's GitHub; null until it is. */
  issueUrl: string | null;
}

/**
 * One MCP server of a running Orbital session, as the `/mcp` dialog lists it
 * (spec 2026-10-01-mcp-servers-in-the-session-design § Runner). Built from
 * the SDK's `McpServerStatus`, never the raw object: the config and the tool
 * list it carries stay on the server.
 *
 * Mirrored in `web/src/lib/types.ts`; this repo has no shared types package,
 * so the two must move together.
 */
export interface McpServerRow {
  /** The SDK's name, the key every action uses — a plugin's server keeps its `plugin:<plugin>:<server>` form here. */
  name: string;
  /** The SDK's status (`connected | failed | needs-auth | pending | disabled`), passed through; a newer CLI may say something else. */
  status: string;
  error?: string;
  /** The SDK's `source`, else its `scope`; `built-in` for Orbital's own server, and the config scope for a server the reader found in `user` or `local`. */
  origin?: string;
  /** The plugin named by a `plugin:<plugin>:<server>` name. */
  plugin?: string;
  /** How many tools the server offers; only when connected. */
  toolCount?: number;
  /** False for Orbital's own server, which nothing may switch off. */
  toggleable: boolean;
  /** Found in the `user` or `local` config, so Edit and Remove apply. */
  editable: boolean;
}

/** The two config scopes Orbital writes (adr mcp-config-is-written-by-the-cli-in-private-scopes). */
export type McpScope = 'local' | 'user';

/**
 * One MCP server's definition as the add/edit form sends it and the config
 * route answers it. Mirrored in `web/src/lib/types.ts`.
 */
export type McpServerDefinition =
  | {
      name: string;
      scope: McpScope;
      transport: 'stdio';
      command: string;
      args: string[];
      env: Record<string, string>;
    }
  | {
      name: string;
      scope: McpScope;
      transport: 'http' | 'sse';
      url: string;
      headers: Record<string, string>;
    };
