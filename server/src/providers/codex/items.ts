import { DECLINED, mcpToolAction, type ToolAction } from '@orbital/shared/toolActions';
import type { ImageWriter } from '../../images/store.js';
import { ORBITAL_MCP_SERVER } from '../../runner/spawnTool.js';
import { loginLostNotice } from '../../transcript/notices.js';
import type { ChatMessage, CompactionMark, ImageRefEntry, NoticeLevel } from '../../types.js';
import { ASK_USER_TOOL, cardQuestions } from './questions.js';
import { record, type FileChange, type ThreadItem, type Turn } from './protocol.js';

/**
 * Codex's items as Orbital's rows. The one place that does it, for an item as
 * it happens and for the same item read from the history, so a conversation
 * looks the same before and after it is opened again. Ids come from the item,
 * which wears the same one in both.
 */

export interface ItemRows {
  /** The calls, there from the item's start. */
  calls: ChatMessage[];
  /** What the item came to, once it is over: the results of its calls, or its text. */
  outcome: ChatMessage[];
}

/** The tools by the names Codex gives them to its model. */
export const COMMAND_TOOL = 'exec_command';
export const PATCH_TOOL = 'apply_patch';
export const SPAWN_TOOL = 'spawn_agent';

/** The one row that is no tool of Codex's: its model writes a plan into its answer. */
export const PLAN_CALL = 'plan';

/**
 * Orbital's MCP server in Codex's configuration. Not `orbital`: Codex merges
 * what a thread brings into what the user has under the same name, and a
 * server of the user's called that would stop the session from starting.
 */
export const CODEX_TOOL_SERVER = 'io_slothworks_orbital';

/** A tool call an item makes, or one the user is asked about. */
export interface Call {
  id: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  action: ToolAction;
}

/** `sh -lc '…'` around the command the model wrote, as Codex runs every one. */
const SHELL_WRAPPER = /^(?:\S*\/)?(?:ba|z|da|k)?sh -l?c ([\s\S]+)$/;

