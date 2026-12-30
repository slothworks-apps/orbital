/**
 * What a tool call does, in Orbital's words rather than its agent's (spec
 * 2026-12-29-more-than-one-ai-provider-design § 2b). The server puts an
 * action on every tool call it reports, beside the raw name and input, and
 * whatever has to know what a call does reads the action.
 *
 * An action is short: it names the kind and what identifies the call, and
 * leaves the texts that can be long, a command and what an edit writes, in the
 * raw input that travels beside it. `shellCommandOf` and `fileEditOf` read
 * them from there (adr a-tool-call-carries-a-short-action).
 */
export type ToolAction =
  /** The command is in the input: `shellCommandOf`. */
  | { kind: 'shell' }
  /** What it writes is in the input: `fileEditOf`. */
  | { kind: 'edit'; change: EditChange; path?: string }
  | { kind: 'read'; path?: string }
  /** A look through the session's files. A web search is `web`. */
  | { kind: 'search'; pattern?: string }
  /** `target` is the query or the URL. */
  | { kind: 'web'; does: 'search' | 'fetch'; target?: string }
  /** `agentId` is the provider's name for the one it started, where it says. */
  | { kind: 'subagent'; description?: string; agentType?: string; agentId?: string }
  | { kind: 'question' }
  | { kind: 'plan' }
  /** The agent makes an image itself, at `path` when it says where. No tool of Claude's does. */
  | { kind: 'image'; path?: string }
  | { kind: 'mcp'; server: string; tool: string; screenshot?: true }
  /**
   * A message this session sends to another one (`send`), or a session it
   * starts with a first message (`start`). `target` is the other session's
   * id: a started one has none before the call is answered, and is then in
   * the result (`startedSessionOf`). `title` is what the server that reported
   * the call knows the target as. The message is in the input:
   * `sentMessageOf`.
   */
  | { kind: 'sessionMessage'; does: 'send' | 'start'; target?: string; title?: string }
  /**
   * Anything else, a tool this build has never heard of included. `label` is what names the call, when that is known.
   * `waitsFor`: the call does nothing but wait for one, so its time is the subagent's.
   */
  | { kind: 'other'; label?: string; waitsFor?: 'subagent' };

export type ToolActionKind = ToolAction['kind'];

/**
 * `multi` is several replacements in one call. The last four are of an agent
 * that reports a change as a ready diff: of a file that stays, one it makes,
 * one it deletes, and one it moves, changed on the way or not.
 */
export type EditChange = 'replace' | 'multi' | 'write' | 'notebook' | DiffChange;

export type DiffChange = 'patch' | 'create' | 'delete' | 'move';

export type EditAction = Extract<ToolAction, { kind: 'edit' }>;

/** An MCP tool that takes screenshots, by its name on its server. */
const SCREENSHOT = /screenshot/i;

/** The prefix the CLI gives every MCP tool: `mcp__<server>__<tool>`. */
const MCP_PREFIX = 'mcp__';

