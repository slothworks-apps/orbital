import type { ProviderModel } from '@orbital/shared/providers';
import type { RpcClient } from './rpc.js';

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

export type UserInput =
  | { type: 'text'; text: string; text_elements: [] }
  | { type: 'image'; url: string }
  | { type: 'skill'; name: string; path: string };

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
  | {
      type: 'imageGeneration'; status: ItemStatus; prompt: string | null; savedPath: string | null; result: string | null; failed: boolean;
      /** What it failed on is the plan's usage limit. */
      limit: { resetsAtMs: number | null } | null;
    }
  | { type: 'plan'; text: string }
  /** Something the model did with a subagent, or heard of it. `agentThreadId` is the subagent's own thread. */
  | { type: 'subAgentActivity'; does: string; agentThreadId: string; agentPath: string }
  /** The same from a Codex that names each tool instead, and the wait for subagents from any. */
  | { type: 'collabAgentToolCall'; tool: string; status: ItemStatus; receivers: string[]; prompt: string | null }
  | { type: 'contextCompaction' }
  /** What a hook told the model. */
  | { type: 'hookPrompt'; texts: string[]; hook: string | null }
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

function limitOf(failure: unknown): { resetsAtMs: number | null } | null {
  const it = record(failure);
  if (it?.type !== 'usageLimitExceeded') return null;
  const resetsAt = number(it.resetsAt);
  return { resetsAtMs: resetsAt === null ? null : resetsAt * 1000 };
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
        result: text(item.result), failed: record(item.failure) !== null || item.status === 'failed', limit: limitOf(item.failure),
      };
    case 'plan':
      return { ...base, type, text: text(item.text) ?? '' };
    case 'subAgentActivity': {
      const agentThreadId = text(item.agentThreadId);
      return agentThreadId === null
        ? null
        : { ...base, type, does: text(item.kind) ?? '', agentThreadId, agentPath: text(item.agentPath) ?? '' };
    }
    case 'collabAgentToolCall':
      return {
        ...base, type, tool: text(item.tool) ?? '', status: status(item.status), receivers: texts(item.receiverThreadIds),
        prompt: text(item.prompt),
      };
    case 'contextCompaction':
      return { ...base, type };
    case 'hookPrompt': {
      const fragments = read(item.fragments, record);
      return { ...base, type, texts: fragments.flatMap((f) => text(f.text) ?? []), hook: text(fragments[0]?.hookRunId) };
    }
    default: {
      const { id: _id, type: _type, startedAtMs: _started, completedAtMs: _completed, ...fields } = item;
      return { ...base, type: 'other', name: type, fields };
    }
  }
}

export interface TurnError {
  message: string;
  details: string | null;
  /** Codex's own word for the kind of it, such as `usageLimitExceeded`; null where it says none. */
  code: string | null;
}

export function turnError(value: unknown): TurnError | null {
  const error = record(value);
  const message = text(error?.message);
  if (message === null) return null;
  const { codexErrorInfo: info } = error!;
  return { message, details: text(error?.additionalDetails), code: text(info) ?? Object.keys(record(info) ?? {})[0] ?? null };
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
  effort: string | null;
  /** The thread was left in plan mode. */
  planning: boolean;
  /** The permission profile it runs in, where Codex said. */
  permissions: string | null;
  /** The folders its sandbox leaves open beside those for scratch files, where Codex said. */
  writableRoots: string[] | null;
}

/** Codex's word for its plan mode, one of its ways of working beside the sandbox. */
export const PLAN_COLLABORATION = 'plan';

/** What `thread/start` and `thread/resume` answer. */
const rootsOf = (value: unknown): string[] | null =>
  (Array.isArray(value) ? value.filter((root): root is string => typeof root === 'string') : null);

