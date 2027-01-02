/**
 * Standing agents (spec 2027-01-02-standing-agents-design): what the server,
 * the computer's window and the phone agree on. An agent has a mission and
 * wakes by itself; each waking is a round, a session Orbital starts and ends,
 * and what it leaves is a result.
 */

/** Settings → Experimental. Off, nothing wakes and nothing of it shows; the agents and their records stay. */
export const STANDING_ENABLED_KEY = 'standing_agents_enabled';
/** Whether results may notify at all, beside each agent's own `notify`. On unless it says 'false'. */
export const NOTIFY_STANDING_KEY = 'notify_standing';
/** The hub topic that carries the agents. */
export const STANDING_TOPIC = 'standing';

/** What wakes an agent. An agent can have several. */
export type Wake =
  | { kind: 'every'; minutes: number }
  /** `times` are `HH:MM` in the device's own time; `days` 1 (Monday) to 7. */
  | { kind: 'at'; times: string[]; days: number[] }
  /** One round after another, slower while there is nothing new. */
  | { kind: 'always' }
  | { kind: 'manual' };

/** When it may work; `to` before `from` runs over midnight. */
export interface Hours { from: string; to: string }

/** What the user decides about an agent. */
export interface StandingDraft {
  name: string;
  mission: string;
  cwd: string;
  claudeDirId: number;
  /** Null: the default one. */
  model: string | null;
  wakes: Wake[];
  /** Null: always. */
  hours: Hours | null;
  /** The MCP tools it may call by itself, by the full names its agent has for them. */
  may: string[];
  /** The share of the account's limit left to the user, in per cent. */
  reserve: number;
  /** With so many results open it stops looking for new work. */
  mostWaiting: number;
  /** The longest a round may take. */
  roundMinutes: number;
  /** Whether a result notifies. */
  notify: boolean;
}

/** How a round came out. */
export type RoundEnd = 'nothing' | 'left' | 'cut_off';

export interface StandingResult {
  id: string;
  roundId: string;
  /** Epoch ms. */
  at: number;
  title: string;
  text: string;
  url: string | null;
  /** When the user dealt with it; null while it waits for them. */
  seenAt: number | null;
}

export interface StandingRound {
  id: string;
  agentId: string;
  sessionId: string;
  startedAt: number;
  endedAt: number | null;
  /** Null while it runs. */
  end: RoundEnd | null;
  /** How it came out in a few words: the agent's, or Orbital's for one cut off. */
  words: string;
  /** The device it ran on. */
  place: string;
  /** The branch it worked on; null outside a repository. */
  branch: string | null;
}

export type StandingState =
  | { kind: 'asleep'; nextAt: number | null }
  | { kind: 'working'; roundId: string; since: number }
  | { kind: 'held'; why: 'limit' | 'waiting' | 'folder' | 'profile'; until: number | null }
  | { kind: 'paused' };

export interface StandingAgent extends StandingDraft {
  id: string;
  createdAt: number;
  updatedAt: number;
  /** When the user last opened it: `since` counts from there. */
  openedAt: number;
  /** What the agent keeps from round to round. */
  notes: string;
  state: StandingState;
  /** Results nobody dealt with. */
  waiting: number;
  since: { rounds: number; results: number };
  /** Rounds started today. */
  today: number;
}

/** What `GET /api/standing/:id` answers. */
export interface StandingView {
  agent: StandingAgent;
  /** Open ones, newest first. */
  results: StandingResult[];
  rounds: (StandingRound & { results: StandingResult[] })[];
  more: boolean;
}

/** An agent's proposal to make one, or to change one (`standing_propose`). */
export interface StandingProposal {
  id: string;
  said: string;
  draft: StandingDraft;
  /** The one it would change, as it was; null for a new one. */
  agentId: string | null;
  was: StandingDraft | null;
  state: 'pending' | 'approved' | 'declined' | 'superseded';
}

export const STANDING_NAME_MAX = 60;
export const STANDING_MISSION_MAX = 8000;
export const STANDING_NOTES_MAX = 8000;
export const EVERY_MIN = 15;

const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];

