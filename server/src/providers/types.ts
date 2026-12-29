import type { LiveHookNotice } from '@orbital/shared/hookNotice';
import type { ContextReport } from '../types.js';

/**
 * What kind of surface a parked decision needs. The `kind` on the envelope the
 * spec left as an extension point (spec
 * 2026-09-23-permission-and-plan-decisions-design); `view` is a generated
 * view that waits on the user (spec 2026-11-18-generated-views-design), parked
 * by its tool, never by `decisionKindFor`.
 */
export type DecisionKind = 'question' | 'permission' | 'plan' | 'view';

/**
 * One row of the session's slash-command list, as the composer's popup needs
 * it — the SDK's `SlashCommand` with the empties dropped, so a command with no
 * argument hint carries no field rather than an empty string the UI would then
 * have to test for. `source` is not here: it is the *route* that attributes
 * one, by matching these names against the filesystem catalog.
 */
export interface SessionCommand {
  name: string;
  description: string;
  argumentHint?: string;
  aliases?: string[];
}

/**
 * The report a live query was asked for from the context read-out, or why
 * there is none (spec 2026-11-19-context-report-dialog-design § Opening it
 * from the context read-out): `not_running` — no live query to ask (ended,
 * asleep, still starting); `unsupported` — a query without the control
 * request; `timeout` — no answer in time; `failed` — the CLI refused, or
 * answered with nothing `contextReportFromControl` could read. A `failed`
 * carries what went wrong, for the error log: the CLI's own words as
 * `message`, and the refusal's stack or the unreadable answer as `detail`.
 * The route's wire answer is `ContextReportAnswer` in `shared/`.
 */
export type TakenContextReport =
  | { report: ContextReport }
  | { error: 'not_running' | 'unsupported' | 'timeout' }
  | { error: 'failed'; message: string; detail: string | null };

/**
 * Something beside the answer itself runs in the session, and may keep its
 * turn open after the answer is finished: a *held turn*. The driver says what
 * runs; what follows from it — the message that waits behind, the hand-over to
 * its turn, the status — is the runner's.
 */
export interface Hold {
  /**
   * It runs after the answer, so the turn's end waits for it and a message
   * sent now waits behind it. False for what runs inside the turn.
   */
  turn: boolean;
  /** The row that names it, or null while it has not run long enough to show. */
  notice: HoldNotice | null;
}

export interface HoldNotice {
  /** The one id every change of the row goes out under. */
  id: string;
  /** What runs, and whether the user can cancel it. The messages waiting are the runner's to add. */
  hook: Omit<LiveHookNotice, 'messagesWaiting' | 'waiting'>;
}

/** Text one loop's message grew by: the row it belongs to and where in the row it starts. */
export interface DriverDelta {
  type: 'delta';
  /** The subagent streaming it, by the id its messages carry; null for the main loop. */
  agent: string | null;
  /** The row's id. The complete message that follows wears it too, and so replaces the streamed row. */
  id: string;
  role: 'assistant' | 'thinking';
  offset: number;
  text: string;
  model?: string;
}

/**
 * Where one loop's streamed message stands: it began, one of its blocks is
 * whole, or nothing more is coming. At each the text held so far goes out.
 */
export interface DriverStream {
  type: 'stream';
  agent: string | null;
  at: 'start' | 'blockEnd' | 'end';
}
