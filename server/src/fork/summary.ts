/**
 * The handoff a session's own context writes (spec
 * 2026-11-29-fork-and-handoff-design § Handoff): its transcript resumed as a
 * fork that is never written to disk, asked once, without tools. The
 * original is not interrupted and its transcript gains nothing.
 */

import { askOnce } from '../harness/ask.js';
import type { AskProvider } from '../providers/ownQuestions.js';
import type { TitleQueryFn } from '../titler/titler.js';

/** How long the handoff may take; the channel waits `FORK_REQUEST_TIMEOUT_MS`, a minute longer. */
export const HANDOFF_TIMEOUT_MS = 4 * 60_000;

export type HandoffOutcome = { ok: true; text: string } | { ok: false; error: string };

export async function writeHandoff(
  queryFn: TitleQueryFn,
  opts: {
    sessionId: string; cwd: string; instructions: string; model?: string | null;
    claudeExecutablePath?: string | null; env?: Record<string, string>;
    timeoutMs?: number;
    /** The session's own provider, where that is not Claude. */
    own?: AskProvider | null;
  },
): Promise<HandoffOutcome> {
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), opts.timeoutMs ?? HANDOFF_TIMEOUT_MS);
  try {
    const model = opts.model ? { model: opts.model } : {};
    const text = opts.own
      ? await opts.own({ prompt: opts.instructions, ofConversation: true, cwd: opts.cwd, ...model, signal: abortController.signal })
      : await askOnce(queryFn, opts.instructions, {
        resume: { sessionId: opts.sessionId, cwd: opts.cwd },
        ...model,
        claudeExecutablePath: opts.claudeExecutablePath, env: opts.env, abortController,
      });
    if (abortController.signal.aborted) return { ok: false, error: 'writing the handoff took too long' };
    return text ? { ok: true, text } : { ok: false, error: 'the handoff came back empty' };
  } catch (err) {
    if (abortController.signal.aborted) return { ok: false, error: 'writing the handoff took too long' };
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
  }
}