export const STANDING_DEFAULTS: Omit<StandingDraft, 'name' | 'mission' | 'cwd' | 'claudeDirId'> = {
  model: null,
  wakes: [{ kind: 'at', times: ['08:00'], days: EVERY_DAY }],
  hours: null,
  may: [],
  reserve: 30,
  mostWaiting: 5,
  roundMinutes: 120,
  notify: true,
};

/** A draft with every part that was not said at its default. */
export function withDefaults(draft: Partial<StandingDraft>): StandingDraft {
  const said = Object.fromEntries(Object.entries(draft).filter(([, value]) => value !== undefined)) as Partial<StandingDraft>;
  return { name: '', mission: '', cwd: '', claudeDirId: 1, ...STANDING_DEFAULTS, ...said };
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const isTime = (value: unknown): value is string => typeof value === 'string' && TIME.test(value);
const whole = (value: unknown, min: number, max: number): boolean =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

function checkWake(wake: Wake): string | null {
  switch (wake?.kind) {
    case 'every':
      return whole(wake.minutes, EVERY_MIN, 60 * 24 * 7) ? null : `It can wake every ${EVERY_MIN} minutes at most.`;
    case 'at':
      if (!Array.isArray(wake.times) || wake.times.length === 0 || !wake.times.every(isTime)) return 'A time of day is written as 08:00.';
      return Array.isArray(wake.days) && wake.days.length > 0 && wake.days.every((day) => whole(day, 1, 7)) ? null : 'Choose at least one day.';
    case 'always':
    case 'manual':
      return null;
    default:
      return 'It is not clear when it should wake.';
  }
}

/** Why it cannot be made, in a sentence for the user; null when it can. */
export function checkDraft(draft: StandingDraft): string | null {
  const text = (value: unknown, max: number) => typeof value === 'string' && value.trim() !== '' && value.length <= max;
  if (!text(draft.name, STANDING_NAME_MAX)) return `It needs a name of at most ${STANDING_NAME_MAX} characters.`;
  if (!text(draft.mission, STANDING_MISSION_MAX)) return `Say what it should do, in at most ${STANDING_MISSION_MAX} characters.`;
  if (typeof draft.cwd !== 'string' || !draft.cwd.startsWith('/')) return 'It needs a folder to work in.';
  if (!whole(draft.claudeDirId, 1, Number.MAX_SAFE_INTEGER)) return 'It needs a profile to run on.';
  if (draft.model !== null && !text(draft.model, 200)) return 'That is not a model.';
  if (!Array.isArray(draft.wakes) || draft.wakes.length === 0) return 'Say when it should wake.';
  const wake = draft.wakes.map(checkWake).find((words) => words !== null);
  if (wake) return wake;
  if (draft.hours !== null && !(isTime(draft.hours?.from) && isTime(draft.hours?.to))) return 'Hours are written as 22:00 to 07:00.';
  if (!Array.isArray(draft.may) || !draft.may.every((name) => text(name, 200))) return 'The tools it may use are a list of names.';
  if (!whole(draft.reserve, 0, 95)) return 'What it leaves you is 0 to 95 per cent.';
  if (!whole(draft.mostWaiting, 1, 100)) return 'The most that may wait for you is 1 to 100.';
  if (!whole(draft.roundMinutes, 5, 720)) return 'A round can take 5 minutes to 12 hours.';
  if (typeof draft.notify !== 'boolean') return 'Say whether it should tell you about results.';
  return null;
}

/** The tool a session proposes a standing agent with, as its transcript names it. */
export const PROPOSE_STANDING_TOOL = 'mcp__orbital__standing_propose';

/** The tool result of a proposal that was shown; its id lets the transcript's card find it. */
export function standingProposedText(id: string): string {
  return `The user sees the proposal [${id}]. End your turn; the answer comes as a message.`;
}

const PROPOSED = /^The user sees the proposal \[([A-Za-z0-9_-]+)\]\./;

/** A result written by `standingProposedText`, read back to its proposal id; null for anything else. */
export function readStandingProposed(text: string): string | null {
  return PROPOSED.exec(text.trim())?.[1] ?? null;
}
