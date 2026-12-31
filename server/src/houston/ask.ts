/**
 * Houston's one model call: no tools, no settings of a repository, no
 * transcript on disk, and no thinking — a command is a short sentence, and
 * the user waits for it. Unlike `askOnce` it says why there is no answer,
 * since the field tells a used-up limit from a lost login.
 */
import type { HoustonError } from '@orbital/shared/houston';
import { readRateLimitInfo } from '../limits/logic.js';
import type { TitleQueryFn } from '../titler/titler.js';

/** The model the trial settled on (spec § The trial). */
export const HOUSTON_MODEL = 'sonnet';

export type HoustonReply = { text: string } | HoustonError;

export async function askHouston(
  queryFn: TitleQueryFn,
  prompt: string,
  opts: { systemPrompt: string; claudeExecutablePath?: string | null; env?: Record<string, string>; timeoutMs: number; signal?: AbortSignal },
): Promise<HoustonReply> {
  const abortController = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    abortController.abort();
  }, opts.timeoutMs);
  const abort = () => abortController.abort();
  if (opts.signal?.aborted) abort();
  opts.signal?.addEventListener('abort', abort, { once: true });
  const parts: string[] = [];
  /** The reset a rejected limit named; undefined while none was rejected. */
  let limit: number | null | undefined;
  let error: string | null = null;
  let failed = false;
  try {
    const options: Record<string, unknown> = {
      model: HOUSTON_MODEL,
      systemPrompt: opts.systemPrompt,
      maxTurns: 1,
      tools: [],
      allowedTools: [],
      settingSources: [],
      thinking: { type: 'disabled' },
      // A persisted call would show up as a planet (adr ephemeral-title-queries).
      persistSession: false,
      abortController,
    };
    if (opts.claudeExecutablePath) options.pathToClaudeCodeExecutable = opts.claudeExecutablePath;
    if (opts.env) options.env = opts.env;
    for await (const message of queryFn({ prompt, options })) {
      if (message?.type === 'rate_limit_event') {
        const read = readRateLimitInfo(message.rate_limit_info);
        if (read && read !== 'allowed') limit = read.resetsAt;
      } else if (message?.type === 'assistant') {
        if (typeof message.error === 'string') error = message.error;
        const content = message.message?.content;
        if (!Array.isArray(content)) continue;
        for (const block of content) if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text);
      } else if (message?.type === 'result') {
        failed = message.is_error === true;
        break;
      }
    }
  } catch (err) {
    if (timedOut) return { error: 'timeout' };
    // The CLI also throws once it has said why, in the frames before.
    if (error === null && limit === undefined) throw err;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', abort);
  }
  if (timedOut) return { error: 'timeout' };
  if (error === 'rate_limit' || (limit !== undefined && (failed || error !== null))) {
    return { error: 'limit', ...(limit ? { until: limit } : {}) };
  }
  if (error === 'authentication_failed') return { error: 'signed_out' };
  if (error !== null || failed) return { error: 'failed' };
  return { text: parts.join('').trim() };
}
