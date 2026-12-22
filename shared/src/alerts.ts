/**
 * Armed alerts (spec 2026-12-21-armed-alert-design, ADR
 * an-armed-alert-may-be-loud): the user arms one session for the moments
 * they name — when it stops working, when a harness step is done, when the
 * whole checklist is done — and the Mac rings once for each. The Mac's
 * server is the only one that decides when a moment came; the desktop, the
 * web app and the phone only play and show what it publishes.
 *
 * What they agree on: the Labs and sound keys, the moments and how they are
 * keyed, the armed set and the agent's proposals as the session carries
 * them, the fired alert as the `sessions` topic carries it, the transcript's
 * row, and the words of each.
 */

import { NEEDS_INPUT_SETTLE_MS } from './notifications.js';

/** The Labs switch: off, there is no bell, no proposal tool, no settings row, and nothing stays armed. */
export const ARMED_ALERTS_ENABLED_KEY = 'armed_alerts_enabled';

/**
 * The Mac's alert sound (a macOS system sound's name; empty is the
 * system's default). A setting of that Mac, never the group's.
 */
export const ARMED_ALERT_SOUND_KEY = 'armed_alert_sound';

/** The event on the `sessions` topic that carries a `FiredAlert`, beside its `sessionId`. */
export const ALERT_EVENT = 'alert';

/** The proposal tool's own name on Orbital's MCP server. */
export const PROPOSE_ALERT_TOOL_NAME = 'propose_alert';
/** The proposal tool's name as the CLI writes it into a transcript. */
export const PROPOSE_ALERT_TOOL = `mcp__orbital__${PROPOSE_ALERT_TOOL_NAME}`;

/** The most characters of a proposal's reason. */
export const ALERT_REASON_MAX = 200;

/**
 * One moment a session can be armed for. A step is named by its id in the
 * session's checklist (`HarnessStep.id`, what `harness_complete_step` ticks):
 * stable while the step stays in the checklist, unlike its index.
 */
export type AlertMoment =
  | { kind: 'stop' }
  | { kind: 'step'; stepId: string }
  | { kind: 'checklist' };

/** A moment as a string: `stop`, `checklist` or `step:<id>`. What the Mac keys its rows by. */
export function momentKey(moment: AlertMoment): string {
  return moment.kind === 'step' ? `step:${moment.stepId}` : moment.kind;
}

/** `momentKey` read back; null for anything else. */
export function parseMomentKey(key: string): AlertMoment | null {
  if (key === 'stop' || key === 'checklist') return { kind: key };
  if (key.startsWith('step:') && key.length > 'step:'.length) return { kind: 'step', stepId: key.slice('step:'.length) };
  return null;
}

/** One moment off the wire, or null when it is not one. */
export function readMoment(raw: unknown): AlertMoment | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (r.kind === 'stop' || r.kind === 'checklist') return { kind: r.kind };
  if (r.kind === 'step' && typeof r.stepId === 'string' && r.stepId.trim() !== '') return { kind: 'step', stepId: r.stepId.trim() };
  return null;
}

/**
 * A set of moments off the wire, each once, in the order the bell lists
 * them: stopping first, then the steps as given, then the checklist. Null
 * when it is not an array of moments.
 */
export function readMoments(raw: unknown): AlertMoment[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  const out: AlertMoment[] = [];
  for (const item of raw) {
    const moment = readMoment(item);
    if (!moment) return null;
    const key = momentKey(moment);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(moment);
  }
  return sortMoments(out);
}

/** Stopping first, then the steps in the order given, then the checklist. */
export function sortMoments(moments: readonly AlertMoment[]): AlertMoment[] {
  const rank = (m: AlertMoment) => (m.kind === 'stop' ? 0 : m.kind === 'step' ? 1 : 2);
  return moments.map((m, i) => ({ m, i })).sort((a, b) => rank(a.m) - rank(b.m) || a.i - b.i).map(({ m }) => m);
}

/** One armed moment, and since when (epoch ms). */
export interface ArmedMoment {
  moment: AlertMoment;
  armedAt: number;
}

/**
 * Where an agent's proposal stands. `pending` waits for the user's Allow or
 * No; `allowed` armed it; `declined` is the user's No; `superseded` is a
 * pending one a newer proposal of the same session replaced; `late` is one
 * the user allowed after its moment had already come — it armed nothing.
 * Only a pending one can be answered.
 */
export type AlertProposalState = 'pending' | 'allowed' | 'declined' | 'superseded' | 'late';

/** What became of an allowed proposal's moment: it rang, or it left the set without ringing. */
export interface AlertProposalOutcome {
  kind: 'rang' | 'cancelled';
  /** Epoch ms. */
  at: number;
}

