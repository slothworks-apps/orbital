/**
 * Everything a session may do to Orbital through `orbital_read` and
 * `orbital_act` (spec 2026-10-13-orbital-controls-itself-design): each entry
 * is one of Orbital's own routes, named and described for the model. A route
 * that is not here does not exist for a session — the same rule the phone's
 * allowlist keeps.
 *
 * Left out on purpose: bytes (images, uploads), the phone's pairing and
 * devices, the browser's error reports, the terminals' shells, and the
 * dev-only routes. Which features have no route at all is in the domain
 * document orbital-features.
 */

import { CREW_ENABLED_KEY } from '@orbital/shared/crew';
import { STANDING_ENABLED_KEY } from '@orbital/shared/standing';
import { FORK_ENABLED_KEY } from '@orbital/shared/fork';
import { CODEX_PATH_KEY, DEFAULT_PROVIDER } from '@orbital/shared/providers';
import { providerOfDefaultKey } from '../claudeDirs/keys.js';
import { BROWSER_BRIDGE_SETTING } from '../browser/protocol.js';
import { ARMED_ALERTS_ENABLED_KEY, ARMED_ALERT_SOUND_KEY } from '@orbital/shared/alerts';

export type ControlArea =
  | 'sessions' | 'conversation' | 'decisions' | 'harness' | 'tags' | 'tag_rules' | 'settings'
  | 'mcp' | 'claude_dirs' | 'models' | 'commands' | 'files' | 'ide' | 'stats' | 'limits'
  | 'errors' | 'walkthrough' | 'system' | 'devices' | 'standing';

export interface ControlOperation {
  name: string;
  area: ControlArea;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** A route template; `:name` segments are filled from the params of the same name. */
  path: string;
  does: string;
  /** Params by name: `name: type — meaning`, `?` for optional. */
  params?: string[];
  /** Stops or resets the session it names, so never the calling session: its turn waits on the call. */
  notOnCaller?: boolean;
  /** Body keys the operation always sends, whatever the params say: one route, several operations. */
  fixed?: Record<string, unknown>;
  /** On the calling session the body says so (`caller: true`): a self-handoff brings its own summary and is not ended. */
  marksCaller?: boolean;
  /** The Labs switch the operation belongs to: listed and callable only while it is `true`. */
  labs?: string;
  /** Body keys an act may not carry: the phone's relay and its secret, the CLI path and the browser bridge switch are the user's alone. */
  deniedKeys?: (key: string) => boolean;
}

const PERMISSION_MODES = 'plan | acceptEdits | auto | bypassPermissions';
const ID = 'id: string — the session id, from list_sessions';

