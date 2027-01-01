/**
 * Houston: one sentence, typed or spoken, turned into steps for Orbital
 * (spec 2026-12-30-command-orbital-in-words-design). The Mac only proposes
 * (`POST /api/command`); the client that asked runs the steps through the
 * routes its buttons use.
 *
 * What the Mac, the desktop and the phone agree on: the settings, a step, the
 * class that says whether it waits for a click, and the shapes of the route.
 */

import { DEFAULT_PROVIDER, type LastUsed } from './providers.js';

export const HOUSTON_SETTING = {
  /** The Labs switch: off, Houston shows nowhere and nothing is sent. */
  enabled: 'houston_enabled',
  startingWork: 'houston_starting_work',
  radio: 'houston_radio_chatter',
  /** On the desktop; the phone always listens as it opens. */
  listensOnOpen: 'houston_listens_on_open',
} as const;

export type StartingWork = 'ask' | 'run';

export type HoustonSettings = { enabled: boolean; startingWork: StartingWork; radio: boolean; listensOnOpen: boolean };

export function parseHoustonSettings(raw: Record<string, string | undefined>): HoustonSettings {
  return {
    enabled: raw[HOUSTON_SETTING.enabled] === 'true',
    startingWork: raw[HOUSTON_SETTING.startingWork] === 'run' ? 'run' : 'ask',
    radio: raw[HOUSTON_SETTING.radio] === 'true',
    listensOnOpen: raw[HOUSTON_SETTING.listensOnOpen] !== 'false',
  };
}

/** The longest command the Mac reads. */
export const HOUSTON_TEXT_MAX = 4000;
/** The most steps one command may hold. */
export const HOUSTON_MAX_STEPS = 12;
/** The most sessions of other devices a request may bring. */
export const HOUSTON_MAX_ELSEWHERE = 60;
/** How long the client waits for a proposal; the Mac gives the model a little less. */
export const HOUSTON_REQUEST_TIMEOUT_MS = 40_000;
export const HOUSTON_MODEL_TIMEOUT_MS = 30_000;

/** Another device of the group; absent on a session or a folder of the Mac that answered. */
export type HoustonMachine = { id: string; name: string };

/** A session as a step names it, with what its words and its row need. */
export type HoustonSession = {
  id: string;
  title: string;
  cwd: string;
  machine?: HoustonMachine;
};

/** A session a step acts on: one that exists, or the one an earlier step of the same list starts. */
export type HoustonTarget = HoustonSession | { startedBy: string };

export type HoustonHarness = { templateId: number; name: string; inputs: Record<string, string> };

export type HoustonStart = {
  op: 'start_session';
  cwd: string;
  machine?: HoustonMachine;
  prompt: string;
  /** Absent, Claude. */
  provider?: string;
  model: string | null;
  effort?: string;
  permissionMode: string | null;
  /** The command named the permission mode itself, so it always waits for a click. */
  modeSaid?: boolean;
  /** The command named the model itself; otherwise it is the folder's usual one. */
  modelSaid?: boolean;
  /** The command named the provider itself. */
  providerSaid?: boolean;
  tagId: number | null;
  harness: HoustonHarness | null;
};

export const HOUSTON_VIEWS = ['map', 'stats', 'limits', 'settings', 'errors'] as const;
export type HoustonView = (typeof HOUSTON_VIEWS)[number];

export type HoustonAction =
  | HoustonStart
  | { op: 'open_session'; session: HoustonTarget }
  | { op: 'open_view'; view: HoustonView }
  | { op: 'send_message'; session: HoustonTarget; text: string }
  | { op: 'rename_session'; session: HoustonTarget; title: string }
  | { op: 'pin_session'; session: HoustonTarget; pinned: boolean }
  | { op: 'set_model'; session: HoustonTarget; model: string }
  /** A session wears one tag; null takes it off. */
  | { op: 'tag_session'; session: HoustonTarget; tagId: number | null }
  | { op: 'attach_harness'; session: HoustonTarget; harness: HoustonHarness }
  | { op: 'interrupt_session'; session: HoustonTarget }
  | { op: 'end_session'; session: HoustonTarget }
  | { op: 'create_tag'; name: string }
  | { op: 'delete_tag'; tagId: number; name: string };

