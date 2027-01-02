import { randomUUID } from 'node:crypto';
import type { DriverModes } from '../modes.js';
import { PLAN_COLLABORATION, everyPage, feature, listPage, permissionProfile, record, requirements, type Requirements } from './protocol.js';
import { RpcError, type RpcClient } from './rpc.js';

export const READ_ONLY = ':read-only';
const WORKSPACE = ':workspace';
const FULL_ACCESS = ':danger-full-access';

/** Orbital's word for the workspace sandbox with Codex's reviewer in the user's place, for which Codex has two settings. */
const REVIEWED = 'approve-for-me';

/** Who answers what the sandbox stops: the user, or an agent of Codex's own. */
type Reviewer = 'user' | 'auto_review';
const AUTO_REVIEW: Reviewer = 'auto_review';

/** Codex's name for the feature behind `REVIEWED`. */
const REVIEWER_FEATURE = 'guardian_approval';

type Mode = DriverModes['list'][number];

/** The modes of Codex's own menu, in its words. */
const ASK: Mode = {
  id: WORKSPACE, name: 'Ask for approval', family: 'sandbox', neverAsks: false,
  description: 'Works in this folder without asking.', asksFor: 'Asks outside it.',
};
const REVIEW: Mode = {
  id: REVIEWED, name: 'Approve for me', family: 'sandbox', neverAsks: false, reviewed: true,
  description: 'Works in this folder without asking.', asksFor: 'Outside it, a reviewer agent answers most requests.',
};
const FULL: Mode = {
  id: FULL_ACCESS, name: 'Full access', family: 'sandbox', neverAsks: true, description: 'No sandbox. Never asks.', asksFor: null,
};

/**
 * Codex's plan mode, which is a way of working beside the sandbox, as a mode
 * of its own: always in the read-only one (adr codex-plan-mode-is-a-mode-of-its-own).
 */
const PLAN = 'plan';
const PLANNING: Mode = {
  id: PLAN, name: 'Plan', family: 'plan', neverAsks: false,
  description: 'Reads, asks and writes a plan. Changes nothing until you approve it.', asksFor: null,
};

/** What a session can be in: the modes offered, and the read-only sandbox, which is not. */
const NAMES = new Map([...[ASK, REVIEW, FULL, PLANNING], { id: READ_ONLY, name: 'Read only' }].map(({ id, name }) => [id, name]));

export const modeName = (id: string): string => NAMES.get(id) ?? id;

export const isPlanMode = (mode: string): boolean => mode === PLAN;

/** What a mode is to a thread of Codex's. */
export function threadSettings(mode: string): { permissions: string; approvalPolicy: string; approvalsReviewer: Reviewer } {
  const profile = isPlanMode(mode) ? READ_ONLY : mode === REVIEWED ? WORKSPACE : mode;
  return {
    permissions: profile, approvalPolicy: approvalPolicyFor(profile),
    // Always said: the user's own configuration can name the other one.
    approvalsReviewer: mode === REVIEWED ? AUTO_REVIEW : 'user',
  };
}

/** What the installed Codex has, and its administrator allows. */
export interface Offer {
  /** The sandboxes; empty when Codex did not say, which forbids none. */
  profiles: readonly string[];
  plans: boolean;
  reviews: boolean;
  requirements: Requirements;
}

/** The modes a Codex offers. The user's own profiles are not among them: what one allows, Orbital cannot say. */
export function modesFrom({ profiles, plans, reviews, requirements: { reviewers, policies } }: Offer): DriverModes {
  const allowed = (profile: string) =>
    (profiles.length === 0 || profiles.includes(profile)) && (policies === null || policies.includes(approvalPolicyFor(profile)));
  const asks = allowed(WORKSPACE) && (reviewers === null || reviewers.includes('user'));
  const list = [
    ...(asks ? [ASK] : []),
    ...(allowed(WORKSPACE) && reviews && (reviewers === null || reviewers.includes(AUTO_REVIEW)) ? [REVIEW] : []),
    ...(allowed(FULL_ACCESS) ? [FULL] : []),
    ...(plans ? [PLANNING] : []),
  ];
  const mostCareful = plans ? PLAN : READ_ONLY;
  return {
    list, notOffered: [READ_ONLY], readOnly: [READ_ONLY], default: asks ? WORKSPACE : mostCareful, mostCareful, neverAsks: FULL_ACCESS,
    ...(plans ? { plan: { mode: PLAN, approvedInto: asks ? WORKSPACE : READ_ONLY } } : {}),
  };
}