export const CONTROL_OPERATIONS: readonly ControlOperation[] = [
  // devices (spec 2026-10-19-member-grants-design § 3)
  { name: 'list_devices', area: 'devices', method: 'GET', path: '/api/remote/devices',
    does: 'The other group members, their kind and whether each is online. Pass one\'s id as `machine` to orbital_read, orbital_act or spawn_session to run there.' },
  // sessions
  { name: 'list_sessions', area: 'sessions', method: 'GET', path: '/api/sessions',
    does: 'Sessions on the map, pinned first, then by last activity.',
    params: ['limit?: number — default 50, max 200', 'offset?: number', 'source?: terminal | web', 'q?: string — title contains', 'tag?: number — tag id', 'ended?: only | exclude'] },
  { name: 'count_sessions', area: 'sessions', method: 'GET', path: '/api/sessions/count', does: 'How many sessions there are.' },
  { name: 'session_defaults', area: 'sessions', method: 'GET', path: '/api/sessions/defaults',
    does: 'What New Session pre-fills: permission mode, model, Claude directories.' },
  { name: 'get_session', area: 'sessions', method: 'GET', path: '/api/sessions/:id', does: 'One session with its history.', params: [ID] },
  { name: 'list_projects', area: 'sessions', method: 'GET', path: '/api/projects', does: 'Project directories sessions ran in, newest first.' },
  { name: 'check_directory', area: 'sessions', method: 'GET', path: '/api/directory',
    does: 'Whether a path is an existing directory, missing, not a directory or not absolute.', params: ['path: string'] },
  { name: 'retention_preview', area: 'sessions', method: 'GET', path: '/api/sessions/retention-preview',
    does: 'How many sessions a retention of this many days would delete. Deletes nothing.', params: ['days: string — a positive integer or never'] },
  { name: 'start_session', area: 'sessions', method: 'POST', path: '/api/sessions',
    does: 'Starts a new session (a new planet) with its first message, or resumes one by id.',
    params: ['cwd: string — absolute or ~', 'prompt: string — the first message', `permissionMode: ${PERMISSION_MODES}`, 'model?: string', 'provider?: string — the agent to run it on, one of list_providers; absent, Claude', 'effort?: string — one of the model\'s efforts in list_providers', 'tagId?: number', 'resume?: string — a session id to resume', 'claudeDirId?: number', 'requireDirectory?: boolean — fail instead of creating a missing cwd', 'harness?: {templateId: number, inputs: object, lucky?: boolean — the template\'s default when absent} — start on that harness; its kickoff is the first message and prompt a note after it'],
    // The steps a launch arms to ring are the user's to pick (ADR
    // an-armed-alert-may-be-loud): refused here, because an older device of
    // the group does not know that a launch came from a session.
    deniedKeys: (key) => key === 'ringSteps' },
  { name: 'create_directory', area: 'sessions', method: 'POST', path: '/api/directory',
    does: 'Creates a project directory and its parents.', params: ['path: string — absolute'] },
  { name: 'rename_session', area: 'sessions', method: 'PATCH', path: '/api/sessions/:id',
    does: 'Renames a session; the automatic titler leaves it alone afterwards.', params: [ID, 'title: string'] },
  { name: 'retitle_session', area: 'sessions', method: 'POST', path: '/api/sessions/:id/retitle',
    does: 'Asks the titler for a new title now.', params: [ID] },
  { name: 'pin_session', area: 'sessions', method: 'PUT', path: '/api/sessions/:id/pinned', does: 'Pins or unpins a session.', params: [ID, 'pinned: boolean'] },
  { name: 'end_session', area: 'sessions', method: 'POST', path: '/api/sessions/:id/end', notOnCaller: true,
    does: 'Ends (archives) a session: its process stops and it leaves the map. reopen_session undoes it.', params: [ID, 'unpin?: boolean'] },
  { name: 'reopen_session', area: 'sessions', method: 'POST', path: '/api/sessions/:id/reopen',
    does: 'Undoes End: the session is back on the map, without a process until the next message.', params: [ID] },
  { name: 'clear_session', area: 'sessions', method: 'POST', path: '/api/sessions/:id/clear', notOnCaller: true,
    does: 'Ends a session and, with startNew, starts an empty one in its place with the same directory, model, mode and tags.',
    params: [ID, 'startNew?: boolean', 'carryHarness?: boolean — move its harness to the new session'] },
  { name: 'set_model', area: 'sessions', method: 'POST', path: '/api/sessions/:id/model', does: 'Switches a session\'s model.', params: [ID, 'model: string', 'effort?: string — one of the model\'s efforts in list_providers'] },
  { name: 'set_permission_mode', area: 'sessions', method: 'POST', path: '/api/sessions/:id/permission-mode',
    does: 'Switches a session\'s permission mode at once.', params: [ID, `mode: ${PERMISSION_MODES}`] },
  // Fork and handoff (spec 2026-11-29-fork-and-handoff-design), while Labs → Fork and handoff is on.
  { name: 'fork_session', area: 'sessions', method: 'POST', path: '/api/sessions/:id/fork', fixed: { mode: 'fork' }, labs: FORK_ENABLED_KEY,
    does: 'Forks a session: a new session with a copy of its whole conversation, in the same folder, model, mode and tags; the original keeps running. Its first message is the fork instructions and the note. Works on the calling session too.',
    params: [ID, 'note?: string — what the fork should do next or differently', 'before?: string — the uuid of one of the user\'s messages (list_messages, marked rewindable): the copy ends just before it; only on this device', 'to?: string — a device id from list_devices to start the fork on; absent, this device', 'cwd?: string — the folder on that device; absent, the same path'] },
  { name: 'handoff_session', area: 'sessions', method: 'POST', path: '/api/sessions/:id/fork', fixed: { mode: 'handoff' }, marksCaller: true, labs: FORK_ENABLED_KEY,
    does: 'Hands a session off: a handoff (goal, state, what is done and left, key files) is written from its conversation, a new session starts with it and a clean context, and the original ends. Only when the user asked for it. On the calling session pass summary — your own handoff; this session is not ended (only the user ends a session), so stop working after the call and tell the user the new session took over. Not for a terminal session.',
    params: [ID, 'note?: string — what the new session should do next or differently', 'summary?: string — the handoff itself; required on the calling session', 'to?: string — a device id from list_devices to start it on; absent, this device', 'cwd?: string — the folder on that device; absent, the same path'] },
  // Move a session to another folder (spec 2026-12-08-move-a-session-to-another-folder-design).
  { name: 'move_session', area: 'sessions', method: 'POST', path: '/api/sessions/:id/move', marksCaller: true,
    does: 'Moves a session to another folder: its process stops and the next message resumes the same conversation there. Only when the user asked for it — to switch a session to the main checkout or another folder; a cd cannot leave the folder the session was started in. On the calling session the move happens when this turn ends; from the next message on it works in the new folder, so say so instead of cd-ing. Not for a terminal session.',
    params: [ID, 'to: string — repo (the main checkout of the worktree the session works in) or an existing absolute directory'] },
  { name: 'interrupt_session', area: 'sessions', method: 'POST', path: '/api/sessions/:id/interrupt', notOnCaller: true,
    does: 'Stops the turn a session is running.', params: [ID] },

  // conversation
  { name: 'list_messages', area: 'conversation', method: 'GET', path: '/api/sessions/:id/messages',
    does: 'A session\'s conversation, newest page first.', params: [ID, 'limit?: number — default 100, max 500', 'before?: string — a message id to page from'] },
  { name: 'send_message', area: 'conversation', method: 'POST', path: '/api/sessions/:id/messages', notOnCaller: true,
    does: 'Sends a message to a session as the user would; wakes an asleep or ended one. Queued while a usage limit waits.',
    params: [ID, 'text: string'] },
  { name: 'rewind_session', area: 'conversation', method: 'POST', path: '/api/sessions/:id/rewind', notOnCaller: true,
    does: 'Rewinds a session to before one of the user\'s messages; applied with the next message.',
    params: [ID, 'uuid: string — the user message to rewind to', 'hiddenCount: number — messages hidden by it', 'draft?: string'] },
  { name: 'cancel_rewind', area: 'conversation', method: 'DELETE', path: '/api/sessions/:id/rewind', does: 'Cancels a pending rewind.', params: [ID] },
  { name: 'list_media', area: 'conversation', method: 'GET', path: '/api/sessions/:id/media', does: 'Every image and PDF of a session.', params: [ID] },
  { name: 'subagent_messages', area: 'conversation', method: 'GET', path: '/api/sessions/:id/subagents/:toolUseId/messages',
    does: 'One subagent\'s conversation.', params: [ID, 'toolUseId: string — the Agent tool call that started it', 'limit?: number'] },
  { name: 'task_output', area: 'conversation', method: 'GET', path: '/api/sessions/:id/tasks/:taskId/output',
    does: 'The tail of a background task\'s output.', params: [ID, 'taskId: string', 'maxBytes?: number'] },
  { name: 'stop_task', area: 'conversation', method: 'POST', path: '/api/sessions/:id/tasks/:taskId/stop',
    does: 'Stops a background task or subagent of a session.', params: [ID, 'taskId: string'] },

  // decisions
  { name: 'answer_decision', area: 'decisions', method: 'POST', path: '/api/sessions/:id/decision/:decisionId',
    does: 'Answers what a session waits on: a permission or plan card (approved), or its questions (answers). The decision id is on get_session.',
    params: [ID, 'decisionId: string', 'approved?: boolean — a permission or plan', 'message?: string — read by the model on a refusal', 'answers?: object — question text to answer, for questions'] },

  // harness
  { name: 'list_harness_templates', area: 'harness', method: 'GET', path: '/api/harness/templates',
    does: 'Harness templates: a session\'s project ones and the global ones.', params: ['sessionId?: string', 'scope?: global', 'project?: string — a project root'] },
  { name: 'list_harness_projects', area: 'harness', method: 'GET', path: '/api/harness/projects', does: 'Projects with sessions or templates.' },
  { name: 'create_harness_template', area: 'harness', method: 'POST', path: '/api/harness/templates',
    does: 'Saves a harness template.',
    params: ['name: string', 'description: string', 'tags: string[]', 'inputs: {key, label, hint?}[]', 'steps: {id, title, instructions, mode: auto | gate, doneWhen, verify?}[]', 'options?: {commitPerStep, maxAutoRounds, maxIdleNudges, maxReviewerReopens, lucky, reviewerModel}', 'scope?: {kind: global} | {kind: project, root}', 'draft?: boolean'] },
  { name: 'update_harness_template', area: 'harness', method: 'PUT', path: '/api/harness/templates/:id',
    does: 'Replaces a harness template; the same body as create_harness_template.', params: ['id: number — the template id', '…the template'] },
  { name: 'delete_harness_template', area: 'harness', method: 'DELETE', path: '/api/harness/templates/:id', does: 'Deletes a harness template.', params: ['id: number'] },
  { name: 'duplicate_harness_template', area: 'harness', method: 'POST', path: '/api/harness/templates/:id/duplicate',
    does: 'Copies a harness template, optionally into another scope.', params: ['id: number', 'scope?: {kind: global} | {kind: project, root}'] },
  { name: 'draft_harness_template', area: 'harness', method: 'POST', path: '/api/harness/templates/draft',
    does: 'Has a model draft a template (not saved) from a description and/or a session\'s conversation.',
    params: ['description?: string', 'sessionId?: string', 'model?: opus | sonnet'] },
  { name: 'start_harness_interview', area: 'harness', method: 'POST', path: '/api/harness/interview',
    does: 'Starts a session that drafts a harness template by talking with the user.',
    params: ['cwd?: string', `permissionMode?: ${PERMISSION_MODES}`, 'model?: opus | sonnet', 'scope?: {kind: global} | {kind: project, root}', 'description?: string'] },
  { name: 'launch_harness_templates', area: 'harness', method: 'GET', path: '/api/sessions/harness-templates',
    does: 'The harness templates a new session in a directory can start on: its project\'s first, then global ones, and the one last used there.',
    params: ['cwd: string — the directory the session would start in', 'machine?: string — another group member\'s id, passed as orbital_read\'s own machine argument: the templates are that member\'s, as start_session there validates them'] },
  { name: 'get_harness', area: 'harness', method: 'GET', path: '/api/sessions/:id/harness',
    does: 'A session\'s harness checklist and its event log.', params: [ID, 'limit?: number', 'before?: number'] },
  { name: 'attach_harness', area: 'harness', method: 'POST', path: '/api/sessions/:id/harness',
    does: 'Attaches a template to a session as its harness and starts the first step. Not on the calling session: that is its own harness_start tool, which asks the user.', params: [ID, 'templateId: number', 'inputs?: object — input key to value'] },
  { name: 'update_harness', area: 'harness', method: 'PATCH', path: '/api/sessions/:id/harness',
    does: 'Pauses or resumes a session\'s harness, or changes its options.', params: [ID, 'paused?: boolean', 'options?: object'] },
  { name: 'remove_harness', area: 'harness', method: 'DELETE', path: '/api/sessions/:id/harness', does: 'Removes a session\'s harness.', params: [ID] },
  { name: 'approve_harness_step', area: 'harness', method: 'POST', path: '/api/sessions/:id/harness/steps/:index/approve',
    does: 'Approves a waiting gate step; the next step starts. Only when the user said so, and never on the calling session.', params: [ID, 'index: number — the step'] },
  { name: 'harness_step_diff', area: 'harness', method: 'GET', path: '/api/sessions/:id/harness/steps/:index/diff', does: 'The git diff of one step.', params: [ID, 'index: number'] },
  { name: 'reopen_harness_step', area: 'harness', method: 'POST', path: '/api/sessions/:id/harness/steps/:index/reopen',
    does: 'Reopens a gate step for more work.', params: [ID, 'index: number'] },
  { name: 'harness_go_back', area: 'harness', method: 'POST', path: '/api/sessions/:id/harness/steps/:index/go-back',
    does: 'Moves the checklist back to a step (the conversation is not rewound).', params: [ID, 'index: number'] },
  { name: 'harness_decide_myself', area: 'harness', method: 'POST', path: '/api/sessions/:id/harness/steps/:index/decide-myself',
    does: 'Stops the reviewer of a gate; the gate waits for the user.', params: [ID, 'index: number'] },
  { name: 'carry_harness', area: 'harness', method: 'POST', path: '/api/sessions/:id/harness/carry',
    does: 'Moves another session\'s harness into this session.', params: [ID, 'fromSessionId: string'] },

  // standing agents: making and changing one goes through `standing_propose`, which the user answers
  { name: 'list_standing_agents', area: 'standing', method: 'GET', path: '/api/standing', labs: STANDING_ENABLED_KEY,
    does: 'The standing agents of this device: what each is for, when it works next and how much waits for the user.' },
  { name: 'get_standing_agent', area: 'standing', method: 'GET', path: '/api/standing/:id', labs: STANDING_ENABLED_KEY,
    does: 'One standing agent with the results that wait for the user and its record, newest first.',
    params: ['id: string — from list_standing_agents', 'before?: number — the start of the last round read, for older ones'] },

  // tags
  { name: 'list_tags', area: 'tags', method: 'GET', path: '/api/tags', does: 'All tags.' },
  { name: 'create_tag', area: 'tags', method: 'POST', path: '/api/tags', does: 'Creates a tag.', params: ['name: string', 'hue: number — 0 to 360'] },
  { name: 'update_tag', area: 'tags', method: 'PATCH', path: '/api/tags/:id',
    does: 'Renames or recolours a tag, or moves its cluster on the map (null anchors lay it out automatically).',
    params: ['id: number', 'name?: string', 'hue?: number', 'anchor_x?: number | null', 'anchor_y?: number | null'] },
  { name: 'reorder_tags', area: 'tags', method: 'PUT', path: '/api/tags/order',
    does: 'Sets the order every tag list shows; ids must name every tag exactly once.', params: ['ids: number[]'] },
  { name: 'delete_tag', area: 'tags', method: 'DELETE', path: '/api/tags/:id', does: 'Deletes a tag (not the default one).', params: ['id: number'] },
  { name: 'set_session_tags', area: 'tags', method: 'PUT', path: '/api/sessions/:id/tags',
    does: 'Replaces a session\'s tags.', params: [ID, 'tagIds: number[]'] },

  // tag rules
  { name: 'list_tag_rules', area: 'tag_rules', method: 'GET', path: '/api/tag-rules', does: 'The rules that tag sessions automatically, in order.' },
  { name: 'create_tag_rule', area: 'tag_rules', method: 'POST', path: '/api/tag-rules',
    does: 'Adds a rule at the end.', params: ['tagId: number', 'condition: path_matches | title_contains | permission_is', 'pattern: string'] },
  { name: 'update_tag_rule', area: 'tag_rules', method: 'PATCH', path: '/api/tag-rules/:id',
    does: 'Changes, reorders, enables or disables a rule.',
    params: ['id: number', 'position?: number', 'enabled?: 0 | 1', 'condition?: path_matches | title_contains | permission_is', 'pattern?: string', 'tag_id?: number'] },
  { name: 'delete_tag_rule', area: 'tag_rules', method: 'DELETE', path: '/api/tag-rules/:id', does: 'Deletes a rule.', params: ['id: number'] },
  { name: 'preview_tag_rules', area: 'tag_rules', method: 'POST', path: '/api/tag-rules/preview',
    does: 'Which rule and tag a session with these facts would get. Writes nothing.', params: ['cwd: string', 'title: string', 'permissionMode: string | null'] },

  // settings
  { name: 'get_settings', area: 'settings', method: 'GET', path: '/api/settings', does: 'Every setting, as strings.' },
  { name: 'update_settings', area: 'settings', method: 'PATCH', path: '/api/settings',
    does: 'Writes settings, values as strings. Known keys: default_permission_mode, default_model, remember_model_per_project, default_project_dir, confirm_before_clear, name_sessions_automatically, session_name_rules (your own rules for the names Orbital writes), end_closes_panel, questions_review_before_send, map_theme (planets | archipelago | desk), map_show_model, map_show_trash, map_show_context, map_show_compact_badge, map_scale_labels, map_state_pills (dot | label), planet_scale (0.7–1.6), context_threshold_warn, context_threshold_critical, transcript_edit_diffs (collapsed | expanded), transcript_previews (how many sessions left last show their conversation at once: 0 | 5 | 10 | 20 | 50), permission_guard_gesture (hold | confirm | single), header_session_stats (bar | button), header_pull_request, header_line_changes (off | branch | split), state_pull_request (the pull request beside DONE), default_claude_dir, notify_needs_input, notify_session_ended, notify_session_failed, notify_sound, notify_only_when_background, session_instructions_tips, session_instructions_custom, session_instructions_custom_text, limits_auto_continue, limits_continue_text, auto_compact_window (full | claude | a token count from 100000; full steps aside for a window set in the settings files of Claude Code; holds from the next start of a session), update_auto_download, delete_sessions_older_than_days (a number or never — deletes old sessions at once), harness_enabled, progress_list_enabled, views_enabled, session_notes_enabled, fork_enabled, fork_instructions, handoff_instructions (empty: the built-in text), galaxies_enabled, group_spawned_sessions, walkthrough_enabled, terminal_enabled, archipelago_enabled, map_own_places (experimental: planets keep places of their own), colour_theme (deep-field | event-horizon | solar-dark | molten | velvet | arctic | ember | slate | albedo | solar-light), colour_theme_follow_system, colour_theme_light (albedo | solar-light; light mode while following the system), colour_theme_dark (one of the dark colour_theme values; dark mode while following the system), narrate_model, codex_enabled. The phone relay settings, the browser bridge switch, the armed alert switch and its sound, the crew switch, and the paths to the CLIs are not writable here. A change applies on this Mac only, never to the rest of its device group.',
    params: ['<key>: string — one per setting'],
    // The browser bridge switch is the user's too: an agent that turned it on
    // would hand itself, or a session in bypass mode, the user's browser. So
    // are the armed alert's switch and sound: a loud sound is the user's to
    // ask for (spec 2026-12-21-armed-alert-design § 7).
    deniedKeys: (key) => key.startsWith('remote_') || key === 'claude_executable_path' || key === CODEX_PATH_KEY || key === BROWSER_BRIDGE_SETTING
      || key === ARMED_ALERTS_ENABLED_KEY || key === ARMED_ALERT_SOUND_KEY
      // Off, a crew's members take messages and answers again, which is what keeps a lead from approving for the user.
      || key === CREW_ENABLED_KEY
      // Rounds run unasked: whether there are any is the user's to say.
      || key === STANDING_ENABLED_KEY
      // Whose account a provider beside Claude runs on is arranged by the user alone, as its profiles are.
      || (providerOfDefaultKey(key) ?? DEFAULT_PROVIDER) !== DEFAULT_PROVIDER },
  { name: 'session_instruction_tips', area: 'settings', method: 'GET', path: '/api/session-instructions/tips', does: 'The tips Orbital adds to every session\'s instructions.' },

  // mcp
  { name: 'list_session_mcp', area: 'mcp', method: 'GET', path: '/api/sessions/:id/mcp', does: 'The MCP servers of a running session and their status.', params: [ID] },
  { name: 'add_session_mcp', area: 'mcp', method: 'POST', path: '/api/sessions/:id/mcp',
    does: 'Adds an MCP server through `claude mcp` in the session\'s directory and connects it.',
    params: [ID, 'name: string', 'scope?: local | user', 'transport: stdio | http | sse', 'command?: string — stdio', 'args?: string[]', 'env?: object', 'url?: string — http and sse', 'headers?: object'] },
  { name: 'get_session_mcp_config', area: 'mcp', method: 'GET', path: '/api/sessions/:id/mcp/:name/config', does: 'An MCP server\'s editable definition.', params: [ID, 'name: string — the server'] },
  { name: 'edit_session_mcp', area: 'mcp', method: 'PUT', path: '/api/sessions/:id/mcp/:name',
    does: 'Replaces an MCP server\'s definition; the same body as add_session_mcp. Takes effect after restart_session_mcp.', params: [ID, 'name: string', '…the definition'] },
  { name: 'remove_session_mcp', area: 'mcp', method: 'DELETE', path: '/api/sessions/:id/mcp/:name', does: 'Removes an MCP server from its config.', params: [ID, 'name: string'] },
  { name: 'reconnect_session_mcp', area: 'mcp', method: 'POST', path: '/api/sessions/:id/mcp/:name/reconnect', does: 'Reconnects an MCP server.', params: [ID, 'name: string'] },
  { name: 'toggle_session_mcp', area: 'mcp', method: 'POST', path: '/api/sessions/:id/mcp/:name/enabled', does: 'Turns an MCP server on or off in a running session.', params: [ID, 'name: string', 'enabled: boolean'] },
  { name: 'login_session_mcp', area: 'mcp', method: 'POST', path: '/api/sessions/:id/mcp/:name/login', does: 'Starts an MCP server\'s login and answers the URL for the user to open.', params: [ID, 'name: string'] },
  { name: 'restart_session_mcp', area: 'mcp', method: 'POST', path: '/api/sessions/:id/mcp/restart', notOnCaller: true,
    does: 'Restarts a session\'s process so MCP config changes apply.', params: [ID] },
  { name: 'undecided_mcpjson', area: 'mcp', method: 'GET', path: '/api/mcpjson', does: 'A project\'s .mcp.json servers nobody has approved or denied yet.', params: ['cwd: string', 'claudeDirId?: string'] },
  { name: 'mcpjson_file', area: 'mcp', method: 'GET', path: '/api/mcpjson/file', does: 'The file a .mcp.json server runs.', params: ['cwd: string', 'server: string'] },

  // claude dirs
  { name: 'list_claude_dirs', area: 'claude_dirs', method: 'GET', path: '/api/claude-dirs', does: 'The profiles (accounts), each a directory of its provider: Claude\'s, and those of others, which only the user can change or log in.' },
  { name: 'add_claude_dir', area: 'claude_dirs', method: 'POST', path: '/api/claude-dirs', does: 'Adds a Claude directory.', params: ['name: string', 'path: string — absolute'] },
  { name: 'update_claude_dir', area: 'claude_dirs', method: 'PATCH', path: '/api/claude-dirs/:id', does: 'Renames a Claude directory or moves it.', params: ['id: number', 'name?: string', 'path?: string', 'isDefault?: true'] },
  { name: 'remove_claude_dir', area: 'claude_dirs', method: 'DELETE', path: '/api/claude-dirs/:id', does: 'Stops reading a Claude directory and hides its sessions (not the last one).', params: ['id: number'] },
  // a profile's login (spec 2026-10-21-log-in-from-orbital-design § 2)
  { name: 'get_claude_dir_login', area: 'claude_dirs', method: 'GET', path: '/api/claude-dirs/:id/login',
    does: 'A profile\'s account (logged in, e-mail, org, plan), its Claude Design sign-in and any login running for it.', params: ['id: number'] },
  { name: 'start_claude_dir_login', area: 'claude_dirs', method: 'POST', path: '/api/claude-dirs/:id/login',
    does: 'Starts logging a profile in (claude) or signing it in to Claude Design (design), or answers the login already running. No browser opens: hand the user its manualUrl (get_claude_dir_login answers it once the CLI printed it), whose page shows a code they paste back into Orbital or give you for enter_claude_dir_login_code.',
    params: ['id: number', 'kind: claude | design'] },
  { name: 'enter_claude_dir_login_code', area: 'claude_dirs', method: 'POST', path: '/api/claude-dirs/:id/login/code',
    does: 'Hands the code the sign-in page showed to the running login.', params: ['id: number', 'kind: claude | design', 'code: string'] },
  { name: 'cancel_claude_dir_login', area: 'claude_dirs', method: 'DELETE', path: '/api/claude-dirs/:id/login/:kind',
    does: 'Cancels the running login of a profile. Nothing is changed.', params: ['id: number', 'kind: claude | design'] },

  // models, commands
  { name: 'list_providers', area: 'models', method: 'GET', path: '/api/providers',
    does: 'The agents a session can run on (Claude and others), whether each is ready and why not, its permission modes, and the models and efforts of those that list them here; Claude\'s are in list_models.' },
  { name: 'list_models', area: 'models', method: 'GET', path: '/api/models', does: 'The models a Claude directory offers.', params: ['claudeDir?: string — its id'] },
  { name: 'validate_model', area: 'models', method: 'POST', path: '/api/models/validate', does: 'Checks a custom model id with a minimal turn.', params: ['model: string', 'claudeDir?: number'] },
  { name: 'list_commands', area: 'commands', method: 'GET', path: '/api/commands', does: 'Slash commands and skills of a session or a directory.', params: ['session?: string', 'cwd?: string', 'claudeDir?: string'] },
  { name: 'command_content', area: 'commands', method: 'GET', path: '/api/commands/content', does: 'The file of one command or skill.', params: ['name: string', 'session?: string', 'cwd?: string', 'claudeDir?: string'] },

  // files, ide
  { name: 'read_file', area: 'files', method: 'GET', path: '/api/files', does: 'A text file a session may show.', params: ['session: string', 'path: string', 'cwd?: string'] },
  { name: 'find_file', area: 'files', method: 'GET', path: '/api/files/find', does: 'Files called a bare name in a session\'s directory.', params: ['session: string', 'name: string', 'cwd?: string'] },
  { name: 'complete_path', area: 'files', method: 'GET', path: '/api/files/complete', does: '@-path completion in a session\'s directory.', params: ['session?: string', 'cwd?: string', 'prefix?: string'] },
  { name: 'ide_open_files', area: 'ide', method: 'GET', path: '/api/sessions/:id/ide/open-files', does: 'Editor tabs open on the session\'s working tree.', params: [ID] },
  { name: 'ide_open_file', area: 'ide', method: 'POST', path: '/api/sessions/:id/ide/open-file', does: 'Opens a file in the connected editor.', params: [ID, 'path: string', 'line?: number', 'editor?: string — an id from the session\'s ides'] },
  { name: 'ide_diagnostics', area: 'ide', method: 'GET', path: '/api/sessions/:id/ide/diagnostics', does: 'The editor\'s diagnostics.', params: [ID, 'path?: string'] },

  // stats, limits, git
  { name: 'stats_overview', area: 'stats', method: 'GET', path: '/api/stats/overview',
    does: 'Usage and cost over sessions.', params: ['window?: 24h | 7d | 30d | all', 'project?: string', 'model?: string'] },
  { name: 'session_stats', area: 'stats', method: 'GET', path: '/api/stats/sessions/:id', does: 'One session\'s usage and cost; with timeline=1 also its messages and subagent runs.', params: [ID, 'timeline?: 1 | summary'] },
  { name: 'get_limits', area: 'limits', method: 'GET', path: '/api/limits', does: 'The plan\'s usage limits per Claude directory.' },
  { name: 'refresh_limits', area: 'limits', method: 'POST', path: '/api/limits/refresh', does: 'Reads the usage limits again.' },
  { name: 'cancel_limit_wait', area: 'limits', method: 'POST', path: '/api/sessions/:id/limit-wait/cancel', does: 'Cancels a session\'s automatic continue at the limit reset.', params: [ID] },
  { name: 'undo_limit_wait_cancel', area: 'limits', method: 'POST', path: '/api/sessions/:id/limit-wait/undo', does: 'Brings the automatic continue back.', params: [ID] },
  { name: 'gh_status', area: 'system', method: 'GET', path: '/api/gh-status', does: 'Whether gh can show pull requests.' },
  { name: 'refresh_branch_status', area: 'system', method: 'POST', path: '/api/branch-status/refresh', does: 'Reads every working tree\'s pull request and line changes again.' },
  { name: 'health', area: 'system', method: 'GET', path: '/api/health', does: 'Orbital\'s version, CLI, billing and paths.' },

  // errors
  { name: 'list_errors', area: 'errors', method: 'GET', path: '/api/errors', does: 'Orbital\'s error log, newest first.', params: ['limit?: number', 'before?: number'] },
  { name: 'mark_errors_seen', area: 'errors', method: 'POST', path: '/api/errors/seen', does: 'Marks errors as seen.', params: ['all?: true', 'ids?: number[]'] },

  // walkthrough
  { name: 'get_walkthrough', area: 'walkthrough', method: 'GET', path: '/api/sessions/:id/walkthrough', does: 'A session\'s walkthrough: its steps and narration.', params: [ID] },
  { name: 'walkthrough_summary', area: 'walkthrough', method: 'GET', path: '/api/sessions/:id/walkthrough/summary', does: 'Steps, files, blind alleys and subagents of a session.', params: [ID] },
  { name: 'narrate_walkthrough', area: 'walkthrough', method: 'POST', path: '/api/sessions/:id/walkthrough/narrate', does: 'Starts narrating a session\'s walkthrough.', params: [ID] },
];
