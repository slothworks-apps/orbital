import type { DriverModes } from '../modes.js';
import { PLAN_COLLABORATION, listPage, permissionProfile, record, type PermissionProfile } from './protocol.js';
import { RpcError, type RpcClient } from './rpc.js';

const READ_ONLY = ':read-only';
const WORKSPACE = ':workspace';
const FULL_ACCESS = ':danger-full-access';

/** Codex's own profiles, for which it sends an id and no words. */
const KNOWN: DriverModes['list'] = [
  { id: READ_ONLY, name: 'Read only', description: 'Reads and answers. Asks before it changes anything.' },
  { id: WORKSPACE, name: 'Workspace', description: 'Works in the folder. Asks before it leaves it.' },
  { id: FULL_ACCESS, name: 'Full access', description: 'Never asks, and nothing holds it back.' },
];

/**
 * Codex's plan mode, which is a way of working beside the sandbox, as a mode
 * of its own: always in the read-only one (adr codex-plan-mode-is-a-mode-of-its-own).
 */
const PLAN = 'plan';
const PLAN_MODE: DriverModes['list'][number] = { id: PLAN, name: 'Plan', description: 'Reads, asks and writes a plan. Changes nothing until you approve it.' };

/** The modes before Codex was asked for its own, and where it cannot be. */
export const CODEX_MODES: DriverModes = {
  list: [PLAN_MODE, ...KNOWN], default: WORKSPACE, mostCareful: READ_ONLY, neverAsks: FULL_ACCESS,
  plan: { mode: PLAN, approvedInto: WORKSPACE },
};

export const isPlanMode = (mode: string): boolean => mode === PLAN;

/** What a mode is to a thread of Codex's. */
export function threadSettings(mode: string): { permissions: string; approvalPolicy: string } {
  const profile = isPlanMode(mode) ? READ_ONLY : mode;
  return { permissions: profile, approvalPolicy: approvalPolicyFor(profile) };
}

/**
 * Codex's profiles as modes: those its settings allow, the user's own after
 * the three everybody has. Without the most careful one there would be none
 * for a mode Codex does not know, so such a list is not believed.
 */
export function modesFrom(profiles: PermissionProfile[], plans = true): DriverModes {
  const allowed = new Set(profiles.map(({ id }) => id));
  if (!allowed.has(READ_ONLY)) return plans ? CODEX_MODES : withoutPlan(CODEX_MODES);
  const own = profiles.filter(({ id }) => !KNOWN.some((mode) => mode.id === id));
  const goesOnIn = allowed.has(WORKSPACE) ? WORKSPACE : READ_ONLY;
  const modes: DriverModes = {
    ...CODEX_MODES,
    list: [
      PLAN_MODE,
      ...KNOWN.filter(({ id }) => allowed.has(id)),
      ...own.map(({ id, description }) => ({ id, name: id, description: description ?? '' })),
    ],
    default: goesOnIn,
    plan: { mode: PLAN, approvedInto: goesOnIn },
  };
  return plans ? modes : withoutPlan(modes);
}

function withoutPlan({ plan: _plan, list, ...modes }: DriverModes): DriverModes {
  return { ...modes, list: list.filter(({ id }) => id !== PLAN) };
}

export async function readModes(rpc: RpcClient, cwd?: string): Promise<DriverModes> {
  const [profiles, plans] = await Promise.all([
    rpc.call('permissionProfile/list', cwd !== undefined ? { cwd } : {}), hasPlanMode(rpc),
  ]);
  const page = listPage(profiles, permissionProfile);
  return modesFrom(page?.data ?? [], plans);
}

async function hasPlanMode(rpc: RpcClient): Promise<boolean> {
  const answer = await unlessRefused(rpc.call('collaborationMode/list', {}));
  const modes = record(answer)?.data;
  return Array.isArray(modes) && modes.some((mode) => record(mode)?.mode === PLAN_COLLABORATION);
}

/** What Codex says to a method it does not have, listing those it does. */
const UNKNOWN_METHOD = /unknown variant/i;

/**
 * Whether Codex has a method, asked with nothing in it: one it has complains
 * of that, and does nothing.
 */
export async function hasMethod(rpc: RpcClient, method: string): Promise<boolean> {
  try {
    await rpc.call(method, {});
    return true;
  } catch (error) {
    if (!(error instanceof RpcError)) throw error;
    return !UNKNOWN_METHOD.test(error.message);
  }
}

/** An answer, or null from a Codex that does not have the method. */
async function unlessRefused(answer: Promise<unknown>): Promise<unknown> {
  try {
    return await answer;
  } catch (error) {
    if (!(error instanceof RpcError)) throw error;
    return null;
  }
}

/** When Codex asks at all: whenever its sandbox stops it, but for the mode that is a promise not to. */
export function approvalPolicyFor(mode: string): 'never' | 'on-request' {
  return mode === FULL_ACCESS ? 'never' : 'on-request';
}
