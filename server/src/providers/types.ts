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
