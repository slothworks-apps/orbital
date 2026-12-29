/**
 * The few shapes of Codex's app-server protocol the driver uses, written by
 * hand and read tolerantly (spec 2026-12-29-codex-a-working-session-design).
 * Codex generates the whole set (`codex app-server generate-ts`), but for its
 * own version only: a field that a newer one renames has to be found missing
 * here, at the edge, not trusted by a type.
 *
 * A reader answers null for what it cannot use at all, and leaves out or
 * empties a part that is only missing.
 */

export type Json = Record<string, unknown>;

export function record(value: unknown): Json | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : null;
}

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const number = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const texts = (value: unknown): string[] => list(value).filter((v) => typeof v === 'string');
const read = <T>(values: unknown, reader: (value: unknown) => T | null): T[] =>
  list(values).flatMap((value) => reader(value) ?? []);

export type UserInput = { type: 'text'; text: string; text_elements: [] } | { type: 'image'; url: string };

/** What a call of an item came to; anything not listed is one that ended well. */
export type ItemStatus = 'inProgress' | 'completed' | 'failed' | 'declined';

const status = (value: unknown): ItemStatus =>
  value === 'inProgress' || value === 'failed' || value === 'declined' ? value : 'completed';

export interface FileChange {
  path: string;
  kind: 'add' | 'delete' | 'update';
  movePath: string | null;
  diff: string;
}

export type ThreadItem = { id: string; startedAtMs: number | null; completedAtMs: number | null } & (
  | { type: 'userMessage'; clientId: string | null; text: string; images: string[] }
  | { type: 'agentMessage'; text: string }
  | { type: 'reasoning'; summary: string[]; content: string[] }
  | {
      type: 'commandExecution'; command: string; cwd: string | null; status: ItemStatus;
      output: string | null; exitCode: number | null;
    }
  | { type: 'fileChange'; changes: FileChange[]; status: ItemStatus }
  | {
      type: 'mcpToolCall'; server: string; tool: string; environmentId: string | null; pluginId: string | null;
      status: ItemStatus; arguments: unknown; content: unknown[]; error: string | null;
    }
  | { type: 'webSearch'; query: string; action: { does: 'search' | 'fetch'; target: string | null } }
  | { type: 'imageView'; path: string }
  | { type: 'imageGeneration'; status: ItemStatus; prompt: string | null; savedPath: string | null; result: string | null; failed: boolean }
  /** One this driver has never heard of, or has nothing of its own to say about. */
  | { type: 'other'; name: string; fields: Json }
);

function fileChange(value: unknown): FileChange | null {
  const change = record(value);
  const path = text(change?.path);
  const kind = record(change?.kind);
  if (!change || path === null || !kind) return null;
  const { type } = kind;
  if (type !== 'add' && type !== 'delete' && type !== 'update') return null;
  return { path, kind: type, movePath: text(kind.move_path), diff: text(change.diff) ?? '' };
}

function webAction(value: unknown): { does: 'search' | 'fetch'; target: string | null } {
  const action = record(value);
  if (action?.type === 'openPage' || action?.type === 'findInPage') return { does: 'fetch', target: text(action.url) };
  return { does: 'search', target: text(action?.query) ?? texts(action?.queries)[0] ?? null };
}

export function threadItem(value: unknown): ThreadItem | null {
  const item = record(value);
  const id = text(item?.id);
  const type = text(item?.type);
  if (!item || !id || !type) return null;
  const base = { id, startedAtMs: number(item.startedAtMs), completedAtMs: number(item.completedAtMs) };
  switch (type) {
    case 'userMessage': {
      const parts = read(item.content, record);
      return {
        ...base, type, clientId: text(item.clientId),
        text: parts.flatMap((p) => (p.type === 'text' ? (text(p.text) ?? []) : [])).join('\n'),
        images: parts.flatMap((p) => (p.type === 'image' ? (text(p.url) ?? []) : [])),
      };
    }
    case 'agentMessage':
      return { ...base, type, text: text(item.text) ?? '' };
    case 'reasoning':
      return { ...base, type, summary: texts(item.summary), content: texts(item.content) };
    case 'commandExecution':
      return {
        ...base, type, command: text(item.command) ?? '',
        cwd: text(item.cwd), status: status(item.status), output: text(item.aggregatedOutput), exitCode: number(item.exitCode),
      };
    case 'fileChange':
      return { ...base, type, changes: read(item.changes, fileChange), status: status(item.status) };
    case 'mcpToolCall':
      return {
        ...base, type, server: text(item.server) ?? '', tool: text(item.tool) ?? '',
        environmentId: text(item.environmentId), pluginId: text(item.pluginId), status: status(item.status),
        arguments: item.arguments ?? {}, content: list(record(item.result)?.content), error: text(record(item.error)?.message),
      };
    case 'webSearch': {
      const query = text(item.query) ?? '';
      return { ...base, type, query, action: webAction(item.action) };
    }
    case 'imageView':
      return { ...base, type, path: text(item.path) ?? '' };
    case 'imageGeneration':
      return {
        ...base, type, status: status(item.status), prompt: text(item.revisedPrompt), savedPath: text(item.savedPath),
        result: text(item.result), failed: record(item.failure) !== null || item.status === 'failed',
      };
    default: {
      const { id: _id, type: _type, startedAtMs: _started, completedAtMs: _completed, ...fields } = item;
      return { ...base, type: 'other', name: type, fields };
    }
  }
}