export function openThread(value: unknown): OpenThread | null {
  const answer = record(value);
  const id = text(record(answer?.thread)?.id);
  return id
    ? {
        id, model: text(answer?.model), effort: text(answer?.reasoningEffort),
        planning: record(answer?.collaborationMode)?.mode === PLAN_COLLABORATION,
        permissions: text(record(answer?.activePermissionProfile)?.id),
        writableRoots: rootsOf(record(answer?.sandbox)?.writableRoots),
      }
    : null;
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
  | { method: 'item/started' | 'item/completed'; threadId: string; turnId: string | null; item: ThreadItem }
  | { method: 'item/commandExecution/outputDelta'; threadId: string; itemId: string; delta: string }
  | { method: 'item/agentMessage/delta'; threadId: string; itemId: string; delta: string }
  | { method: 'item/reasoning/summaryTextDelta' | 'item/reasoning/textDelta'; threadId: string; itemId: string; delta: string; part: number }
  | { method: 'thread/tokenUsage/updated'; threadId: string; used: number; window: number | null }
  | { method: 'serverRequest/resolved'; threadId: string; requestId: string | number }
  | { method: 'hook/started' | 'hook/completed'; threadId: string; run: HookRun }
  /** How much of the plan's windows is used, each time an answer said so. About the account. */
  | { method: 'account/rateLimits/updated'; threadId: null; snapshot: unknown }
  | { method: 'mcpServer/startupStatus/updated'; threadId: string | null; name: string; error: string | null }
  /** Codex speaks for itself. Without a thread it is about the whole process. */
  | { method: 'notice'; threadId: string | null; level: 'notice' | 'warning'; text: string; /** The one that answers instead of the chosen one. */ model?: string };

export interface HookRun {
  /** The same for every run of one hook in a session, so it names a hook, not a run. */
  id: string;
  /** As in Codex's settings: `Stop`, `PreToolUse`. */
  event: string;
  /** The turn waits for it. */
  waitedFor: boolean;
  status: string;
  says: { kind: string; text: string }[];
}

function hookRun(value: unknown): HookRun | null {
  const run = record(value);
  const [id, event] = [text(run?.id), text(run?.eventName)];
  if (!run || id === null || !event) return null;
  return {
    id, event: event[0].toUpperCase() + event.slice(1), waitedFor: run.executionMode !== 'async', status: text(run.status) ?? '',
    says: read(run.entries, (entry) => {
      const said = text(record(entry)?.text)?.trim();
      return said ? { kind: text(record(entry)?.kind) ?? '', text: said } : null;
    }),
  };
}

const sentences = (...parts: unknown[]): string => parts.flatMap((part) => text(part)?.trim() || []).join('\n');

const REVIEW_SAID = /^Automatic approval review /;

/** What Codex says beside the conversation, in the several forms it has for it. */
function processNotice(method: string, p: Json): Notification | null {
  const threadId = text(p.threadId);
  const about = (level: 'notice' | 'warning', said: string): Notification | null =>
    (said === '' ? null : { method: 'notice', threadId, level, text: said });
  switch (method) {
    case 'guardianWarning':
      // Of every review, what it allowed included; the review itself says more.
      return REVIEW_SAID.test(text(p.message) ?? '') ? null : about('warning', sentences(p.message));
    case 'item/autoApprovalReview/completed': {
      const review = record(p.review);
      if (review?.status === 'approved') return null;
      return about('notice', `Codex’s reviewer did not allow it${text(review?.rationale) ? `: ${text(review?.rationale)}` : '.'}`);
    }
    case 'warning':
      return about('warning', sentences(p.message));
    case 'configWarning':
      return about('warning', sentences(p.summary, p.details));
    case 'deprecationNotice':
      return about('notice', sentences(p.summary, p.details));
    case 'model/rerouted': {
      const said = about('warning', `Codex answered with ${text(p.toModel) ?? 'another model'} instead of ${text(p.fromModel) ?? 'the one chosen'}.`);
      const model = text(p.toModel);
      return said && model !== null ? { ...said, model } as Notification : said;
    }
    default:
      return null;
  }
}

export function notification(method: string, params: unknown): Notification | null {
  const p = record(params);
  const said = p && processNotice(method, p);
  if (said) return said;
  const threadId = text(p?.threadId);
  if (p && method === 'account/rateLimits/updated') return { method, threadId: null, snapshot: p.rateLimits };
  if (p && method === 'mcpServer/startupStatus/updated') {
    const name = text(p.name);
    return name === null ? null : { method, threadId, name, error: text(p.error) };
  }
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
      return item && { method, threadId, turnId: text(p.turnId), item };
    }
    case 'item/commandExecution/outputDelta':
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
    case 'hook/started':
    case 'hook/completed': {
      const run = hookRun(p.run);
      return run && { method, threadId, run };
    }
    default:
      return null;
  }
}

/** One question of `request_user_input`. */
export interface AskedQuestion {
  id: string;
  header: string;
  question: string;
  options: { label: string; description: string }[];
  /** The answer is a password or a key. */
  secret: boolean;
}

function askedQuestion(value: unknown): AskedQuestion | null {
  const it = record(value);
  const [id, question] = [text(it?.id), text(it?.question)];
  if (!it || id === null || !question) return null;
  return {
    id, question, header: text(it.header) ?? '', secret: it.isSecret === true,
    options: read(it.options, (option) => {
      const label = text(record(option)?.label);
      return label === null ? null : { label, description: text(record(option)?.description) ?? '' };
    }),
  };
}

/** What Codex asks the user, as the driver can put it to them. */
export type Ask = { threadId: string; reason: string | null } & (
  | {
      kind: 'command'; itemId: string; approvalId: string | null; command: string | null; cwd: string | null; forSession: boolean;
      /** It is the network the command wants; `host` where Codex names it. */
      network: { host: string | null } | null;
    }
  | { kind: 'fileChange'; itemId: string }
  | { kind: 'permissions'; itemId: string; permissions: Json; cwd: string | null }
  | {
      kind: 'mcpTool'; server: string; environmentId: string | null; tool: string; params: Json; message: string | null;
      forSession: boolean;
    }
  | { kind: 'questions'; itemId: string; questions: AskedQuestion[] }
);

/** Codex's own marks on an elicitation that is really its approval of an MCP call. */
const MCP_APPROVAL = 'mcp_tool_call';

