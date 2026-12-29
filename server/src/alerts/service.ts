/**
 * Armed alerts on the Mac (spec 2026-12-21-armed-alert-design, ADR
 * an-armed-alert-may-be-loud). This service owns every session's armed set
 * and the agent's proposals, and it is the only one that decides when a
 * moment came:
 *
 * - **Stopping working** is folded from the same `sessions` and `errors`
 *   frames the clients get, through `shared/notifications`'s
 *   `SessionNotifier`: one settling rule (`NEEDS_INPUT_SETTLE_MS`), one
 *   reading of a gate with its reviewer, written once.
 * - **A step, the checklist** are read off every change the harness
 *   publishes: an armed step that reads ticked rings, a checklist whose
 *   steps are all done rings, and a step that left the checklist, or a
 *   checklist that left the session, drops its moments without ringing.
 *
 * A ring consumes its moments, leaves one ORBITAL row in the transcript, and
 * goes out once: `publishFired` (the `sessions` topic, which reaches the
 * desktop shell, the web app and connected phones) and every `onFired`
 * listener (the seam that wakes a phone that is not connected).
 */

import { randomBytes } from 'node:crypto';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import {
  ALERT_REASON_MAX, PROPOSE_ALERT_TOOL_NAME, alertTexts, droppedRowText, momentKey,
  parseMomentKey, proposalResultText, sortMoments, stepNumbersOf,
  type AlertDropCause, type AlertLogEntry, type AlertMoment, type AlertProposal, type AlertReason,
  type AlertStopKind, type ArmedMoment, type FiredAlert, type SessionAlert, type StepNumbers,
} from '@orbital/shared/alerts';
import { SessionNotifier, type SessionNotification } from '@orbital/shared/notifications';
import type { OrbitalDb } from '../db/database.js';
import { alertLog, alertProposals, armedAlerts } from '../db/schema.js';
import type { SessionHarness } from '../harness/types.js';
import { tool, type SessionTools } from '../providers/tools.js';
import { refuseSubagents, textAnswer } from '../runner/mainSessionTools.js';
import { mergeAtTime } from '../transcript/compaction.js';
import type { ChatMessage, SessionSource, SessionStatus } from '../types.js';

/** Answered to a subagent's call: the proposal is the main session's. */
export const SUBAGENT_REFUSAL = 'propose_alert is for the main session only. Nothing was shown.';
/** Answered to a call made after the Labs switch was turned off. */
export const DISABLED_REFUSAL = 'Alerts are turned off in Orbital. Nothing was shown.';

/** What the service needs to know about a session. */
export interface AlertSessionFacts {
  /** The name the map shows: its title, else its folder's name. */
  name: string;
  /** Who holds it now (`sourceOf`): only `web`, a session Orbital started and runs, has a bell. */
  source: SessionSource;
  status: SessionStatus;
  /** The row's `last_at`, epoch ms, or null. */
  lastAt: number | null;
}

export interface AlertsDeps {
  db: OrbitalDb;
  /** The `ARMED_ALERTS_ENABLED_KEY` setting, read at the point of use. */
  isEnabled(): boolean;
  /** Whether the session is shown nowhere now (`HiddenSessions`): what is armed on it waits. */
  isHidden?(sessionId: string): boolean;
  /** The session's facts, or null for a session Orbital does not know. */
  session(sessionId: string): AlertSessionFacts | null;
  /** The session's live harness, and the one it removed (to number the steps a removal drops). */
  harness: { get(sessionId: string): SessionHarness | null; removed(sessionId: string): SessionHarness | null };
  /** The armed set or the proposals changed: the session's shape is published again. */
  onChange(sessionId: string): void;
  /** One ring for the clients: `{ event: ALERT_EVENT, sessionId, alert }` on the `sessions` topic. */
  publishFired(alert: FiredAlert): void;
  /** The ORBITAL row, live, for a transcript open on the session (`session:<id>`, `event: 'message'`). */
  publishRow(sessionId: string, message: ChatMessage): void;
  now?: () => number;
  /** `SessionNotifier`'s timer; tests pass their own. */
  schedule?: (fn: () => void, ms: number) => () => void;
}

/** A route's answer: the value, or the HTTP status and error. */
export type AlertResult<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

type ProposalRow = typeof alertProposals.$inferSelect;

