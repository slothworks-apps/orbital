import {
  CLIENT_TOO_OLD, HISTORY_UNAVAILABLE, INVALID_EFFORT, PROVIDER_UNAVAILABLE, STILL_OPEN, UNKNOWN_MODEL, UNSUPPORTED_BY_PROVIDER,
} from '@orbital/shared/providers'
import { isAutoCompactCommand } from '@orbital/shared/autoCompact'
import type { ApiSession } from './types'

/** `/autocompact`, which Orbital answers with a setting (spec 2026-12-30-auto-compact-window-design). */
export const AUTO_COMPACT_COMMAND_LINE = '/autocompact works only in the Claude CLI.'
/** The same in a session's hint row, while it is typed. */
export const AUTO_COMPACT_COMMAND_NOTE = 'Claude CLI only — not sent'

/**
 * Whether `text` is `/autocompact` in a session whose device has the setting
 * in its place. A device from before the setting sends no `compactWindow`,
 * and takes the command as it always did.
 */
export function refusesAutoCompact(text: string, session: Pick<ApiSession, 'compactWindow'> | undefined): boolean {
  return session?.compactWindow !== undefined && isAutoCompactCommand(text)
}

/** What a command says in a session whose provider lacks what it does. */
export const NO_REWIND_LINE = 'Rewinding the conversation is not available in this session.'
export const NO_MCP_LINE = 'Managing MCP servers is not available in this session.'
export const NO_COMPACT_LINE = 'Compacting the context is not available in this session.'

/** What a crew or its templates refuse with, and why in a sentence. */
const CREW_REFUSALS = [
  'crew_refused', 'crew_off', 'crew_member', 'crew_lead', 'crew_paused', 'crew_full', 'has_crew', 'no_crew', 'unsupported', 'busy', 'not_found',
  'proposal_answered', 'no_assignment', 'invalid_crew', 'invalid_roles', 'invalid_limit', 'invalid_template', 'users_only',
]

/** The refusals that say in a sentence what the provider cannot do, or why it cannot run. */
const REFUSALS = [
  UNSUPPORTED_BY_PROVIDER, PROVIDER_UNAVAILABLE, UNKNOWN_MODEL, INVALID_EFFORT, CLIENT_TOO_OLD, STILL_OPEN, ...CREW_REFUSALS,
]

/**
 * The server's sentence for an operation the session's provider lacks, or for
 * a launch it cannot take, out of a failed request's message (`ApiError`
 * carries the raw body); null for any other message. The sentence names the
 * operation, which the code does not.
 */
export function providerRefusalIn(message: string): string | null {
  for (const code of REFUSALS) {
    const sentence = sentenceOf(message, code)
    if (sentence !== null) return sentence
  }
  return null
}

/** The server's sentence for a conversation that could not be read, out of a failed request's message; null for any other. */
export function historyUnavailableIn(message: string): string | null {
  return sentenceOf(message, HISTORY_UNAVAILABLE)
}

function sentenceOf(message: string, code: string): string | null {
  try {
    const body = JSON.parse(message) as { error?: unknown; message?: unknown } | null
    return body?.error === code && typeof body.message === 'string' ? body.message : null
  } catch {
    return null
  }
}

/** What a toast and the error log say of a failure: a refusal's own sentence, else the error's message, else `fallback`. */
export function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? (providerRefusalIn(err.message) ?? err.message) : fallback
}