export type HoustonOp = HoustonAction['op'];

/** `id` is what a later step's `startedBy` names. */
export type HoustonStep = HoustonAction & {
  id: string;
  /** The tag an earlier `create_tag` of the same list makes goes on this step's session. */
  tagFrom?: string;
};

/**
 * Whether a step waits for a click (spec § What waits for a click). Decided
 * here and never by the model.
 * - `now`: done at once, with Undo.
 * - `work`: starts work; the Starting work setting decides.
 * - `confirm`: always waits.
 */
export type HoustonClass = 'now' | 'work' | 'confirm';

const CLASSES: Partial<Record<HoustonOp, HoustonClass>> = {
  open_session: 'now',
  open_view: 'now',
  rename_session: 'now',
  pin_session: 'now',
  set_model: 'now',
  tag_session: 'now',
  create_tag: 'now',
  start_session: 'work',
  send_message: 'work',
  attach_harness: 'work',
  interrupt_session: 'confirm',
  end_session: 'confirm',
  delete_tag: 'confirm',
};

/** The class of a step; an operation without one counts as `confirm`. */
export function classOf(step: Pick<HoustonAction, 'op'> & { modeSaid?: boolean }): HoustonClass {
  if (step.op === 'start_session' && step.modeSaid) return 'confirm';
  return CLASSES[step.op] ?? 'confirm';
}

/** A step nothing can take back. An ended session can be reopened, so it is not one. */
export function cannotBeUndone(step: Pick<HoustonAction, 'op'>): boolean {
  return step.op === 'interrupt_session' || step.op === 'delete_tag';
}

/**
 * Whether these steps wait for a click before anything runs. A list always
 * does; a single step by its class, and one that starts work also by the
 * setting and by whether anything had to be guessed.
 */
export function waitsForClick(steps: readonly HoustonStep[], clear: boolean, startingWork: StartingWork): boolean {
  if (steps.length !== 1) return true;
  const kind = classOf(steps[0]);
  if (kind === 'now') return false;
  return kind === 'confirm' || startingWork !== 'run' || !clear;
}

/** The ids of the steps that cannot run without `id`: what it starts or makes, they use. Follows chains. */
export function dependentsOf(steps: readonly HoustonStep[], id: string): Set<string> {
  const out = new Set<string>();
  const needs = new Set([id]);
  for (const step of steps) {
    const session = 'session' in step && 'startedBy' in step.session ? step.session.startedBy : null;
    if ((session !== null && needs.has(session)) || (step.tagFrom !== undefined && needs.has(step.tagFrom))) {
      out.add(step.id);
      needs.add(step.id);
    }
  }
  return out;
}

/** The list without `id` and without what needs it. */
export function withoutStep(steps: readonly HoustonStep[], id: string): HoustonStep[] {
  const gone = dependentsOf(steps, id).add(id);
  return steps.filter((step) => !gone.has(step.id));
}

/** What a new session runs on where the command does not say. `provider` is absent for Claude; a null is left to the default. */
export type HoustonUsual = { provider?: string; model: string | null; effort: string | null; permissionMode: string | null };

/**
 * What New session would open this folder on: the provider last used here
 * while it can run, else Claude, each with its own last model, effort and
 * mode. `provider` asks for one of them instead. A mode that never asks is
 * picked on purpose each time, so it is never the usual one.
 */
