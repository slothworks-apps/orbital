import type { DriverModes } from '../modes.js';
import { listPage, permissionProfile, type PermissionProfile } from './protocol.js';
import type { RpcClient } from './rpc.js';

const READ_ONLY = ':read-only';
const WORKSPACE = ':workspace';
const FULL_ACCESS = ':danger-full-access';

/** Codex's own profiles, for which it sends an id and no words. */
const KNOWN: DriverModes['list'] = [
  { id: READ_ONLY, name: 'Read only', description: 'Reads and answers. Asks before it changes anything.' },
  { id: WORKSPACE, name: 'Workspace', description: 'Works in the folder. Asks before it leaves it.' },
  { id: FULL_ACCESS, name: 'Full access', description: 'Never asks, and nothing holds it back.' },
];

/** The modes before Codex was asked for its own, and where it cannot be. */
export const CODEX_MODES: DriverModes = {
  list: KNOWN, default: WORKSPACE, mostCareful: READ_ONLY, neverAsks: FULL_ACCESS,
};

/**
 * Codex's profiles as modes: those its settings allow, the user's own after
 * the three everybody has. Without the most careful one there would be none
 * for a mode Codex does not know, so such a list is not believed.
 */
export function modesFrom(profiles: PermissionProfile[]): DriverModes {
  const allowed = new Set(profiles.map(({ id }) => id));
  if (!allowed.has(READ_ONLY)) return CODEX_MODES;
  const own = profiles.filter(({ id }) => !KNOWN.some((mode) => mode.id === id));
  return {
    ...CODEX_MODES,
    list: [
      ...KNOWN.filter(({ id }) => allowed.has(id)),
      ...own.map(({ id, description }) => ({ id, name: id, description: description ?? '' })),
    ],
    default: allowed.has(WORKSPACE) ? WORKSPACE : READ_ONLY,
  };
}

export async function readModes(rpc: RpcClient, cwd?: string): Promise<DriverModes> {
  const page = listPage(await rpc.call('permissionProfile/list', cwd !== undefined ? { cwd } : {}), permissionProfile);
  return page ? modesFrom(page.data) : CODEX_MODES;
}

/** When Codex asks at all: whenever its sandbox stops it, but for the mode that is a promise not to. */
export function approvalPolicyFor(mode: string): 'never' | 'on-request' {
  return mode === FULL_ACCESS ? 'never' : 'on-request';
}