export interface TurnError {
  message: string;
  details: string | null;
}

export function turnError(value: unknown): TurnError | null {
  const error = record(value);
  const message = text(error?.message);
  return message === null ? null : { message, details: text(error?.additionalDetails) };
}

export interface Turn {
  id: string;
  /** `inProgress`, `completed`, `interrupted`, `failed`, or a word of a newer Codex. */
  status: string;
  error: TurnError | null;
  items: ThreadItem[];
  startedAtMs: number | null;
}

export function turn(value: unknown): Turn | null {
  const it = record(value);
  const id = text(it?.id);
  if (!it || !id) return null;
  const startedAt = number(it.startedAt);
  return {
    id, status: text(it.status) ?? '', error: turnError(it.error), items: read(it.items, threadItem),
    startedAtMs: startedAt === null ? null : startedAt * 1000,
  };
}

export interface OpenThread {
  id: string;
  model: string | null;
}

/** What `thread/start` and `thread/resume` answer. */
export function openThread(value: unknown): OpenThread | null {
  const answer = record(value);
  const id = text(record(answer?.thread)?.id);
  return id ? { id, model: text(answer?.model) } : null;
}

export interface TurnsPage {
  turns: Turn[];
  next: string | null;
}

export function turnsPage(value: unknown): TurnsPage | null {
  const page = record(value);
  return page && Array.isArray(page.data) ? { turns: read(page.data, turn), next: text(page.nextCursor) } : null;
}

/** Everything the driver listens to. A notification that is none of these is skipped. */
export type Notification =
  | { method: 'turn/started' | 'turn/completed'; threadId: string; turn: Turn }
  | { method: 'item/started' | 'item/completed'; threadId: string; item: ThreadItem }
  | { method: 'item/agentMessage/delta'; threadId: string; itemId: string; delta: string }
  | { method: 'item/reasoning/summaryTextDelta' | 'item/reasoning/textDelta'; threadId: string; itemId: string; delta: string; part: number }
  | { method: 'thread/tokenUsage/updated'; threadId: string; used: number; window: number | null }
  | { method: 'serverRequest/resolved'; threadId: string; requestId: string | number };

export function notification(method: string, params: unknown): Notification | null {
  const p = record(params);
  const threadId = text(p?.threadId);
  if (!p || threadId === null) return null;
  switch (method) {
    case 'turn/started':
    case 'turn/completed': {
      const about = turn(p.turn);
      return about && { method, threadId, turn: about };
    }
    case 'item/started':
    case 'item/completed': {
      const item = threadItem(p.item);
      return item && { method, threadId, item };
    }
    case 'item/agentMessage/delta': {
      const [itemId, delta] = [text(p.itemId), text(p.delta)];
      return itemId === null || delta === null ? null : { method, threadId, itemId, delta };
    }
    case 'item/reasoning/summaryTextDelta':
    case 'item/reasoning/textDelta': {
      const [itemId, delta] = [text(p.itemId), text(p.delta)];
      return itemId === null || delta === null
        ? null
        : { method, threadId, itemId, delta, part: number(p.summaryIndex) ?? number(p.contentIndex) ?? 0 };
    }
    case 'thread/tokenUsage/updated': {
      const usage = record(p.tokenUsage);
      const used = number(record(usage?.last)?.totalTokens);
      return used === null ? null : { method, threadId, used, window: number(usage?.modelContextWindow) };
    }
    case 'serverRequest/resolved': {
      const { requestId } = p;
      return typeof requestId === 'string' || typeof requestId === 'number' ? { method, threadId, requestId } : null;
    }
    default:
      return null;
  }
}