/** Codex's managed network asks about one host; a command that asks for more than its sandbox may ask for all of it. */
function networkOf(ask: Json): { host: string | null } | null {
  const managed = record(ask.networkApprovalContext);
  if (managed) return { host: text(managed.host) };
  return wantsNetwork(record(ask.additionalPermissions)) ? { host: null } : null;
}

export const wantsNetwork = (permissions: Json | null): boolean => record(permissions?.network)?.enabled === true;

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
        network: networkOf(p),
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
    case 'item/tool/requestUserInput':
      return itemId === null ? null : { ...base, kind: 'questions', itemId, questions: read(p.questions, askedQuestion) };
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

/** A thread as Codex lists it. */
export interface ListedThread {
  id: string;
  /** What the user or Codex named it. */
  name: string | null;
  /** The first message, or empty. */
  preview: string;
  cwd: string;
  model: string | null;
  /** The program that started it, by its own name. */
  originator: string | null;
  /** `cli`, `vscode`, `exec`, `appServer`, or a word of a newer Codex. */
  source: string | null;
  /** It is no conversation of the user's: a subagent's, a reviewer's, or a side thread of another. */
  ofAnother: boolean;
  createdAt: number;
  updatedAt: number;
  path: string | null;
}

export function listedThread(value: unknown): ListedThread | null {
  const it = record(value);
  const [id, cwd] = [text(it?.id), text(it?.cwd)];
  if (!it || id === null || cwd === null || it.ephemeral === true) return null;
  const ms = (seconds: unknown) => (number(seconds) ?? 0) * 1000;
  return {
    id, cwd, name: text(it.name), preview: text(it.preview) ?? '', model: text(it.model), originator: text(it.originator),
    source: text(it.source), path: text(it.path), createdAt: ms(it.createdAt), updatedAt: ms(it.updatedAt),
    ofAnother: text(it.parentThreadId) !== null || text(it.attachedToThreadId) !== null || record(it.source) !== null,
  };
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

/** More pages than any of these lists has: a Codex that never says it is over must not be asked forever. */
const MAX_PAGES = 20;

/** A whole list. Rejects where the answer is none. */
export async function everyPage<T>(rpc: RpcClient, method: string, reader: (value: unknown) => T | null, params: Json = {}): Promise<T[]> {
  const all: T[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < MAX_PAGES; i += 1) {
    const page: ListPage<T> | null = listPage(await rpc.call(method, { ...params, ...(cursor !== null ? { cursor } : {}) }), reader);
    if (!page) throw new Error(`Codex answered ${method} with no list`);
    all.push(...page.data);
    cursor = page.next;
    if (cursor === null) break;
  }
  return all;
}

/** Something Codex has a description of how to do, by the name it is asked for with. */
export interface Skill {
  name: string;
  description: string;
  path: string;
  /** Whose it is; Codex's own, and one of a kind this Orbital does not know, count as built in. */
  source: 'user' | 'project' | 'built-in';
}

const SKILL_SCOPES: Record<string, Skill['source']> = { user: 'user', repo: 'project' };

export function skill(value: unknown): Skill | null {
  const it = record(value);
  const [name, path] = [text(it?.name), text(it?.path)];
  if (!it || !name || path === null || it.enabled === false) return null;
  const short = text(record(it.interface)?.shortDescription) ?? text(it.shortDescription);
  return { name, path, source: SKILL_SCOPES[text(it.scope) ?? ''] ?? 'built-in', description: (short || text(it.description) || '').trim() };
}

/** The skills in the answer to `skills/list`, asked about one folder. */
export const skillsIn = (answer: unknown): Skill[] => read(record(answer)?.data, record).flatMap((of) => read(of.skills, skill));

export function feature(value: unknown): { name: string; enabled: boolean } | null {
  const it = record(value);
  const name = text(it?.name);
  return it && name !== null ? { name, enabled: it.enabled === true } : null;
}

/** What the computer's administrator allows, as far as the modes go; null is anything. */
export interface Requirements {
  reviewers: string[] | null;
  policies: string[] | null;
}

export function requirements(value: unknown): Requirements {
  const it = record(record(value)?.requirements);
  const allowed = (of: unknown) => (Array.isArray(of) ? texts(of) : null);
  return { reviewers: allowed(it?.allowedApprovalsReviewers), policies: allowed(it?.allowedApprovalPolicies) };
}

export function model(value: unknown): ProviderModel | null {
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
}

/** Null too for one the computer's administrator does not allow. */
export function permissionProfile(value: unknown): PermissionProfile | null {
  const it = record(value);
  const id = text(it?.id);
  return it && id && it.allowed !== false ? { id } : null;
}

/** A command that still runs, by the item it belongs to and by what it is stopped with. */
export interface Terminal {
  itemId: string;
  processId: string;
}

export function terminal(value: unknown): Terminal | null {
  const it = record(value);
  const [itemId, processId] = [text(it?.itemId), text(it?.processId)];
  return itemId === null || processId === null ? null : { itemId, processId };
}

/** The version in the `userAgent` of `initialize`: `<client>/<version> (…)`. */
export function versionOf(initialized: unknown): string | null {
  return /^[^/\s]+\/(\d+\.\d+\.\d+)/.exec(text(record(initialized)?.userAgent) ?? '')?.[1] ?? null;
}
