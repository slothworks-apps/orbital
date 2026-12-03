import type { ForkMode } from '@orbital/shared/fork'

export type { ForkMode }

/**
 * What Fork and Hand off say, on the desktop's dialog and the phone's sheet
 * alike (spec 2026-11-29-fork-and-handoff-design § Surfaces).
 */
export const FORK_WORDS: Record<ForkMode, { title: string; body: string; action: string; pending: string; note: string; failed: string }> = {
  fork: {
    title: 'Fork this session?',
    body: 'A new session starts with a copy of the whole conversation, in the same folder, model, mode and tag. This one keeps running.',
    action: 'Fork',
    pending: 'Forking…',
    note: 'What the fork should try instead…',
    failed: 'Failed to fork the session',
  },
  handoff: {
    title: 'Hand this session off?',
    body: 'The session writes a handoff — what it is doing, what is done and what is left. A new session starts from it with a clean context, and this one ends.',
    action: 'Hand off',
    pending: 'Writing the handoff…',
    note: 'What the new session should do next…',
    failed: 'Failed to hand off the session',
  },
}

/** Said when a handoff started its new session but the original could not be ended. */
export const ORIGINAL_NOT_ENDED = 'The new session is running, but this one could not be ended. End it yourself.'
