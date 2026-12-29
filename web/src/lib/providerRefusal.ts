import { UNSUPPORTED_BY_PROVIDER } from '@orbital/shared/providers'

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
