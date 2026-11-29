/**
 * The handoff a session's own context writes (spec
 * 2026-11-29-fork-and-handoff-design § Handoff): its transcript resumed as a
 * fork that is never written to disk, asked once, without tools. The
 * original is not interrupted and its transcript gains nothing.
 */

import type { TitleQueryFn } from '../titler/titler.js';

export type HandoffOutcome = { ok: true; text: string } | { ok: false; error: string };

export async function writeHandoff(
  queryFn: TitleQueryFn,
  opts: {
    sessionId: string; cwd: string; instructions: string; model?: string | null;
    claudeExecutablePath?: string | null; env?: Record<string, string>;
  },
): Promise<HandoffOutcome> {
  const parts: string[] = [];
  const options: Record<string, unknown> = {
    cwd: opts.cwd,
    resume: opts.sessionId,
    forkSession: true,
    // No transcript, so no planet and nothing for the watcher to index (adr ephemeral-title-queries).
    persistSession: false,
    maxTurns: 1,
    allowedTools: [],
    // The session's hooks and repo settings are the session's, not this reader's.
    settingSources: [],
  };
  if (opts.model) options.model = opts.model;
  if (opts.claudeExecutablePath) options.pathToClaudeCodeExecutable = opts.claudeExecutablePath;
  if (opts.env) options.env = opts.env;
  let failed: string | null = null;
  let ended = false;
  for await (const message of queryFn({ prompt: opts.instructions, options })) {
    if (message?.type === 'assistant') {
      const content = message.message?.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text);
        }
      }
    } else if (message?.type === 'result') {
      ended = true;
      if (message.is_error || message.subtype !== 'success') {
        failed = typeof message.result === 'string' && message.result ? message.result : String(message.subtype ?? 'error');
      }
      break;
    }
  }
  const text = parts.join('').trim();
  // A turn cut short by a tool it tried still leaves what it wrote before it.
  if (text) return { ok: true, text };
  if (!ended) return { ok: false, error: 'the handoff query ended before its result' };
  return { ok: false, error: failed ?? 'the handoff came back empty' };
}
