/**
 * One question, one answer: the harness's model calls (the watcher, the
 * template drafter) go through the titler's one-shot path, without tools or
 * the repository's settings, and without a transcript on disk.
 */

import type { TitleQueryFn } from '../titler/titler.js';

export async function askOnce(
  queryFn: TitleQueryFn,
  prompt: string,
  opts: {
    /** Absent: the CLI's own system prompt, as a resumed conversation had it. */
    systemPrompt?: string;
    /** Absent: the CLI's default model. */
    model?: string;
    claudeExecutablePath?: string | null;
    /**
     * Ask a copy of this session's conversation, never written to disk (the
     * handoff of spec 2026-11-29-fork-and-handoff-design); `cwd` is where it ran.
     */
    resume?: { sessionId: string; cwd: string };
    /** The Claude directory environment to ask under (`claudeDirEnv`); absent, the SDK's default. */
    env?: Record<string, string>;
    /** Ends the call, and the `claude` process with it. */
    abortController?: AbortController;
  },
): Promise<string> {
  const parts: string[] = [];
  const options: Record<string, unknown> = {
    maxTurns: 1,
    allowedTools: [],
    settingSources: [],
    // A persisted call would show up as a planet (adr ephemeral-title-queries).
    persistSession: false,
  };
  if (opts.model) options.model = opts.model;
  if (opts.systemPrompt !== undefined) options.systemPrompt = opts.systemPrompt;
  if (opts.resume) Object.assign(options, { resume: opts.resume.sessionId, forkSession: true, cwd: opts.resume.cwd });
  if (opts.claudeExecutablePath) options.pathToClaudeCodeExecutable = opts.claudeExecutablePath;
  if (opts.env) options.env = opts.env;
  if (opts.abortController) options.abortController = opts.abortController;
  for await (const message of queryFn({ prompt, options })) {
    if (message?.type === 'assistant') {
      const content = message.message?.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text);
        }
      }
    }
    if (message?.type === 'result') break;
  }
  return parts.join('').trim();
}
