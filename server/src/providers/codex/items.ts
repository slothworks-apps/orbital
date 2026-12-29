import type { ToolAction } from '@orbital/shared/toolActions';
import type { ImageWriter } from '../../images/store.js';
import { ORBITAL_MCP_SERVER } from '../../runner/spawnTool.js';
import type { ChatMessage, ImageRefEntry } from '../../types.js';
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

const SCREENSHOT = /screenshot/i;

export function mcpCall(id: string, calledServer: string, tool: string, args: unknown): Call {
  // Orbital's own tools wear one name whoever calls them: their rows are known by it.
  const own = calledServer === CODEX_TOOL_SERVER;
  const server = own ? ORBITAL_MCP_SERVER : calledServer;
  return {
    id, toolName: own ? `mcp__${server}__${tool}` : tool, action: { kind: 'mcp', server, tool, ...(SCREENSHOT.test(tool) ? { screenshot: true } : {}) },
    toolInput: record(args) ?? { arguments: args },
  };
}

/** The calls an item makes; none for the user's words and the model's. */
export function callsOf(item: ThreadItem): Call[] {
  const { id } = item;
  switch (item.type) {
    case 'userMessage':
    case 'agentMessage':
    case 'reasoning':
      return [];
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

export function callRow({ id, toolName, toolInput, action }: Call, timestamp?: string): ChatMessage {
  return { id, role: 'tool_use', toolName, toolInput, action, toolUseId: id, ...at(timestamp) };
}

export function resultRow(callId: string, timestamp: string | undefined, result: { text?: string; isError?: boolean; images?: ImageRefEntry[] }): ChatMessage {
  const { text = '', isError = false, images = [] } = result;
  return {
    id: `${callId}:result`, role: 'tool_result', toolUseId: callId, text, ...at(timestamp),
    ...(isError ? { isError: true } : {}), ...(images.length > 0 ? { images } : {}),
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

/** What a finished item came to, for each of its calls. */
function resultOf(item: ThreadItem, images?: ImageWriter): { text?: string; isError?: boolean; images?: ImageRefEntry[] } {
  switch (item.type) {
    case 'commandExecution': {
      if (item.status === 'declined') return { text: 'Declined.', isError: true };
      const failed = item.status === 'failed' || (item.exitCode ?? 0) !== 0;
      const output = item.output ?? '';
      return failed && item.exitCode !== null
        ? { text: `Exit code ${item.exitCode}${output ? `\n${output}` : ''}`, isError: true }
        : { text: output, isError: failed };
    }
    case 'fileChange':
      if (item.status === 'declined') return { text: 'Declined.', isError: true };
      return item.status === 'failed' ? { text: 'The change could not be applied.', isError: true } : {};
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
    case 'imageGeneration': {
      if (item.failed) return { text: 'The image was not made.', isError: true };
      const { result } = item;
      return result === null ? {} : { images: kept(images, IMAGE_TYPES.find(([start]) => result.startsWith(start))?.[1], result) };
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
      const uuid = item.clientId !== null ? { uuid: item.clientId } : {};
      const refs = item.images.flatMap((url) => {
        const mediaType = DATA_URL.exec(url)?.[1];
        return mediaType === undefined ? [] : kept(images, mediaType, url.slice(url.indexOf(',') + 1));
      });
      if (item.text === '' && refs.length === 0) return { calls: [], outcome: [] };
      return {
        calls: [],
        outcome: [{ id, role: 'user', text: item.text, ...at(started), ...uuid, ...(refs.length > 0 ? { images: refs } : {}) }],
      };
    }
    case 'agentMessage':
      return { calls: [], outcome: item.text === '' ? [] : [{ id, role: 'assistant', text: item.text, ...at(ended) }] };
    case 'reasoning': {
      const text = reasoningText(item);
      return { calls: [], outcome: text === '' ? [] : [{ id, role: 'thinking', text, ...at(ended) }] };
    }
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

/** Between two parts of one reasoning, streamed and whole. */
export const REASONING_BREAK = '\n\n';

/** The summary Codex writes of its reasoning, or, from a model that shows it, the reasoning itself. */
function reasoningText({ summary, content }: { summary: string[]; content: string[] }): string {
  return (summary.length > 0 ? summary : content).join(REASONING_BREAK);
}

/** A row of Codex, or of Orbital about it, that is no part of the conversation. */
export function noticeRow(id: string, text: string, timestamp?: string): ChatMessage {
  return { id, role: 'notice', text, ...at(timestamp), notice: { level: 'warning' } };
}

/** What a turn that failed says, live and from the history. Null for one that did not. */
export function failureRow(turn: Turn, now?: string): ChatMessage | null {
  return turn.status === 'failed' ? noticeRow(`${turn.id}:error`, failureText(turn), now) : null;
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