/** Whether a step's state reads ticked: done, or a gate waiting after its tick. */
function ticked(status: string | undefined): boolean {
  return status === 'done' || status === 'awaiting_approval';
}

function checklistDone(h: SessionHarness): boolean {
  return h.state.length > 0 && h.state.every((s) => s.status === 'done');
}

function toProposal(row: ProposalRow): AlertProposal | null {
  const moment = parseMomentKey(row.momentKey);
  if (!moment) return null;
  return {
    id: row.id, moment, reason: row.reason, state: row.state, createdAt: row.createdAt, answeredAt: row.answeredAt ?? null,
    outcome: row.outcome && row.outcomeAt !== null ? { kind: row.outcome, at: row.outcomeAt } : null,
  };
}

/** A log entry as the transcript's ORBITAL row: a `notice` of kind `alert`. */
export function alertRowMessage(entry: AlertLogEntry): ChatMessage {
  return {
    id: `${entry.sessionId}:alert:${entry.id}`,
    role: 'notice',
    timestamp: new Date(entry.at).toISOString(),
    text: entry.text,
    notice: { level: 'notice', kind: 'alert', alert: entry },
  };
}

/** Merges the alert rows into a transcript at their time, as failed compactions are. */
export function mergeAlertRows(messages: readonly ChatMessage[], entries: readonly AlertLogEntry[]): ChatMessage[] {
  // By id first: rows of one instant then stay in the order they were written.
  return mergeAtTime(messages, entries.slice().sort((a, b) => a.id - b.id), alertRowMessage);
}

export class AlertsService {
  private readonly notifier: SessionNotifier;
  private readonly listeners = new Set<(alert: FiredAlert) => void>();
  /**
   * False from `holdUntilRecovered` to `recover`: nothing rings while no
   * client can hear it. What came in between stays armed and is found by
   * `recover`, which reads the state rather than the events.
   */
  private live = true;
  /** Each session's last status off the feed, and when it last left `working`. */
  private readonly lastStatus = new Map<string, string>();
  private readonly stoppedAt = new Map<string, number>();

