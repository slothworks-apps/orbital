/**
 * The words of a fork and a handoff (spec 2026-11-29-fork-and-handoff-design):
 * the built-in instructions, which a setting replaces, and the first message
 * each new session is sent.
 */

export const FORK_ENABLED_KEY = 'fork_enabled';
export const FORK_INSTRUCTIONS_KEY = 'fork_instructions';
export const HANDOFF_INSTRUCTIONS_KEY = 'handoff_instructions';

/** The longest note, summary or instructions text a request may carry. */
export const FORK_TEXT_MAX_CHARS = 20_000;

export const DEFAULT_FORK_INSTRUCTIONS =
  'This session is a fork: a copy of the conversation above, started as a new session. '
  + 'The original session is still running on its own, so do not assume its later work is done, '
  + 'and do not undo or redo what it may be doing in the same files. '
  + 'Take this conversation on from here in the direction the note below gives. '
  + 'Without a note, confirm in one line that you are the fork and wait for the next message.';

export const DEFAULT_HANDOFF_INSTRUCTIONS =
  'Write a handoff for a new session that will continue this work with none of this conversation. '
  + 'Cover: the goal and why it matters; what is done; what is in progress and its exact state; '
  + 'what is left, in order; decisions made and approaches ruled out, with the reason; '
  + 'the files, commands, branches and links that matter; anything that surprised you. '
  + 'Be concrete and complete, but leave out what the new session can read from the code itself. '
  + 'Answer with the handoff only, in markdown, without calling any tool.';

/** A setting's text, or the default when it is empty. */
export function instructionsOf(custom: string | null | undefined, fallback: string): string {
  const text = custom?.trim();
  return text ? text : fallback;
}

/** What the new session is told when it starts on another machine than the original. */
const ELSEWHERE =
  'You now run on another machine than the original session did. Its files may differ from what this '
  + 'conversation describes: uncommitted changes did not come along. Check the working tree before you rely on it.';

function noteBlock(note: string | undefined): string {
  const text = note?.trim();
  return text ? `\n\n## Note\n\n${text}` : '';
}

/** The first message of a fork. */
export function forkPrompt(opts: { instructions: string; note?: string; elsewhere?: boolean }): string {
  return `${opts.instructions}${opts.elsewhere ? `\n\n${ELSEWHERE}` : ''}${noteBlock(opts.note)}`;
}

/** The first message of a handoff's new session. */
export function handoffPrompt(opts: { summary: string; note?: string; elsewhere?: boolean }): string {
  return 'You are taking over work from an earlier session, which has ended. '
    + 'Its handoff is below. Continue the work from where it stops'
    + `${opts.note?.trim() ? ', as the note at the end asks' : ''}.`
    + `${opts.elsewhere ? `\n\n${ELSEWHERE}` : ''}`
    + `\n\n## Handoff\n\n${opts.summary.trim()}${noteBlock(opts.note)}`;
}