export function usualIn(
  folder: { last?: { provider: string; model: string | null; effort: string | null }; lastUsed?: Record<string, LastUsed | undefined> },
  knows: { ready: (provider: string) => boolean; neverAsks: (provider: string, mode: string) => boolean; remembersModel: boolean },
  provider?: string,
): HoustonUsual {
  const last = folder.last;
  const id = provider ?? (last && last.provider !== DEFAULT_PROVIDER && knows.ready(last.provider) ? last.provider : DEFAULT_PROVIDER);
  const used = folder.lastUsed?.[id] ?? (last?.provider === id ? { ...last, permissionMode: null } : null);
  const mode = used?.permissionMode ?? null;
  const forgets = id === DEFAULT_PROVIDER && !knows.remembersModel;
  return {
    ...(id === DEFAULT_PROVIDER ? {} : { provider: id }),
    model: forgets ? null : (used?.model ?? null),
    // It was chosen for that model.
    effort: forgets ? null : (used?.effort ?? null),
    permissionMode: mode === null || knows.neverAsks(id, mode) ? null : mode,
  };
}

/** How another device's ids are said here. `tag` throws for one it cannot name, so it never becomes another tag. */
export type HoustonIds = { tag: (id: number) => number; machine?: (machine: HoustonMachine | undefined) => HoustonMachine | undefined };

export function mapStep(step: HoustonStep, ids: HoustonIds): HoustonStep {
  switch (step.op) {
    case 'start_session':
      return {
        ...step,
        tagId: step.tagId === null ? null : ids.tag(step.tagId),
        ...(ids.machine ? { machine: ids.machine(step.machine) } : {}),
      };
    case 'tag_session':
      return { ...step, tagId: step.tagId === null ? null : ids.tag(step.tagId) };
    case 'delete_tag':
      return { ...step, tagId: ids.tag(step.tagId) };
    default:
      return step;
  }
}

export function mapProposal(proposal: HoustonProposal, ids: HoustonIds): HoustonProposal {
  if (proposal.kind === 'steps') return { ...proposal, steps: proposal.steps.map((step) => mapStep(step, ids)) };
  if (proposal.kind === 'question') {
    return { ...proposal, options: proposal.options.map((option) => ({ ...option, then: mapProposal(option.then, ids) })) };
  }
  return proposal;
}

export type HoustonOption = { label: string; sub?: string; then: HoustonProposal };

export type HoustonProposal =
  /** `clear`: nothing had to be guessed. */
  | { kind: 'steps'; steps: HoustonStep[]; clear: boolean }
  | {
      kind: 'question';
      question: string;
      why?: string;
      options: HoustonOption[];
      /** What the field asks for while it takes the answer. */
      expects?: 'project';
    }
  /** Not a command for Orbital. */
  | { kind: 'none' };

/** What became of a step of a list that failed, as the follow-up tells the Mac. */
export type HoustonStepOutcome = {
  step: HoustonStep;
  state: 'done' | 'failed' | 'not_run';
  /** The session a done `start_session` started. */
  sessionId?: string;
  error?: string;
};

/** What an answer, or a request for another way, follows. A command is otherwise understood on its own. */
export type HoustonFollowUp =
  /** `done`: what an earlier part of the command already did, when the question came after a failure. */
  | { kind: 'question'; command: string; question: string; options: string[]; done?: HoustonStepOutcome[] }
  | { kind: 'failure'; command: string; steps: HoustonStepOutcome[] };

/** A session of another device of the group, as the client shows it: the Mac that answers knows only its own. */
export type HoustonElsewhere = {
  id: string;
  title: string;
  cwd: string;
  machine: HoustonMachine;
  provider?: string;
  /** The profile it runs under, as that device numbers them; without it the title stays out of the question. */
  claudeDirId?: number;
  state: string;
  tagIds: number[];
  readOnly?: boolean;
};

export type HoustonRequest = {
  /** Empty only with a failure to find another way around. */
  text: string;
  /** The session open when the field was opened: "this session". */
  sessionId: string | null;
  elsewhere?: HoustonElsewhere[];
  after?: HoustonFollowUp;
};

/**
 * Why there is no proposal. `limit` comes with `until` when the reset is
 * known (epoch ms).
 */
export type HoustonErrorCode = 'off' | 'signed_out' | 'limit' | 'timeout' | 'failed' | 'too_long';
export type HoustonError = { error: HoustonErrorCode; until?: number };