function field(input: unknown, key: string): string | undefined {
  if (typeof input !== 'object' || input === null) return undefined;
  const value = (input as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : undefined;
}

/** `{ [key]: value }`, or nothing without a value: an absent field, not an undefined one, so live and reloaded rows compare equal. */
function given<K extends string>(key: K, value: string | undefined): { [P in K]?: string } {
  return value === undefined ? {} : ({ [key]: value } as { [P in K]?: string });
}

/**
 * Claude's tool names and inputs as actions, the only place that maps them.
 * `name` and `input` are whatever the CLI or the model wrote, so nothing is
 * assumed of either. `Task` is what older versions of the CLI called `Agent`,
 * and their transcripts are still on disk.
 */
export function toolActionOf(name: unknown, input?: unknown): ToolAction {
  switch (name) {
    case 'Bash':
      return { kind: 'shell' };
    case 'Edit':
      return { kind: 'edit', change: 'replace', ...given('path', field(input, 'file_path')) };
    case 'MultiEdit':
      return { kind: 'edit', change: 'multi', ...given('path', field(input, 'file_path')) };
    case 'Write':
      return { kind: 'edit', change: 'write', ...given('path', field(input, 'file_path')) };
    case 'NotebookEdit':
      return { kind: 'edit', change: 'notebook', ...given('path', field(input, 'notebook_path')) };
    case 'Read':
      return { kind: 'read', ...given('path', field(input, 'file_path')) };
    case 'Grep':
    case 'Glob':
      return { kind: 'search', ...given('pattern', field(input, 'pattern')) };
    case 'WebSearch':
      return { kind: 'web', does: 'search', ...given('target', field(input, 'query')) };
    case 'WebFetch':
      return { kind: 'web', does: 'fetch', ...given('target', field(input, 'url')) };
    case 'Agent':
    case 'Task':
      return {
        kind: 'subagent',
        ...given('description', field(input, 'description')),
        ...given('agentType', field(input, 'subagent_type')),
      };
    case 'AskUserQuestion':
      return { kind: 'question' };
    case 'ExitPlanMode':
      return { kind: 'plan' };
    case 'Skill':
      return { kind: 'other', ...given('label', field(input, 'skill')) };
    default:
      return typeof name === 'string' && name.startsWith(MCP_PREFIX) ? mcpAction(name, input) : { kind: 'other' };
  }
}

/** Split at the first separator: a server's or a tool's own name may hold single underscores. */
function mcpAction(name: string, input: unknown): ToolAction {
  const rest = name.slice(MCP_PREFIX.length);
  const at = rest.indexOf('__');
  const server = at < 0 ? rest : rest.slice(0, at);
  return mcpToolAction(server, at < 0 ? '' : rest.slice(at + 2), input);
}

/** Orbital's own server, which every session it runs has. */
const ORBITAL_SERVER = 'orbital';

/** A call of an MCP tool, for an agent that names the server and the tool apart. */
export function mcpToolAction(server: string, tool: string, input: unknown): ToolAction {
  const message = server === ORBITAL_SERVER ? sessionMessageOf(tool, input) : null;
  if (message) return { kind: 'sessionMessage', does: message.does, ...given('target', message.target) };
  return { kind: 'mcp', server, tool, ...(SCREENSHOT.test(tool) ? { screenshot: true } : {}) };
}

/**
 * What a call of Orbital's own tools says to another session. Only a call
 * that has its input: the name alone does not tell what `orbital_act` does.
 */
function sessionMessageOf(tool: string, input: unknown): { does: 'send' | 'start'; target?: string; text: string } | null {
  if (tool === 'spawn_session') {
    const text = field(input, 'prompt');
    return text === undefined ? null : { does: 'start', text };
  }
  if (tool !== 'orbital_act') return null;
  const params = (input as { params?: unknown } | null | undefined)?.params;
  switch (field(input, 'operation')) {
    case 'send_message': {
      const target = field(params, 'id');
      const text = field(params, 'text');
      return target === undefined || text === undefined ? null : { does: 'send', target, text };
    }
    case 'start_session': {
      const text = field(params, 'prompt');
      return text === undefined ? null : { does: 'start', text };
    }
    default:
      return null;
  }
}

/** The message a `sessionMessage` call sends, whole, read from the call's own input. */
export function sentMessageOf(action: ToolAction, input: unknown): string | undefined {
  if (action.kind !== 'sessionMessage') return undefined;
  return (sessionMessageOf('spawn_session', input) ?? sessionMessageOf('orbital_act', input))?.text;
}

/** What `spawn_session` answers once the session runs. `startedSessionOf` reads it. */
export function startedSessionText(sessionId: string, cwd: string): string {
  return `Started session ${sessionId} in ${cwd}.`;
}

const STARTED = /^Started session ([\w-]+) in /;

/** The session a `start` call started, from the text of its result. Undefined for a call that failed. */
export function startedSessionOf(action: ToolAction, result: string | undefined): string | undefined {
  if (action.kind !== 'sessionMessage' || action.does !== 'start' || result === undefined) return undefined;
  const said = STARTED.exec(result)?.[1];
  if (said !== undefined) return said;
  try {
    // What the route behind `start_session` answers.
    return field(JSON.parse(result), 'sessionId');
  } catch {
    return undefined;
  }
}

/** A tool call as a server reports it. */
export interface ReportedCall {
  action?: ToolAction;
  toolName?: string;
  toolInput?: unknown;
}

/**
 * The action of a reported call. A server from before actions, an older Mac or
 * a member of the group, sends none, and it is derived from the raw name here
 * and nowhere else.
 */
export function actionOf(call: ReportedCall): ToolAction {
  return call.action ?? toolActionOf(call.toolName, call.toolInput);
}

/**
 * The tools that can start a background task, by the names their agents have
 * for them: Claude's two, and Codex's command, which becomes a task when it
 * outlives its turn.
 */
export const TASK_LAUNCHING_TOOLS: ReadonlySet<string> = new Set(['Bash', 'Monitor', 'exec_command']);

/** Whether the call takes a screenshot, whose image is in its result. */
export function takesScreenshot(action: ToolAction): boolean {
  return action.kind === 'mcp' && action.screenshot === true;
}

/** The command a `shell` call runs, or undefined when its input names none. */
export function shellCommandOf(input: unknown): string | undefined {
  return field(input, 'command');
}

/**
 * Whether Orbital shows the call as a change to its file. Not `multi`: the CLI
 * no longer has that tool, and the calls in old transcripts are plain rows.
 */
export function isShownEdit(action: ToolAction): action is EditAction {
  return action.kind === 'edit' && action.change !== 'multi';
}

/** The file a call shown as an edit changes, or null for any other call and for one that names none. */
export function editedPathOf(call: ReportedCall): string | null {
  const action = actionOf(call);
  return isShownEdit(action) ? action.path ?? null : null;
}

/**
 * The file that stands for the call in one line. A notebook's line is not its
 * path but whatever its input opens with, so it has none here.
 */
export function linePathOf(action: ToolAction): string | undefined {
  if (action.kind === 'read') return action.path;
  return isShownEdit(action) && action.change !== 'notebook' ? action.path : undefined;
}

export interface Replacement {
  before: string;
  after: string;
  /** Every occurrence, not the only one. */
  replaceAll: boolean;
}

/** What an edit does to its file, whole. */
export type FileEdit =
  | ({ change: 'replace'; path: string } & Replacement)
  | { change: 'multi'; path: string; edits: Replacement[] }
  | { change: 'write'; path: string; content: string }
  | { change: 'notebook'; path: string; source: string; mode: 'replace' | 'insert' | 'delete'; cellId: string | null }
  | DiffEdit;

/**
 * A change that came as a diff. `diff` is the hunks of a unified one without
 * file headers, empty when no line changed; `from` is where a moved file was,
 * and `path` where it is now.
 */
export interface DiffEdit {
  change: DiffChange;
  path: string;
  diff: string;
  from: string | null;
}

function replacementOf(input: unknown): Replacement | null {
  const before = field(input, 'old_string');
  const after = field(input, 'new_string');
  if (before === undefined || after === undefined) return null;
  return { before, after, replaceAll: (input as Record<string, unknown>).replace_all === true };
}

/**
 * The change an edit makes, read from the call's own input. Null for a call
 * that is no edit, and for one whose input is not what the tool declares.
 */
export function fileEditOf(action: ToolAction, input: unknown): FileEdit | null {
  if (action.kind !== 'edit' || action.path === undefined || typeof input !== 'object' || input === null) return null;
  const { path } = action;
  const args = input as Record<string, unknown>;
  switch (action.change) {
    case 'replace': {
      const replacement = replacementOf(args);
      return replacement && { change: 'replace', path, ...replacement };
    }
    case 'multi': {
      if (!Array.isArray(args.edits) || args.edits.length === 0) return null;
      const edits: Replacement[] = [];
      for (const entry of args.edits) {
        const replacement = replacementOf(entry);
        if (!replacement) return null;
        edits.push(replacement);
      }
      return { change: 'multi', path, edits };
    }
    case 'write': {
      const content = field(args, 'content');
      return content === undefined ? null : { change: 'write', path, content };
    }
    case 'notebook': {
      const mode = args.edit_mode;
      return {
        change: 'notebook',
        path,
        // The tool's schema requires `new_source`, but a delete has nothing to show.
        source: field(args, 'new_source') ?? '',
        mode: mode === 'insert' || mode === 'delete' ? mode : 'replace',
        cellId: field(args, 'cell_id') ?? null,
      };
    }
    case 'patch':
    case 'create':
    case 'delete':
    case 'move': {
      const diff = field(args, 'diff');
      return diff === undefined ? null : { change: action.change, path, diff, from: field(args, 'from') ?? null };
    }
    default:
      // A change a newer Mac names and this phone does not know.
      return null;
  }
}

/** What the server writes as the result of a call the user denied, where the agent has no words of its own for it. */
export const DECLINED = 'Declined.';