/** The one word a quoted piece of a command line stands for, or null when it is more than one or not plain. */
function unquoted(word: string): string | null {
  let out = '';
  let quote: string | null = null;
  for (let i = 0; i < word.length; i += 1) {
    const c = word[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      else out += c;
    } else if (c === '\\') {
      i += 1;
      if (i >= word.length) return null;
      // Between double quotes the backslash is only special before these.
      out += quote === '"' && !'"\\$`'.includes(word[i]) ? `\\${word[i]}` : word[i];
    } else if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === '$' || c === '`') return null;
      else out += c;
    } else if (c === "'" || c === '"') {
      quote = c;
    } else if (/[\s$`;&|<>()]/.test(c)) {
      return null;
    } else {
      out += c;
    }
  }
  return quote === null ? out : null;
}

/** The command as the model wrote it. One that cannot be unwrapped for certain stays as Codex ran it. */
export function commandAsWritten(command: string): string {
  const wrapped = SHELL_WRAPPER.exec(command)?.[1];
  return (wrapped !== undefined ? unquoted(wrapped) : null) ?? command;
}

export function commandCall(id: string, command: string, cwd: string | null): Call {
  return {
    id, toolName: COMMAND_TOOL, action: { kind: 'shell' },
    toolInput: { command: commandAsWritten(command), ...(cwd !== null ? { cwd } : {}) },
  };
}

/** What Codex writes after the hunks of a moved file: on a line of its own, where a line of a hunk begins with its sign. */
const MOVED_TO = /(^|\n)\n*Moved to: [^\n]*\n*$/;

/** The hunk of a file that is new or gone, from its content: Codex sends that as it is. */
function wholeFileDiff(content: string, sign: '+' | '-'): string {
  if (content === '') return '';
  const complete = content.endsWith('\n');
  const lines = (complete ? content.slice(0, -1) : content).split('\n');
  const span = lines.length === 1 ? '1' : `1,${lines.length}`;
  const header = sign === '+' ? `@@ -0,0 +${span} @@` : `@@ -${span} +0,0 @@`;
  return `${[header, ...lines.map((line) => sign + line), ...(complete ? [] : ['\\ No newline at end of file'])].join('\n')}\n`;
}

function changeCall(id: string, { path, kind, movePath, diff }: FileChange): Call {
  if (kind !== 'update') {
    return {
      id, toolName: PATCH_TOOL, action: { kind: 'edit', change: kind === 'add' ? 'create' : 'delete', path },
      toolInput: { path, diff: wholeFileDiff(diff, kind === 'add' ? '+' : '-') },
    };
  }
  if (movePath === null) return { id, toolName: PATCH_TOOL, action: { kind: 'edit', change: 'patch', path }, toolInput: { path, diff } };
  const hunks = diff.replace(MOVED_TO, '$1');
  return {
    id, toolName: PATCH_TOOL, action: { kind: 'edit', change: 'move', path: movePath },
    toolInput: { path: movePath, from: path, diff: hunks.trim() === '' ? '' : hunks },
  };
}

/** One call per file, so each has its own diff. The first wears the item's id, which an approval names. */
function changeCalls(id: string, changes: FileChange[]): Call[] {
  return changes.map((change, i) => changeCall(i === 0 ? id : `${id}:${i}`, change));
}

export function mcpCall(id: string, calledServer: string, tool: string, args: unknown): Call {
  // Orbital's own tools wear one name whoever calls them: their rows are known by it.
  const own = calledServer === CODEX_TOOL_SERVER;
  const server = own ? ORBITAL_MCP_SERVER : calledServer;
  if (own && tool === ASK_USER_TOOL) {
    return { id, toolName: ASK_USER_TOOL, action: { kind: 'question' }, toolInput: { questions: cardQuestions(args) } };
  }
  return {
    // A server of the user's can have the name of Orbital's: what is asked of it sends no message.
    id, toolName: own ? `mcp__${server}__${tool}` : tool, action: mcpToolAction(server, tool, own ? args : undefined),
    toolInput: record(args) ?? { arguments: args },
  };
}

/** What the model did with a subagent, by the names of the tools it did it with. */
const AGENT_TOOLS: Record<string, string> = { interacted: 'followup_task', interrupted: 'interrupt_agent' };

const snakeCase = (word: string): string => word.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

function spawnCall(id: string, description: string, agentId?: string): Call {
  return { id, toolName: SPAWN_TOOL, action: { kind: 'subagent', description, ...(agentId !== undefined ? { agentId } : {}) }, toolInput: { description } };
}

/** `/root/reader` is the subagent `reader`. */
export const agentName = (path: string): string => path.split('/').at(-1) || 'subagent';

/** The first line of a subagent's task names it where nothing else does. */
export const agentNameFromTask = (task: string | null): string => task?.split('\n')[0].trim() || 'subagent';

/** The calls an item makes; none for the user's words and the model's. */
export function callsOf(item: ThreadItem): Call[] {
  const { id } = item;
  switch (item.type) {
    case 'userMessage':
    case 'agentMessage':
    case 'reasoning':
    case 'contextCompaction':
    case 'hookPrompt':
      return [];
    case 'plan':
      return [{ id, toolName: PLAN_CALL, action: { kind: 'plan' }, toolInput: { plan: item.text } }];
    case 'subAgentActivity': {
      const name = agentName(item.agentPath);
      if (item.does === 'started') return [spawnCall(id, name, item.agentThreadId)];
      const toolName = AGENT_TOOLS[item.does];
      // That it is over is on its moon.
      return toolName === undefined ? [] : [{ id, toolName, action: { kind: 'other', label: name }, toolInput: { target: name } }];
    }
    case 'collabAgentToolCall':
      if (item.tool === 'spawnAgent') return [spawnCall(id, agentNameFromTask(item.prompt), item.receivers[0])];
      return [{
        id, toolName: item.tool === 'wait' ? 'wait_agent' : snakeCase(item.tool), action: { kind: 'other', ...(item.tool === 'wait' ? { waitsFor: 'subagent' as const } : {}) },
        toolInput: item.prompt !== null ? { message: item.prompt } : {},
      }];
    case 'commandExecution':
      return [commandCall(id, item.command, item.cwd)];
    case 'fileChange':
      return changeCalls(id, item.changes);
    case 'mcpToolCall':
      return [mcpCall(id, item.server, item.tool, item.arguments)];
    case 'webSearch': {
      const { does, target } = item.action;
      const about = target ?? item.query;
      return [{
        id, toolName: 'web_search', action: { kind: 'web', does, ...(about ? { target: about } : {}) },
        toolInput: does === 'search' ? { query: about } : { url: about },
      }];
    }
    case 'imageView':
      return [{ id, toolName: 'view_image', action: { kind: 'read', path: item.path }, toolInput: { path: item.path } }];
    case 'imageGeneration':
      return [{
        id, toolName: 'image_generation', action: { kind: 'image', ...(item.savedPath !== null ? { path: item.savedPath } : {}) },
        toolInput: item.prompt !== null ? { prompt: item.prompt } : {},
      }];
    case 'other':
      return [{ id, toolName: item.name, action: { kind: 'other' }, toolInput: item.fields }];
  }
}

/** What a model said, with the model that said it, where it is known. */
export const saidBy = (model: string | null | undefined, rows: ChatMessage[]): ChatMessage[] =>
  (model ? rows.map((row) => (row.role === 'assistant' || row.role === 'thinking' ? { ...row, model } : row)) : rows);

export function callRow({ id, toolName, toolInput, action }: Call, timestamp?: string): ChatMessage {
  return { id, role: 'tool_use', toolName, toolInput, action, toolUseId: id, ...at(timestamp) };
}

interface Result extends Pick<ChatMessage, 'picture' | 'saidBy'> {
  text?: string;
  isError?: boolean;
  images?: ImageRefEntry[];
}

export function resultRow(callId: string, timestamp: string | undefined, result: Result): ChatMessage {
  const { text = '', isError = false, images = [], picture, saidBy } = result;
  return {
    id: `${callId}:result`, role: 'tool_result', toolUseId: callId, text, ...at(timestamp),
    ...(isError ? { isError: true } : {}), ...(images.length > 0 ? { images } : {}),
    ...(picture ? { picture } : {}), ...(saidBy ? { saidBy } : {}),
  };
}

const DATA_URL = /^data:([^;,]+);base64,/;

/** What the first letters of an image's base64 say it is, for one that comes without its type. */
const IMAGE_TYPES: [start: string, mediaType: string][] = [
  ['iVBOR', 'image/png'], ['/9j/', 'image/jpeg'], ['UklGR', 'image/webp'], ['R0lGOD', 'image/gif'],
];

function kept(images: ImageWriter | undefined, mediaType: string | undefined, base64: string): ImageRefEntry[] {
  const ref = mediaType !== undefined ? images?.put(mediaType, base64) : null;
  return ref ? [ref] : [];
}

/** How a call failed, in Orbital's words: Codex has none for it. */
export const failedAs = (text: string): Pick<ChatMessage, 'text' | 'isError' | 'saidBy'> => ({ text, isError: true, saidBy: 'orbital' });

/** What a finished item came to, for each of its calls. */
function resultOf(item: ThreadItem, images?: ImageWriter): Result {
  switch (item.type) {
    case 'commandExecution': {
      if (item.status === 'declined') return failedAs(DECLINED);
      const failed = item.status === 'failed' || (item.exitCode ?? 0) !== 0;
      const output = item.output ?? '';
      // Codex's word for one that did not end by itself.
      if (item.exitCode !== null && item.exitCode < 0) {
        return output ? { text: `Stopped before it ended.\n${output}`, isError: true } : failedAs('Stopped before it ended.');
      }
      return failed && item.exitCode !== null
        ? { text: `Exit code ${item.exitCode}${output ? `\n${output}` : ''}`, isError: true }
        : { text: output, isError: failed };
    }
    case 'fileChange':
      if (item.status === 'declined') return failedAs(DECLINED);
      return item.status === 'failed' ? failedAs('The change could not be applied.') : {};
    case 'mcpToolCall': {
      if (item.error !== null) return { text: item.error, isError: true };
      const blocks = item.content.map(record).filter((block) => block !== null);
      return {
        text: blocks.flatMap((b) => (b.type === 'text' && typeof b.text === 'string' ? b.text : [])).join('\n'),
        isError: item.status === 'failed',
        images: blocks.flatMap((b) =>
          b.type === 'image' && typeof b.data === 'string' && typeof b.mimeType === 'string' ? kept(images, b.mimeType, b.data) : []),
      };
    }
    case 'collabAgentToolCall':
      return { isError: item.status === 'failed' };
    case 'imageGeneration': {
      const { result, prompt, savedPath, limit, failed } = item;
      const picture = {
        ...(savedPath !== null ? { path: savedPath } : {}), ...(prompt !== null ? { prompt } : {}),
        ...(limit ? { limit: { resetsAt: limit.resetsAtMs === null ? null : new Date(limit.resetsAtMs).toISOString() } } : {}),
      };
      const known = Object.keys(picture).length > 0 ? { picture } : {};
      // Codex tells only its model why, but for the limit.
      if (failed) return { ...known, ...failedAs(limit ? 'The image was not made: the usage limit is reached.' : 'The image was not made.') };
      return result === null ? known : { ...known, images: kept(images, IMAGE_TYPES.find(([start]) => result.startsWith(start))?.[1], result) };
    }
    default:
      return {};
  }
}

export interface RowContext {
  images?: ImageWriter;
  /** The time of an item that does not carry its own, when there is one to give. */
  now?: string;
}

const timeOf = (ms: number | null, now?: string): string | undefined => (ms === null ? now : new Date(ms).toISOString());

const at = (timestamp: string | undefined): { timestamp?: string } => (timestamp === undefined ? {} : { timestamp });

export function rowsOf(item: ThreadItem, { images, now }: RowContext): ItemRows {
  const { id } = item;
  const started = timeOf(item.startedAtMs, now);
  const ended = timeOf(item.completedAtMs, now);
  switch (item.type) {
    case 'userMessage': {
      const refs = item.images.flatMap((url) => {
        const mediaType = DATA_URL.exec(url)?.[1];
        return mediaType === undefined ? [] : kept(images, mediaType, url.slice(url.indexOf(',') + 1));
      });
      if (item.text === '' && refs.length === 0) return { calls: [], outcome: [] };
      return {
        calls: [],
        outcome: [{ id, role: 'user', text: item.text, ...at(started), uuid: uuidOf(item), ...(refs.length > 0 ? { images: refs } : {}) }],
      };
    }
    case 'agentMessage':
      return { calls: [], outcome: item.text === '' ? [] : [{ id, role: 'assistant', text: item.text, ...at(ended) }] };
    case 'reasoning': {
      const text = reasoningText(item);
      return { calls: [], outcome: text === '' ? [] : [{ id, role: 'thinking', text, ...at(ended) }] };
    }
    case 'contextCompaction':
      return { calls: [], outcome: [compactionRow(id, ended)] };
    case 'hookPrompt': {
      const said = item.texts.join('\n');
      return { calls: [], outcome: said === '' ? [] : [hookNoticeRow(id, hookEvent(item.hook), 'blocked', said, ended)] };
    }
    case 'plan':
      // What became of it is not the item's to say (`plan.ts`).
      return { calls: callsOf(item).map((call) => callRow(call, started)), outcome: [] };
    default: {
      const calls = callsOf(item);
      const over = !('status' in item) || item.status !== 'inProgress';
      return {
        calls: calls.map((call) => callRow(call, started)),
        outcome: over ? calls.map((call) => resultRow(call.id, ended, resultOf(item, images))) : [],
      };
    }
  }
}

/** What a user's message is named by: the uuid Orbital sent it under, or Codex's own id of one written elsewhere. */
export const uuidOf = ({ id, clientId }: Extract<ThreadItem, { type: 'userMessage' }>): string => clientId ?? id;

/** Between two parts of one reasoning, streamed and whole. */
export const REASONING_BREAK = '\n\n';

/** The summary Codex writes of its reasoning, or, from a model that shows it, the reasoning itself. */
function reasoningText({ summary, content }: { summary: string[]; content: string[] }): string {
  return (summary.length > 0 ? summary : content).join(REASONING_BREAK);
}

/** A row of Codex, or of Orbital about it, that is no part of the conversation. */
export function noticeRow(id: string, text: string, timestamp?: string, level: NoticeLevel = 'warning'): ChatMessage {
  return { id, role: 'notice', text, ...at(timestamp), notice: { level } };
}

/** The mark of a compaction. From the history it has no sizes, which Codex does not keep. */
export function compactionRow(id: string, timestamp?: string, facts: Partial<CompactionMark> = {}): ChatMessage {
  return {
    id, role: 'compaction', ...at(timestamp),
    compaction: { outcome: 'success', trigger: 'auto', preTokens: null, postTokens: null, durationMs: null, ...facts },
  };
}

/** The event in a hook's id: `stop:3:<path>` is `Stop`, `pre_tool_use:…` is `PreToolUse`. */
function hookEvent(hookId: string | null): string {
  const words = (hookId?.split(':')[0] ?? '').split(/[_-]/).filter(Boolean);
  return words.length === 0 ? 'A' : words.map((word) => word[0].toUpperCase() + word.slice(1)).join('');
}

/** What a hook said, or how it ended where it said nothing. */
export function hookNoticeRow(id: string, event: string, how: string | null, text: string, timestamp?: string): ChatMessage {
  const lead = [event, 'hook', ...(how !== null ? [how] : [])].join(' ');
  return noticeRow(id, text === '' ? `${lead}.` : `${lead}: ${text}`, timestamp, how !== null ? 'warning' : 'notice');
}

/** Codex's word for a turn that failed for want of a login. */
export const LOGIN_LOST = 'unauthorized';

/** What a turn that failed says, live and from the history. Null for one that did not. */
export function failureRow(turn: Turn, now?: string): ChatMessage | null {
  if (turn.status !== 'failed') return null;
  const id = `${turn.id}:error`;
  return turn.error?.code === LOGIN_LOST
    ? loginLostNotice(id, failureText(turn), { kind: 'claude', claudeDirId: null, email: null }, now)
    : { ...noticeRow(id, failureText(turn), now), ...(turn.error?.message.trim() ? {} : { saidBy: 'orbital' as const }) };
}

/** The words of a failure. Codex passes some on as the raw JSON its model's server answered. */
export function failureText({ error }: Pick<Turn, 'error'>): string {
  const said = error?.message.trim() || 'The turn failed.';
  try {
    const body = record(JSON.parse(said));
    const inner = record(body?.error)?.message ?? body?.message ?? body?.detail;
    if (typeof inner === 'string' && inner !== '') return inner;
  } catch {
    // Ordinary words.
  }
  return said;
}