/** What Codex asks the user, as the driver can put it to them. */
export type Ask = { threadId: string; reason: string | null } & (
  | { kind: 'command'; itemId: string; approvalId: string | null; command: string | null; cwd: string | null; forSession: boolean }
  | { kind: 'fileChange'; itemId: string }
  | { kind: 'permissions'; itemId: string; permissions: Json; cwd: string | null }
  | {
      kind: 'mcpTool'; server: string; environmentId: string | null; tool: string; params: Json; message: string | null;
      forSession: boolean;
    }
);

/** Codex's own marks on an elicitation that is really its approval of an MCP call. */
const MCP_APPROVAL = 'mcp_tool_call';

/** Null for a request that is no approval, or not whole: nobody could answer it, so it is refused. */
export function ask(method: string, params: unknown): Ask | null {
  const p = record(params);
  const threadId = text(p?.threadId);
  if (!p || threadId === null) return null;
  const base = { threadId, reason: text(p.reason) };
  const itemId = text(p.itemId);
  switch (method) {
    case 'item/commandExecution/requestApproval': {
      if (itemId === null) return null;
      return {
        ...base, kind: 'command', itemId, approvalId: text(p.approvalId), command: text(p.command), cwd: text(p.cwd),
        // Older versions list no decisions, and take this one.
        forSession: !Array.isArray(p.availableDecisions) || p.availableDecisions.includes('acceptForSession'),
      };
    }
    case 'item/fileChange/requestApproval':
      return itemId === null ? null : { ...base, kind: 'fileChange', itemId };
    case 'item/permissions/requestApproval': {
      const permissions = record(p.permissions);
      return itemId === null || !permissions ? null : { ...base, kind: 'permissions', itemId, permissions, cwd: text(p.cwd) };
    }
    case 'mcpServer/elicitation/request': {
      const meta = record(p._meta);
      const [server, tool] = [text(p.serverName), text(meta?.tool_name)];
      if (meta?.codex_approval_kind !== MCP_APPROVAL || server === null || tool === null) return null;
      return {
        ...base, kind: 'mcpTool', server, environmentId: text(p.environmentId), tool, params: record(meta.tool_params) ?? {},
        message: text(p.message), forSession: texts(meta.persist).includes('session'),
      };
    }
    default:
      return null;
  }
}

export interface CodexModel {
  /** What a session is started with. */
  id: string;
  name: string;
  description: string;
  isDefault: boolean;
  efforts: { id: string; description: string }[];
  defaultEffort: string | null;
  takesImages: boolean;
}

/** One page of a list, and what the next is asked with. */
export interface ListPage<T> {
  data: T[];
  next: string | null;
}

export function listPage<T>(value: unknown, reader: (value: unknown) => T | null): ListPage<T> | null {
  const page = record(value);
  return page && Array.isArray(page.data) ? { data: read(page.data, reader), next: text(page.nextCursor) } : null;
}

export function model(value: unknown): CodexModel | null {
  const it = record(value);
  const id = text(it?.model) ?? text(it?.id);
  if (!it || !id || it.hidden === true) return null;
  const modalities = it.inputModalities;
  return {
    id, name: text(it.displayName) || id, description: text(it.description) ?? '', isDefault: it.isDefault === true,
    efforts: read(it.supportedReasoningEfforts, (effort) => {
      const word = text(record(effort)?.reasoningEffort);
      return word === null ? null : { id: word, description: text(record(effort)?.description) ?? '' };
    }),
    defaultEffort: text(it.defaultReasoningEffort),
    // Codex from before it said so took images with every model.
    takesImages: !Array.isArray(modalities) || modalities.includes('image'),
  };
}

export interface PermissionProfile {
  id: string;
  description: string | null;
}

/** Null too for one the computer's administrator does not allow. */
export function permissionProfile(value: unknown): PermissionProfile | null {
  const it = record(value);
  const id = text(it?.id);
  return it && id && it.allowed !== false ? { id, description: text(it.description) } : null;
}

/** The version in the `userAgent` of `initialize`: `<client>/<version> (…)`. */
export function versionOf(initialized: unknown): string | null {
  return /^[^/\s]+\/(\d+\.\d+\.\d+)/.exec(text(record(initialized)?.userAgent) ?? '')?.[1] ?? null;
}
