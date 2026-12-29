import { UNSUPPORTED_BY_PROVIDER } from '@orbital/shared/providers'

/** What a command says in a session whose provider lacks what it does. */
export const NO_REWIND_LINE = 'Rewinding the conversation is not available in this session.'
export const NO_MCP_LINE = 'Managing MCP servers is not available in this session.'
export const NO_COMPACT_LINE = 'Compacting the context is not available in this session.'

/**
 * The server's sentence for an operation the session's provider lacks, out of
 * a failed request's message (`ApiError` carries the raw body); null for any
 * other message. The sentence names the operation, which the code does not.
 */
export function providerRefusalIn(message: string): string | null {
  try {
    const body = JSON.parse(message) as { error?: unknown; message?: unknown } | null
    return body?.error === UNSUPPORTED_BY_PROVIDER && typeof body.message === 'string' ? body.message : null
  } catch {
    return null
  }
}

/** What a toast and the error log say of a failure: a refusal's own sentence, else the error's message, else `fallback`. */
export function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? (providerRefusalIn(err.message) ?? err.message) : fallback
}