  constructor(private readonly deps: AlertsDeps) {
    this.notifier = new SessionNotifier({
      notify: (n) => this.stopped(n),
      now: deps.now,
      schedule: deps.schedule,
    });
    // Every kind of hand-back is a moment here; which ones the user hears
    // about in ordinary notifications is the desktop's own setting.
    this.notifier.setSettings({ needsInput: true, sessionEnded: true, sessionFailed: true, onlyWhenBackground: false, sound: false });
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  isEnabled(): boolean {
    return this.deps.isEnabled();
  }

  /**
   * The seam for what must hear about every ring besides the `sessions`
   * topic: waking a phone that is not connected. Returns what removes it.
   */
  onFired(listener: (alert: FiredAlert) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose(): void {
    this.notifier.dispose();
    this.listeners.clear();
  }

  // ── Reading ───────────────────────────────────────────────────────────

  private armedRows(sessionId: string) {
    return this.deps.db.select().from(armedAlerts).where(eq(armedAlerts.sessionId, sessionId)).all();
  }

  /** The session's armed moments, in `sortMoments` order. */
  armed(sessionId: string): ArmedMoment[] {
    const rows = this.armedRows(sessionId)
      .map((r) => ({ moment: parseMomentKey(r.momentKey), armedAt: r.armedAt }))
      .filter((r): r is ArmedMoment => r.moment !== null);
    const harness = this.deps.harness.get(sessionId);
    const order = new Map((harness?.steps ?? []).map((s, i) => [s.id, i]));
    rows.sort((a, b) => {
      const rank = (m: AlertMoment) => (m.kind === 'stop' ? -2 : m.kind === 'checklist' ? Number.MAX_SAFE_INTEGER : order.get(m.stepId) ?? -1);
      return rank(a.moment) - rank(b.moment);
    });
    return rows;
  }

  proposals(sessionId: string): AlertProposal[] {
    return this.deps.db.select().from(alertProposals)
      .where(eq(alertProposals.sessionId, sessionId))
      .orderBy(asc(alertProposals.createdAt))
      .all()
      .map(toProposal)
      .filter((p): p is AlertProposal => p !== null);
  }

  /**
   * `ApiSession.alert`: null while the Labs switch is off and for a session
   * that is not Orbital's (`source` other than `web`), which has no bell.
   */
  alertOf(sessionId: string, source: SessionSource): SessionAlert | null {
    if (!this.deps.isEnabled() || source !== 'web') return null;
    return { armed: this.armed(sessionId), proposals: this.proposals(sessionId) };
  }

  /** The session's ORBITAL rows, oldest first. */
  log(sessionId: string): AlertLogEntry[] {
    return this.deps.db.select().from(alertLog).where(eq(alertLog.sessionId, sessionId)).orderBy(asc(alertLog.at), asc(alertLog.id)).all()
      .map((r) => ({
        id: r.id, sessionId: r.sessionId, at: r.at, kind: r.kind, text: r.text,
        moments: r.moments.map(parseMomentKey).filter((m): m is AlertMoment => m !== null),
        ...(r.kind === 'rang' ? { reason: r.detail as unknown as AlertReason } : { cause: (r.detail as { cause?: AlertDropCause }).cause }),
      }));
  }

  // ── Checking a moment against the session ─────────────────────────────

  /** Why this moment cannot be armed on the session now, or null when it can. */
  private refusal(sessionId: string, moment: AlertMoment): { status: number; error: string } | null {
    if (moment.kind === 'stop') return null;
    const h = this.deps.harness.get(sessionId);
    if (!h) return { status: 409, error: 'no_checklist' };
    if (moment.kind === 'checklist') return checklistDone(h) ? { status: 409, error: 'checklist_done' } : null;
    const i = h.steps.findIndex((s) => s.id === moment.stepId);
    if (i === -1) return { status: 404, error: 'unknown_step' };
    return ticked(h.state[i]?.status) ? { status: 409, error: 'step_done' } : null;
  }

  /** Whether the session can carry a bell at all: Labs on, known, Orbital's. */
  private eligible(sessionId: string): AlertResult<AlertSessionFacts> {
    if (!this.deps.isEnabled()) return { ok: false, status: 403, error: 'armed_alerts_disabled' };
    const facts = this.deps.session(sessionId);
    if (!facts) return { ok: false, status: 404, error: 'not found' };
    if (facts.source !== 'web') return { ok: false, status: 409, error: 'not_an_orbital_session' };
    return { ok: true, value: facts };
  }

  // ── The user's routes ─────────────────────────────────────────────────

  /** The route's read: the same as `alertOf`, refused where a bell is not offered. */
  read(sessionId: string): AlertResult<SessionAlert> {
    const ok = this.eligible(sessionId);
    if (!ok.ok) return ok;
    return { ok: true, value: { armed: this.armed(sessionId), proposals: this.proposals(sessionId) } };
  }

  /**
   * The user's bell: the whole armed set, replacing what was armed (empty
   * clears it). A moment already armed keeps when it was armed. A moment
   * that leaves the set cancels the allowed proposal that armed it.
   */
  arm(sessionId: string, moments: readonly AlertMoment[]): AlertResult<SessionAlert> {
    const ok = this.eligible(sessionId);
    if (!ok.ok) return ok;
    const before = new Map(this.armedRows(sessionId).map((r) => [r.momentKey, r.armedAt]));
    const wanted = sortMoments(moments);
    for (const moment of wanted) {
      // A moment already armed stays, even if it could not be armed afresh now.
      if (before.has(momentKey(moment))) continue;
      const refused = this.refusal(sessionId, moment);
      if (refused) return { ok: false, ...refused };
    }
    const keys = new Set(wanted.map(momentKey));
    const at = this.now();
    const { db } = this.deps;
    db.transaction((tx) => {
      tx.delete(armedAlerts).where(eq(armedAlerts.sessionId, sessionId)).run();
      if (keys.size > 0) {
        tx.insert(armedAlerts).values([...keys].map((key) => ({ sessionId, momentKey: key, armedAt: before.get(key) ?? at }))).run();
      }
    });
    const gone = [...before.keys()].filter((key) => !keys.has(key));
    this.settleProposals(sessionId, gone, 'cancelled', at);
    this.changed(sessionId);
    return { ok: true, value: { armed: this.armed(sessionId), proposals: this.proposals(sessionId) } };
  }

  /**
   * The steps the user left lit when launching a session on a marked
   * template (spec § 1, "In a saved template"). The harness is attached under
   * the launch id before the session exists — a worktree's session starts
   * only when its setup is done — so this asks for no session, only for the
   * checklist. Unknown and already ticked steps are left out. The launch
   * route calls it for the user's own request, never for an agent's.
   */
  armAtLaunch(sessionId: string, stepIds: readonly string[]): void {
    if (!this.deps.isEnabled()) return;
    const h = this.deps.harness.get(sessionId);
    if (!h) return;
    const keys = new Set<string>();
    for (const stepId of stepIds) {
      const moment: AlertMoment = { kind: 'step', stepId };
      if (!this.refusal(sessionId, moment)) keys.add(momentKey(moment));
    }
    if (keys.size === 0) return;
    const at = this.now();
    this.deps.db.insert(armedAlerts)
      .values([...keys].map((key) => ({ sessionId, momentKey: key, armedAt: at })))
      .onConflictDoNothing()
      .run();
  }

  /**
   * Until `recover` is called nothing rings: the server calls this at start
   * and `recover` once a window is listening, so a moment that came while
   * it was down, or while it was starting, is heard and not only logged.
   */
  holdUntilRecovered(): void {
    this.live = false;
  }

  /** A launch that never became a session: what it armed goes, without a row. */
  forgetLaunch(sessionId: string): void {
    this.deps.db.delete(armedAlerts).where(eq(armedAlerts.sessionId, sessionId)).run();
  }

  /**
   * The user's Allow: the proposal's moment joins what is armed, nothing is
   * removed. A moment that already came folds the proposal to `late` and
   * arms nothing.
   */
  allow(sessionId: string, proposalId: string): AlertResult<{ proposal: AlertProposal; alert: SessionAlert }> {
    const ok = this.eligible(sessionId);
    if (!ok.ok) return ok;
    const row = this.proposalRow(sessionId, proposalId);
    if (!row) return { ok: false, status: 404, error: 'not found' };
    if (row.state !== 'pending') return { ok: false, status: 409, error: 'not_pending' };
    const moment = parseMomentKey(row.momentKey);
    if (!moment) return { ok: false, status: 404, error: 'not found' };
    const at = this.now();
    const late = this.came(sessionId, moment, ok.value);
    this.deps.db.update(alertProposals).set({ state: late ? 'late' : 'allowed', answeredAt: at })
      .where(eq(alertProposals.id, proposalId)).run();
    if (!late) {
      this.deps.db.insert(armedAlerts).values({ sessionId, momentKey: row.momentKey, armedAt: at }).onConflictDoNothing().run();
    }
    this.changed(sessionId);
    const proposal = toProposal(this.proposalRow(sessionId, proposalId)!)!;
    return { ok: true, value: { proposal, alert: { armed: this.armed(sessionId), proposals: this.proposals(sessionId) } } };
  }

  /** The user's No: the proposal is inert. */
  decline(sessionId: string, proposalId: string): AlertResult<{ proposal: AlertProposal }> {
    const ok = this.eligible(sessionId);
    if (!ok.ok) return ok;
    const row = this.proposalRow(sessionId, proposalId);
    if (!row) return { ok: false, status: 404, error: 'not found' };
    if (row.state !== 'pending') return { ok: false, status: 409, error: 'not_pending' };
    this.deps.db.update(alertProposals).set({ state: 'declined', answeredAt: this.now() }).where(eq(alertProposals.id, proposalId)).run();
    this.changed(sessionId);
    return { ok: true, value: { proposal: toProposal(this.proposalRow(sessionId, proposalId)!)! } };
  }

  /**
   * Whether a proposed moment has already come by the time the user answers:
   * the turn it was proposed in is over, the step ticked or gone, the
   * checklist done or gone.
   */
  private came(sessionId: string, moment: AlertMoment, facts: AlertSessionFacts): boolean {
    if (moment.kind === 'stop') return facts.status !== 'working';
    return this.refusal(sessionId, moment) !== null;
  }

  private proposalRow(sessionId: string, proposalId: string): ProposalRow | undefined {
    return this.deps.db.select().from(alertProposals)
      .where(and(eq(alertProposals.id, proposalId), eq(alertProposals.sessionId, sessionId))).get();
  }

  /** Allowed proposals of these moments whose outcome is still open: they rang, or were cancelled. */
  private settleProposals(sessionId: string, keys: readonly string[], outcome: 'rang' | 'cancelled', at: number): void {
    if (keys.length === 0) return;
    this.deps.db.update(alertProposals).set({ outcome, outcomeAt: at })
      .where(and(
        eq(alertProposals.sessionId, sessionId), eq(alertProposals.state, 'allowed'),
        inArray(alertProposals.momentKey, [...keys]), isNull(alertProposals.outcome),
      ))
      .run();
  }

  /**
   * Labs off (spec § 11): every armed set is cleared, without ringing and
   * without a row — everything about the feature is hidden now. Proposals
   * stay as they were.
   */
  settingsChanged(): void {
    if (this.deps.isEnabled()) return;
    const sessions = [...new Set(this.deps.db.select({ id: armedAlerts.sessionId }).from(armedAlerts).all().map((r) => r.id))];
    if (sessions.length === 0) return;
    const at = this.now();
    for (const sessionId of sessions) {
      this.settleProposals(sessionId, this.armedRows(sessionId).map((r) => r.momentKey), 'cancelled', at);
    }
    this.deps.db.delete(armedAlerts).run();
    for (const sessionId of sessions) this.changed(sessionId);
  }

  // ── The agent's proposal ──────────────────────────────────────────────

  /**
   * `propose_alert`: shows the user a card for one moment. Refused for a
   * moment it cannot be (a step not in the checklist, one already ticked)
   * and for a moment the session already proposed once. A newer proposal
   * supersedes a pending older one. Answers what the agent reads.
   */
  propose(sessionId: string, moment: AlertMoment, reason: string): { ok: boolean; text: string } {
    if (!this.deps.isEnabled()) return { ok: false, text: DISABLED_REFUSAL };
    const trimmed = reason.trim();
    if (trimmed === '') return { ok: false, text: 'A proposal needs a short reason. Nothing was shown.' };
    if (trimmed.length > ALERT_REASON_MAX) {
      return { ok: false, text: `The reason is at most ${ALERT_REASON_MAX} characters. Nothing was shown.` };
    }
    const refused = this.refusal(sessionId, moment);
    if (refused) {
      const why: Record<string, string> = {
        no_checklist: 'This session follows no harness checklist.',
        checklist_done: 'Every step of the checklist is already done.',
        unknown_step: 'The checklist has no step with that id.',
        step_done: 'That step is already ticked.',
      };
      return { ok: false, text: `${why[refused.error] ?? refused.error} Nothing was shown.` };
    }
    const key = momentKey(moment);
    const earlier = this.deps.db.select({ id: alertProposals.id }).from(alertProposals)
      .where(and(eq(alertProposals.sessionId, sessionId), eq(alertProposals.momentKey, key))).get();
    if (earlier) return { ok: false, text: 'You already proposed an alert for this moment in this session. It is not shown again.' };
    const at = this.now();
    const id = randomBytes(6).toString('base64url');
    this.deps.db.transaction((tx) => {
      tx.update(alertProposals).set({ state: 'superseded', answeredAt: at })
        .where(and(eq(alertProposals.sessionId, sessionId), eq(alertProposals.state, 'pending'))).run();
      tx.insert(alertProposals).values({ id, sessionId, momentKey: key, reason: trimmed, state: 'pending', createdAt: at }).run();
    });
    this.changed(sessionId);
    return { ok: true, text: proposalResultText(id) };
  }

  /**
   * What a starting session gets while the Labs switch is on: the proposal
   * tool, without a card, refused to subagents. Nothing while it is off.
   */
  sessionTools(sessionId: string): SessionTools | undefined {
    if (!this.deps.isEnabled()) return undefined;
    return {
      tools: [
        tool(
          PROPOSE_ALERT_TOOL_NAME,
          'Propose that Orbital alerts the user with a sound when this session reaches one moment: when it stops working ' +
            '(`stop`), when a step of its harness checklist is ticked (`step`, with `step_id`), or when the whole checklist is ' +
            'done (`checklist`). Only the user can arm it: they see a card with your reason, Allow and No. You are told only ' +
            'that it was shown, never their answer. Propose one only before a long stretch of work the user will not watch, ' +
            'and never twice for the same moment in this session.',
          {
            moment: z.enum(['stop', 'step', 'checklist']),
            step_id: z.string().optional().describe('For `step`: the id of the checklist step.'),
            reason: z.string().describe(`Why the user may want to be called then, in one short sentence (at most ${ALERT_REASON_MAX} characters).`),
          },
          (args) => {
            const moment: AlertMoment | null = args.moment === 'step'
              ? (args.step_id?.trim() ? { kind: 'step', stepId: args.step_id.trim() } : null)
              : { kind: args.moment };
            const answer = moment
              ? this.propose(sessionId, moment, args.reason)
              : { ok: false, text: 'A `step` moment needs `step_id`. Nothing was shown.' };
            return Promise.resolve(textAnswer(answer));
          },
          { asks: false, alwaysLoad: true, beforeCall: refuseSubagents(SUBAGENT_REFUSAL) },
        ),
      ],
    };
  }

  // ── When a moment comes ───────────────────────────────────────────────

  /**
   * One frame of the `sessions` or `errors` topic, as the hub publishes it.
   * A session that stopped working reaches `stopped` through the notifier,
   * once it settled; a session that ended any other way — the user ended it
   * from a quiet state — drops what it still had armed, without ringing.
   */
  feed(frame: Record<string, unknown>): void {
    if (frame.topic !== 'sessions' && frame.topic !== 'errors') return;
    // Labs off: nothing can be armed, so nothing is followed. What was
    // followed is let go, and turning it on starts as a server start does.
    if (!this.deps.isEnabled()) {
      if (this.lastStatus.size > 0) {
        this.lastStatus.clear();
        this.stoppedAt.clear();
        this.notifier.reset();
      }
      return;
    }
    this.notifier.onEvent(frame);
    if (frame.topic !== 'sessions') return;
    if (frame.event === 'remove' && typeof frame.sessionId === 'string') {
      this.lastStatus.delete(frame.sessionId);
      this.stoppedAt.delete(frame.sessionId);
      return;
    }
    const session = frame.event === 'upsert' ? (frame.session as Record<string, unknown> | undefined) : undefined;
    const id = frame.event === 'status' ? frame.sessionId : session?.id;
    const status = frame.event === 'status' ? frame.status : session?.status;
    if (typeof id !== 'string' || typeof status !== 'string') return;
    const before = this.lastStatus.get(id);
    this.lastStatus.set(id, status);
    if (before === 'working' && status !== 'working') this.stoppedAt.set(id, this.now());
    // Only a session seen ending: one that already was ended when it was
    // armed (to be continued) keeps what the user just armed.
    if (status === 'ended' && before !== undefined && before !== 'ended') this.endedQuietly(id);
  }

  /** Nobody could be told of a moment, or see that it is gone: it stays armed, and `recover` finds what came. */
  private isHeld(sessionId: string): boolean {
    return !this.live || this.deps.isHidden?.(sessionId) === true;
  }

  private endedQuietly(sessionId: string): void {
    if (this.deps.isHidden?.(sessionId)) return;
    const keys = this.armedRows(sessionId).map((r) => r.momentKey);
    if (keys.length === 0) return;
    this.drop(sessionId, keys, 'session_ended');
  }

  /**
   * A session the user took on in a terminal has no bell (spec § 9), so
   * nothing could show or cancel what was armed while Orbital ran it: it is
   * dropped with a row instead of ringing. A launch that is not a session
   * yet (no facts) is Orbital's own.
   */
  private leftOrbital(sessionId: string, keys: readonly string[]): boolean {
    const facts = this.deps.session(sessionId);
    if (!facts || facts.source === 'web') return false;
    this.drop(sessionId, keys, 'left_orbital');
    return true;
  }

  /** A turn handed back (the notifier's report, settled): stopping rings; ended or failed gives up the rest. */
  private stopped(n: SessionNotification): void {
    const sessionId = n.sessionId;
    if (!sessionId || !this.deps.isEnabled()) return;
    const keys = this.armedRows(sessionId).map((r) => r.momentKey);
    if (keys.length === 0) return;
    if (this.isHeld(sessionId)) return;
    if (this.leftOrbital(sessionId, keys)) return;
    const stop: AlertStopKind = n.kind;
    if (stop === 'ended' || stop === 'failed') {
      const waiting = keys.filter((k) => k !== 'stop');
      if (waiting.length > 0) {
        this.fire(sessionId, keys, { kind: 'gave_up', how: stop, beforeStep: this.firstWaitingStep(sessionId, waiting) });
        return;
      }
    }
    // Armed after this turn had already handed back, while its report was
    // still settling: "stops working" then means the next turn (spec § 2).
    const armedAt = this.armedRows(sessionId).find((r) => r.momentKey === 'stop')?.armedAt;
    const handedBack = this.stoppedAt.get(sessionId);
    if (armedAt !== undefined && handedBack !== undefined && armedAt > handedBack) return;
    if (keys.includes('stop')) this.fire(sessionId, ['stop'], { kind: 'stop', stop });
  }

  /** The 1-based number of the first armed step not reached, or null when only the checklist was waiting. */
  private firstWaitingStep(sessionId: string, keys: readonly string[]): number | null {
    const h = this.deps.harness.get(sessionId);
    if (!h) return null;
    const numbers = stepNumbersOf(h.steps);
    const steps = keys.map(parseMomentKey)
      .map((m) => (m?.kind === 'step' ? numbers.numberOf(m.stepId) : null))
      .filter((n): n is number => n !== null);
    return steps.length > 0 ? Math.min(...steps) : null;
  }

  /**
   * Every change the harness publishes: armed steps that read ticked ring,
   * with the checklist when it is done — one ring for what came together.
   * A step no longer in the checklist, and a checklist that left the
   * session, drop their moments without ringing (spec § 5, § 7).
   */
  harnessChanged(sessionId: string, h: SessionHarness | null): void {
    if (!this.deps.isEnabled()) return;
    const keys = this.armedRows(sessionId).map((r) => r.momentKey);
    const waiting = keys.filter((k) => k !== 'stop');
    if (waiting.length === 0 || this.isHeld(sessionId)) return;
    if (this.leftOrbital(sessionId, keys)) return;
    if (!h) {
      this.drop(sessionId, waiting, 'checklist_removed', this.deps.harness.removed(sessionId) ?? undefined);
      return;
    }
    const ids = new Set(h.steps.map((s) => s.id));
    const gone = waiting.filter((k) => k.startsWith('step:') && !ids.has(k.slice('step:'.length)));
    if (gone.length > 0) this.drop(sessionId, gone, 'step_removed');
    this.reached(sessionId, h, waiting.filter((k) => !gone.includes(k)));
  }

  /** The armed step and checklist moments among `keys` that the harness says came, rung once together. */
  private reached(sessionId: string, h: SessionHarness, keys: readonly string[]): boolean {
    const numbers = stepNumbersOf(h.steps);
    const came: { key: string; step: number | null }[] = [];
    for (const key of keys) {
      const moment = parseMomentKey(key);
      if (moment?.kind === 'step') {
        const i = h.steps.findIndex((s) => s.id === moment.stepId);
        if (i !== -1 && ticked(h.state[i]?.status)) came.push({ key, step: i + 1 });
      } else if (moment?.kind === 'checklist' && checklistDone(h)) {
        came.push({ key, step: null });
      }
    }
    if (came.length === 0) return false;
    const reason: AlertReason = came.some((c) => c.step === null)
      ? { kind: 'checklist', total: numbers.total }
      : { kind: 'step', step: Math.max(...came.map((c) => c.step ?? 0)), total: numbers.total };
    this.fire(sessionId, came.map((c) => c.key), reason);
    return true;
  }

  /**
   * At start (spec § Persistence): a moment that came while the server was
   * down rings now, if the session is found in the state it waited for — a
   * step ticked, the checklist done, a session no longer working whose
   * transcript moved after it was armed. A checklist gone drops its moments.
   */
  recover(): void {
    this.live = true;
    this.catchUp(() => true, 'away');
  }

  /**
   * Sessions that were hidden are shown: what came on them meanwhile rings
   * now. They ran on under this server, so one that does not work is known to
   * wait for the user.
   */
  shownAgain(isBack: (sessionId: string) => boolean): void {
    if (this.live) this.catchUp(isBack, 'needs_input');
  }

  /** `stopped`: what is said of a session found not working. */
  private catchUp(about: (sessionId: string) => boolean, stopped: AlertStopKind): void {
    if (!this.deps.isEnabled()) return;
    const sessions = [...new Set(this.deps.db.select({ id: armedAlerts.sessionId }).from(armedAlerts).all().map((r) => r.id))];
    for (const sessionId of sessions) {
      if (!about(sessionId) || this.isHeld(sessionId)) continue;
      const rows = this.armedRows(sessionId);
      if (this.leftOrbital(sessionId, rows.map((r) => r.momentKey))) continue;
      const waiting = rows.map((r) => r.momentKey).filter((k) => k !== 'stop');
      if (waiting.length > 0) {
        const h = this.deps.harness.get(sessionId);
        if (!h) this.drop(sessionId, waiting, 'checklist_removed', this.deps.harness.removed(sessionId) ?? undefined);
        else this.harnessChanged(sessionId, h);
      }
      const stop = rows.find((r) => r.momentKey === 'stop');
      const facts = this.deps.session(sessionId);
      if (stop && facts && facts.status !== 'working' && facts.lastAt !== null && facts.lastAt > stop.armedAt) {
        // Of one that stopped while the server was down nothing here can tell whether it was done or cut off by the shutdown.
        this.fire(sessionId, ['stop'], { kind: 'stop', stop: facts.status === 'ended' ? 'ended' : stopped });
      }
    }
  }

  /**
   * Rings once for `keys`: the moments leave the set (only those still
   * armed — a moment rings once), the row is written, and the ring goes to
   * every client and every `onFired` listener.
   */
  private fire(sessionId: string, keys: readonly string[], reason: AlertReason): void {
    const removed = this.take(sessionId, keys);
    if (removed.length === 0) return;
    const at = this.now();
    const name = this.deps.session(sessionId)?.name ?? 'Session';
    const { body, row } = alertTexts(reason);
    const moments = removed.map(parseMomentKey).filter((m): m is AlertMoment => m !== null);
    const entry = this.writeLog(sessionId, { at, kind: 'rang', text: row, moments: removed, detail: reason });
    this.settleProposals(sessionId, removed, 'rang', at);
    const alert: FiredAlert = {
      id: `${sessionId}:${entry.id}`, sessionId, sessionName: name, reason, title: name, body, row, at, moments,
    };
    this.deps.publishFired(alert);
    for (const listener of this.listeners) {
      try {
        listener(alert);
      } catch (err) {
        console.warn(`[alerts] a listener failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    this.deps.publishRow(sessionId, alertRowMessage(entry));
    this.changed(sessionId);
  }

  /** Moments leave the set without ringing, with one row saying so. */
  private drop(sessionId: string, keys: readonly string[], cause: AlertDropCause, numbered?: SessionHarness): void {
    const removed = this.take(sessionId, keys);
    if (removed.length === 0) return;
    const at = this.now();
    const moments = removed.map(parseMomentKey).filter((m): m is AlertMoment => m !== null);
    const h = numbered ?? this.deps.harness.get(sessionId) ?? this.deps.harness.removed(sessionId);
    const steps: StepNumbers | undefined = h ? stepNumbersOf(h.steps) : undefined;
    const entry = this.writeLog(sessionId, {
      at, kind: 'dropped', text: droppedRowText(cause, moments, cause === 'step_removed' ? undefined : steps), moments: removed, detail: { cause },
    });
    this.settleProposals(sessionId, removed, 'cancelled', at);
    this.deps.publishRow(sessionId, alertRowMessage(entry));
    this.changed(sessionId);
  }

  /** Deletes these armed moments of the session; answers the keys that were armed. */
  private take(sessionId: string, keys: readonly string[]): string[] {
    if (keys.length === 0) return [];
    return this.deps.db.delete(armedAlerts)
      .where(and(eq(armedAlerts.sessionId, sessionId), inArray(armedAlerts.momentKey, [...keys])))
      .returning({ key: armedAlerts.momentKey })
      .all()
      .map((r) => r.key);
  }

  private writeLog(
    sessionId: string,
    row: { at: number; kind: 'rang' | 'dropped'; text: string; moments: string[]; detail: Record<string, unknown> },
  ): AlertLogEntry {
    const inserted = this.deps.db.insert(alertLog).values({ sessionId, ...row }).returning().get();
    const moments = row.moments.map(parseMomentKey).filter((m): m is AlertMoment => m !== null);
    return {
      id: inserted.id, sessionId, at: row.at, kind: row.kind, text: row.text, moments,
      ...(row.kind === 'rang' ? { reason: row.detail as unknown as AlertReason } : { cause: row.detail.cause as AlertDropCause }),
    };
  }

  /** Tells `onChange`; a throw there must not undo or repeat a ring. */
  private changed(sessionId: string): void {
    try {
      this.deps.onChange(sessionId);
    } catch (err) {
      console.warn(`[alerts] publishing a change failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
