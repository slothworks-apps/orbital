import { realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import type { Crossing, CrossingFile } from '@orbital/shared/crossing';
import type { DecisionRequest, DecisionResult } from '../types.js';
import { CODEX_TOOL_SERVER, PATCH_TOOL, callsOf, commandCall, mcpCall, type Call } from './items.js';
import { record, wantsNetwork, type Ask, type Json, type ThreadItem } from './protocol.js';
import { answerToQuestions } from './questions.js';

/** An ask that is a yes or a no. */
export type Approval = Exclude<Ask, { kind: 'questions' }>;

/** What the user decides about, and how the card says it. */
export type Question = Pick<DecisionRequest, 'toolName' | 'input' | 'action' | 'title' | 'description' | 'crossing' | 'offersSession'> & {
  /** The call it is about, as a row of its own would show it. */
  call: Call;
};

const NAMELESS = '';

function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** Codex names a file by the folder's real path or by the one the session was started with. */
function isOutside(path: string, folder: string): boolean {
  return [folder, realPath(folder)].every((dir) => {
    const way = relative(dir, resolve(folder, path));
    return way.startsWith('..') || isAbsolute(way);
  });
}

function linesOf(diff: unknown): Pick<CrossingFile, 'added' | 'removed'> {
  if (typeof diff !== 'string') return { added: null, removed: null };
  const lines = diff.split('\n');
  return { added: lines.filter((line) => line.startsWith('+')).length, removed: lines.filter((line) => line.startsWith('-')).length };
}

/** What Codex's sandbox stops in this ask. An MCP call is asked about for its own sake. */
function crossingOf(ask: Approval, calls: Call[], folder: string): Crossing | null {
  const facts = { folder, reason: ask.reason };
  switch (ask.kind) {
    case 'command':
      return ask.network
        ? { kind: 'network', ...facts, ...(ask.network.host !== null ? { host: ask.network.host } : {}) }
        : { kind: 'other', ...facts };
    case 'fileChange': {
      const files = calls.flatMap(({ toolInput: { path, from, diff } }) => (typeof path === 'string'
        ? { path, outside: isOutside(path, folder) || (typeof from === 'string' && isOutside(from, folder)), ...linesOf(diff) }
        : []));
      return { kind: files.some(({ outside }) => outside) ? 'outsideFolder' : 'other', ...facts, files };
    }
    case 'permissions':
      if (wantsNetwork(ask.permissions)) return { kind: 'network', ...facts };
      return { kind: record(ask.permissions.fileSystem) ? 'outsideFolder' : 'other', ...facts };
    case 'mcpTool':
      return null;
  }
}

/**
 * An ask as the card shows it. `item` is the item Codex asks about, which
 * holds what the ask itself leaves out: a file change is asked about by id
 * alone. `folder` is the session's. Null when an ask cannot be shown, so nobody could decide it.
 */
export function questionOf(ask: Approval, item: ThreadItem | undefined, folder: string): Question | null {
  const known = item ? callsOf(item) : [];
  const crossing = crossingOf(ask, known, folder);
  const common = { ...(ask.reason ? { description: ask.reason } : {}), ...(crossing ? { crossing } : {}) };
  const about = (call: Call, title: string, offersSession: boolean): Question => ({
    call, toolName: call.toolName, input: call.toolInput, action: call.action, title, ...common, ...(offersSession ? { offersSession } : {}),
  });
  switch (ask.kind) {
    case 'command': {
      const call = ask.command !== null ? commandCall(ask.itemId, ask.command, ask.cwd) : known[0];
      return call ? about(call, 'Codex wants to run a command', ask.forSession) : null;
    }
    case 'fileChange': {
      if (known.length === 0) return null;
      if (known.length === 1) return about(known[0], 'Codex wants to change a file', true);
      // One answer for all of them, so all of them have to be on the card.
      const files: Call = {
        id: ask.itemId, toolName: PATCH_TOOL, action: { kind: 'other', label: `${known.length} files` },
        toolInput: { changes: known.map(({ toolInput }) => toolInput) },
      };
      return about(files, `Codex wants to change ${known.length} files`, true);
    }
    case 'permissions': {
      const call: Call = {
        id: ask.itemId, toolName: 'request_permissions', action: { kind: 'other' },
        toolInput: { permissions: ask.permissions, ...(ask.cwd !== null ? { cwd: ask.cwd } : {}) },
      };
      return about(call, 'Codex asks for more permissions', true);
    }
    case 'mcpTool':
      return about(mcpCall(item?.id ?? NAMELESS, ask.server, ask.tool, ask.params), `Codex wants to use ${ask.tool} of ${ask.server === CODEX_TOOL_SERVER ? 'Orbital' : ask.server}`, ask.forSession);
  }
}

/** Codex's profile without the parts it did not ask for: a null there is not one it takes back. */
const granted = (permissions: Json): Json => Object.fromEntries(Object.entries(permissions).filter(([, value]) => value !== null));

/**
 * The user's answer in the words the ask takes. A no of the user's lets the
 * turn go on; one nobody said, for an interrupt or the session's end, stops it.
 */
export function answerTo(ask: Ask, result: DecisionResult): unknown {
  const forSession = result.allowed && result.forSession === true;
  const refusal = !result.allowed && result.byUser ? 'decline' : 'cancel';
  switch (ask.kind) {
    case 'command':
    case 'fileChange':
      return { decision: result.allowed ? (forSession ? 'acceptForSession' : 'accept') : refusal };
    case 'permissions':
      return { permissions: result.allowed ? granted(ask.permissions) : {}, scope: forSession ? 'session' : 'turn' };
    case 'mcpTool':
      return result.allowed
        ? { action: 'accept', content: {}, _meta: forSession ? { persist: 'session' } : null }
        : { action: refusal, content: null, _meta: null };
    case 'questions':
      return answerToQuestions(ask.questions, result);
  }
}

/** The answer to an MCP server's own form or link, which Orbital has no surface for yet. */
export const NO_FORM = { action: 'decline', content: null, _meta: null };