/**
 * The modes before Codex was asked for its own: those every Codex has. A
 * session stored with the reviewer still starts in it, since nothing says yet
 * that it is gone.
 */
export const CODEX_MODES: DriverModes = {
  ...modesFrom({ profiles: [], plans: true, reviews: false, requirements: { reviewers: null, policies: null } }), notOffered: [READ_ONLY, REVIEWED],
};

export async function readModes(rpc: RpcClient): Promise<DriverModes> {
  const [profiles, plans, reviews, required] = await Promise.all([
    rpc.call('permissionProfile/list', {}), hasPlanMode(rpc), hasReviewer(rpc), unlessRefused(rpc.call('configRequirements/read', {})),
  ]);
  return modesFrom({
    profiles: (listPage(profiles, permissionProfile)?.data ?? []).map(({ id }) => id), plans, reviews, requirements: requirements(required),
  });
}

async function hasPlanMode(rpc: RpcClient): Promise<boolean> {
  const answer = await unlessRefused(rpc.call('collaborationMode/list', {}));
  const modes = record(answer)?.data;
  return Array.isArray(modes) && modes.some((mode) => record(mode)?.mode === PLAN_COLLABORATION);
}

async function hasReviewer(rpc: RpcClient): Promise<boolean> {
  const features = await unlessRefused(everyPage(rpc, 'experimentalFeature/list', feature));
  return features?.some(({ name, enabled }) => name === REVIEWER_FEATURE && enabled) === true;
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
async function unlessRefused<T>(answer: Promise<T>): Promise<T | null> {
  try {
    return await answer;
  } catch (error) {
    if (!(error instanceof RpcError)) throw error;
    return null;
  }
}

/** When Codex asks at all: whenever its sandbox stops it, but for the mode that is a promise not to. */
export function approvalPolicyFor(profile: string): 'never' | 'on-request' {
  return profile === FULL_ACCESS ? 'never' : 'on-request';
}

/** Permission profiles of Orbital's own, for a session that may write to some paths only, and to none in a mode that changes nothing. */
export interface Fence {
  paths: readonly string[];
  writes: string;
  reads: string;
}

/**
 * The names are new for each process: Codex adds what a project's own
 * configuration says of a profile to it, and one that could be named there
 * could be given more paths.
 */
export function fenceOfProcess(paths: readonly string[]): Fence {
  const id = randomUUID();
  return { paths, writes: `orbital-writes-${id}`, reads: `orbital-reads-${id}` };
}

/**
 * Those two as configuration of one thread. Codex's sandbox holds them for
 * every command too. Scratch files may go where they go for everybody; git's
 * own directory stays closed inside a folder that is open.
 */
export function fenceConfig({ paths, writes, reads }: Fence): Record<string, unknown> {
  const profile = (open: readonly string[]) => ({
    extends: READ_ONLY,
    filesystem: Object.fromEntries([':tmpdir', ':slash_tmp', ...open].map((path) => [path, 'write'])),
  });
  return { [`permissions.${writes}`]: profile(paths), [`permissions.${reads}`]: profile([]) };
}

/**
 * `threadSettings` of such a session. Full access keeps its promise not to ask
 * and gets no further than its paths, and nobody but the user lets it out.
 */
export function fencedSettings(mode: string, { writes, reads }: Fence): { permissions: string; approvalPolicy: string; approvalsReviewer: Reviewer } {
  return {
    permissions: isPlanMode(mode) || mode === READ_ONLY ? reads : writes,
    approvalPolicy: approvalPolicyFor(mode), approvalsReviewer: 'user',
  };
}

/** Whether Codex opened no more than the fence has, by the name of the profile it took and the folders it says it may write to. */
export function holdsFence({ paths, writes, reads }: Fence, took: { permissions: string | null; writableRoots: readonly string[] | null }): boolean {
  const open = took.permissions === writes ? paths : took.permissions === reads ? [] : null;
  return open !== null && (took.writableRoots ?? []).every((root) => open.includes(root));
}