/** A proposal the agent made with `propose_alert`, as the session carries it. */
export interface AlertProposal {
  /** Opaque; the tool's result line carries it, so the transcript's card finds its proposal. */
  id: string;
  moment: AlertMoment;
  reason: string;
  state: AlertProposalState;
  /** Epoch ms. */
  createdAt: number;
  /** When the user answered (or a newer proposal superseded it), epoch ms; null while pending. */
  answeredAt: number | null;
  /** Allowed ones only: set once the moment rang or was cancelled, null before. */
  outcome: AlertProposalOutcome | null;
}

/**
 * `ApiSession.alert`: the session's armed set and the agent's proposals,
 * every device reading the same. Null while the Labs switch is off and for a
 * session Orbital did not start (no bell).
 */
export interface SessionAlert {
  /** The armed moments, in `sortMoments` order; empty when nothing is armed. */
  armed: ArmedMoment[];
  /** Every proposal of the session, oldest first. */
  proposals: AlertProposal[];
}

/**
 * How a turn handed back to the user, as `shared/notifications` tells them
 * apart; `away` is a session found stopped when Orbital started, where
 * nothing says whether its turn finished or was cut off.
 */
export type AlertStopKind = 'done' | 'needs_input' | 'ended' | 'failed' | 'away';

/** What rang. Step numbers are 1-based, as the checklist shows them. */
export type AlertReason =
  /** The session stopped working. */
  | { kind: 'stop'; stop: AlertStopKind }
  /** An armed step was ticked. When several come at once, the last of them. */
  | { kind: 'step'; step: number; total: number }
  /** The whole checklist is done (with or without its last step armed too). */
  | { kind: 'checklist'; total: number }
  /**
   * The session ended mid-turn or failed before an armed step or the
   * checklist came; every remaining moment was dropped. `beforeStep` is the
   * first armed step not reached, null when only the checklist was waiting.
   */
  | { kind: 'gave_up'; how: 'ended' | 'failed'; beforeStep: number | null };

/**
 * One ring, as the `sessions` topic carries it (`{ event: ALERT_EVENT,
 * sessionId, alert }`) to the desktop shell, the web app and every
 * connected phone. Each fired alert is one sound and one notification,
 * however many moments it covers.
 */
export interface FiredAlert {
  /** Unique per ring: the transcript row and a phone's dedupe use it. */
  id: string;
  sessionId: string;
  /** The session's name as the map shows it, at the time it rang: the notification's title. */
  sessionName: string;
  reason: AlertReason;
  /** The notification's title: the session's name. */
  title: string;
  /** The notification's body, without the session's name: the title carries it. */
  body: string;
  /** The transcript row's text ("Rang · finished step 2"). */
  row: string;
  /** Epoch ms. */
  at: number;
  /** The moments this ring consumed (and, for `gave_up`, dropped). */
  moments: AlertMoment[];
}

/** Why moments left the set without ringing. */
export type AlertDropCause = 'checklist_removed' | 'step_removed' | 'session_ended' | 'left_orbital';

/**
 * One ORBITAL row in the transcript (spec § 10): a ring, or moments dropped
 * without ringing. Merged into the messages at its time as a `notice` row
 * with `notice.kind === 'alert'` and this in `notice.alert`; also published
 * live on `session:<id>` as `{ event: 'message', message }`.
 */
export interface AlertLogEntry {
  id: number;
  sessionId: string;
  /** Epoch ms. */
  at: number;
  kind: 'rang' | 'dropped';
  /** The row as one line: what `FiredAlert.row` said, or the drop's line. */
  text: string;
  moments: AlertMoment[];
  /** `rang` only. */
  reason?: AlertReason;
  /** `dropped` only. */
  cause?: AlertDropCause;
}

/** The step numbers a text needs: a step's 1-based place in the checklist by id, and how many steps there are. */
export interface StepNumbers {
  numberOf(stepId: string): number | null;
  total: number;
}

/** `StepNumbers` over a checklist's steps, in order. */
export function stepNumbersOf(steps: readonly { id: string }[]): StepNumbers {
  return {
    numberOf: (stepId) => {
      const i = steps.findIndex((s) => s.id === stepId);
      return i === -1 ? null : i + 1;
    },
    total: steps.length,
  };
}

/** A moment as a short noun: "stopping", "step 3", "the checklist". */
function momentNoun(moment: AlertMoment, steps?: StepNumbers): string {
  if (moment.kind === 'stop') return 'stopping';
  if (moment.kind === 'checklist') return 'the checklist';
  const n = steps?.numberOf(moment.stepId) ?? null;
  return n === null ? 'a step' : `step ${n}`;
}

