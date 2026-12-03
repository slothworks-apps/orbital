/**
 * Fork and handoff (spec 2026-11-29-fork-and-handoff-design): what the Mac,
 * the web app and the phone agree on.
 */

export type ForkMode = 'fork' | 'handoff';

/** Labs → Fork and handoff; shared across the group. */
export const FORK_ENABLED_KEY = 'fork_enabled';
/** The fork's first message before the note; empty, the built-in text. */
export const FORK_INSTRUCTIONS_KEY = 'fork_instructions';
/** What a session is asked to write for its successor; empty, the built-in text. */
export const HANDOFF_INSTRUCTIONS_KEY = 'handoff_instructions';

/** A member's hello names it when it takes a fork's transcript (`POST /api/sessions/fork-in`). */
export const FORK_IN_CAPABILITY = 'fork-in';
