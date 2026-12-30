import { contextReportFromControl } from '../../transcript/notices.js';
import type { TakenContextReport } from '../types.js';
import type { SdkQuery } from './sdk.js';

/**
 * How long a turn's end waits for the CLI to say how full the window is
 * before falling back to the turn's last API call. Short on purpose: the
 * request is answered by an idle CLI in milliseconds, and the thing it is
 * holding up — every subsequent message of the session — matters more than
 * the small accuracy it buys.
 */
const CONTEXT_USAGE_TIMEOUT_MS = 2_000;

/** At most this much of an unreadable answer goes into the error log. */
const UNREADABLE_ANSWER_CHARS = 4_000;

/**
 * Asks one live query for the full context breakdown, bounded by `timeoutMs`.
 * The control request rides the stdio channel `pump()` drains, so nothing is
 * published and nothing reaches the transcript: this is a question, not a
 * `/context` turn. A late answer past the deadline is dropped.
 */
export async function askContextReport(
  generator: { getContextUsage?: (opts?: { detail?: 'summary' | 'full' }) => Promise<unknown> },
  timeoutMs: number,
): Promise<TakenContextReport> {
  const ask = generator.getContextUsage;
  if (!ask) return { error: 'unsupported' };
  const TIMED_OUT = Symbol('timeout');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const answer = await Promise.race([
      ask.call(generator, { detail: 'full' }),
      new Promise<typeof TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(TIMED_OUT), timeoutMs);
        timer.unref?.();
      }),
    ]);
    if (answer === TIMED_OUT) return { error: 'timeout' };
    const report = contextReportFromControl(answer);
    if (report) return { report };
    // The control answer's shape is the CLI's and undocumented: one this
    // reader no longer understands is a format break, kept for reading.
    let shown: string;
    try {
      shown = JSON.stringify(answer) ?? String(answer);
    } catch {
      shown = String(answer);
    }
    return {
      error: 'failed',
      message: 'The CLI answered the context report request with nothing readable',
      detail: shown.slice(0, UNREADABLE_ANSWER_CHARS),
    };
  } catch (err) {
    return {
      error: 'failed',
      message: `The CLI refused the context report request: ${err instanceof Error ? err.message : String(err)}`,
      detail: err instanceof Error ? (err.stack ?? null) : null,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * How many tokens of the context window ONE API call's `usage` accounts for,
 * or `null` when it carries no usage worth reading.
 *
 * All four fields, cache reads included — a cached-in token sits in the
 * window like any other — which for a single call is exactly the prompt it
 * carried plus what it wrote back, and so the size of the conversation at
 * the moment it ran.
 *
 * ONE call. This must never be handed the `usage` off a `result` message:
 * that field is the turn's total across every request the turn made, so a
 * turn with N tool round-trips counts the whole conversation N times over.
 * That is how a 222k session came to read 1513.6k — see
 * `docs/fixes/context-arc-summed-the-whole-turn.md`.
 *
 * `null` rather than `0` when nothing numeric is there: a message that says
 * nothing about usage is an unmeasured call, not a session whose context is
 * empty, and only the first of those may be allowed to erase a real reading.
 */
export function contextUsedFromAssistantUsage(usage: unknown): number | null {
  if (!usage || typeof usage !== 'object') return null;
  const u = usage as Record<string, unknown>;
  const keys = [
    'input_tokens',
    'cache_read_input_tokens',
    'cache_creation_input_tokens',
    'output_tokens',
  ] as const;
  let total = 0;
  let sawOne = false;
  for (const key of keys) {
    const value = u[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    sawOne = true;
    total += value;
  }
  return sawOne ? total : null;
}

/**
 * What the CLI itself says is in the window right now, from its answer to the
 * `get_context_usage` control request, or `null` when it did not answer with
 * a usable total.
 *
 * The best available reading, and the only one that is a *measurement* rather
 * than an inference: `totalTokens` counts what is queued for the next
 * request — the system prompt, tool schemas, memory files and messages —
 * which is the question the arc asks. Everything else here reconstructs that
 * from what the last request happened to be billed.
 *
 * The field is `totalTokens` on the flat `SDKControlGetContextUsageResponse`
 * the method returns — NOT the snake_case `context_usage.total_tokens` that
 * a `/context` slash-command result carries beside its text. Two shapes for
 * the same measurement; this is the one on this call's answer.
 *
 * Read as the SDK reports it, unclamped: a session past its window reads as
 * past it, and only the bar clamps (adr: `context-usage-has-one-source`).
 */
export function contextUsedFromContextUsage(response: unknown): number | null {
  if (!response || typeof response !== 'object') return null;
  const total = (response as { totalTokens?: unknown }).totalTokens;
  return typeof total === 'number' && Number.isFinite(total) ? total : null;
}

/**
 * The window the CLI compacts against, from the same answer: the model's
 * own, or the smaller one a setting or the CLI's default put in its place.
 * The CLI learns its default a few seconds after it starts, so a quick first
 * turn may still be answered with the model's window; the next one corrects it.
 */
export function compactWindowFromContextUsage(response: unknown): number | null {
  if (!response || typeof response !== 'object') return null;
  const window = (response as { rawMaxTokens?: unknown }).rawMaxTokens;
  return typeof window === 'number' && Number.isFinite(window) && window > 0 ? window : null;
}

/**
 * How full a session's window is at the end of a turn, `tokens` null when
 * nothing could measure it, and the window it compacts against, null when
 * the CLI did not say.
 *
 * Two sources, best first:
 *
 * 1. `get_context_usage`, where the CLI counts what it will send next —
 *    system prompt, tool schemas, memory files, messages — and answers
 *    with the total. A measurement, and the same number `/context` prints.
 * 2. `lastCall`, the turn's last main-loop API call, reconstructed from its
 *    billed `usage`. One request behind the truth (it misses whatever the
 *    turn's final assistant message added), and blind to anything the CLI
 *    would trim before the next send, but close and always available.
 *
 * The control request is bounded rather than simply awaited: it travels the
 * same stdio channel the session's stream is drained from, and a CLI that
 * never answers it — an old one, a wedged one — would otherwise stall the
 * session's whole message stream behind a number that is decoration. Past the
 * deadline the fallback answers and the late reply, if it ever comes, is
 * dropped.
 */
export async function measureContextUsed(
  query: SdkQuery, lastCall: number | null,
): Promise<{ tokens: number | null; compactWindow: number | null }> {
  const fallback = { tokens: lastCall, compactWindow: null };
  const ask = query.getContextUsage;
  if (!ask) return fallback;
  try {
    const answer = await Promise.race([
      ask.call(query, { detail: 'summary' }),
      new Promise((resolve) => setTimeout(() => resolve(null), CONTEXT_USAGE_TIMEOUT_MS).unref?.()),
    ]);
    return { tokens: contextUsedFromContextUsage(answer) ?? lastCall, compactWindow: compactWindowFromContextUsage(answer) };
  } catch {
    // A CLI too old for the control request answers by refusing it. Not
    // worth a log line every turn — the fallback is a good number.
    return fallback;
  }
}