function joinWords(words: readonly string[]): string {
  if (words.length <= 1) return words[0] ?? '';
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

const STOP_BODY: Record<AlertStopKind, string> = {
  done: 'Done',
  needs_input: 'Needs your input',
  ended: 'Session ended',
  failed: 'Session failed',
  away: 'Stopped while Orbital was not running',
};

/**
 * The notification's body and the transcript row for a ring. The body
 * leaves out the session's name: the notification's title carries it, as
 * `shared/notifications` splits them.
 */
export function alertTexts(reason: AlertReason): { body: string; row: string } {
  switch (reason.kind) {
    case 'stop':
      return { body: STOP_BODY[reason.stop], row: `Rang · ${STOP_BODY[reason.stop].toLowerCase()}` };
    case 'step':
      return { body: `Finished step ${reason.step}.`, row: `Rang · finished step ${reason.step}` };
    case 'checklist':
      return { body: 'Finished the checklist.', row: 'Rang · finished the checklist' };
    case 'gave_up': {
      const how = reason.how === 'failed' ? 'Failed' : 'Ended';
      const where = reason.beforeStep === null ? 'before the checklist was done' : `before step ${reason.beforeStep}`;
      return {
        body: `${how} ${where}. Nothing else will ring.`,
        row: `Rang · ${how.toLowerCase()} ${where} · nothing else will ring`,
      };
    }
  }
}

const DROP_CAUSE: Record<AlertDropCause, string> = {
  checklist_removed: 'the checklist was removed',
  step_removed: 'the step left the checklist',
  session_ended: 'the session ended',
  left_orbital: 'the session continued in a terminal',
};

/** The row for moments dropped without ringing: "Dropped without ringing · step 3 and the checklist · the checklist was removed". */
export function droppedRowText(cause: AlertDropCause, moments: readonly AlertMoment[], steps?: StepNumbers): string {
  const what = joinWords(sortMoments(moments).map((m) => momentNoun(m, steps)));
  return `Dropped without ringing · ${what} · ${DROP_CAUSE[cause]}`;
}

/**
 * The tool result of an accepted `propose_alert`: all the agent learns is
 * that the proposal was shown. The id lets the transcript's card find its
 * proposal on the session (`SessionAlert.proposals`).
 */
export function proposalResultText(id: string): string {
  return `Shown to the user (proposal ${id}).`;
}

const PROPOSAL_RESULT = /^Shown to the user \(proposal ([A-Za-z0-9_-]+)\)\.$/;

/** A result written by `proposalResultText`, read back to its proposal id; null for anything else (a refusal). */
export function readProposalResult(text: string): string | null {
  return PROPOSAL_RESULT.exec(text.trim())?.[1] ?? null;
}

/**
 * How long around a ring the session's ordinary notification counts as the
 * same news. The ordinary one for a stop is held for `NEEDS_INPUT_SETTLE_MS`
 * before it is reported, so it usually comes that long after the ring; the
 * margin covers the frames' own delay.
 */
export const RING_REPLACES_MS = NEEDS_INPUT_SETTLE_MS + 2000;

/**
 * One moment, one notification (why-orbital → Silence by default): where an
 * armed alert rang for a session, that session's ordinary notification for
 * the same moment is not shown beside it. This remembers, per session, when
 * it last rang and when its ordinary notification was last shown, so either
 * order is caught: an ordinary one after the ring is skipped (`covered`),
 * one shown just before it is taken back (`rang` answers true).
 */
export class RingReplaces {
  private readonly rings = new Map<string, number>();
  private readonly shown = new Map<string, number>();

  /** A ring for `sessionId` at `now`. True when its ordinary notification was shown just before and is now stale. */
  rang(sessionId: string, now: number): boolean {
    this.prune(now);
    this.rings.set(sessionId, now);
    const shownAt = this.shown.get(sessionId);
    this.shown.delete(sessionId);
    return shownAt !== undefined && now - shownAt <= RING_REPLACES_MS;
  }

  /** Whether an ordinary notification for `sessionId` at `now` says what a ring just said. */
  covered(sessionId: string | null | undefined, now: number): boolean {
    if (!sessionId) return false;
    const rangAt = this.rings.get(sessionId);
    return rangAt !== undefined && now - rangAt <= RING_REPLACES_MS;
  }

  /** An ordinary notification for `sessionId` was shown at `now`. */
  showed(sessionId: string | null | undefined, now: number): void {
    if (!sessionId) return;
    this.prune(now);
    this.shown.set(sessionId, now);
  }

  private prune(now: number): void {
    for (const map of [this.rings, this.shown]) {
      for (const [id, at] of map) if (now - at > RING_REPLACES_MS) map.delete(id);
    }
  }
}
