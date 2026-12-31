import { HOUSTON_REQUEST_TIMEOUT_MS, type HoustonErrorCode, type HoustonProposal, type HoustonRequest } from '@orbital/shared/houston'
import { apiFetch } from '../lib/api'

/** Why there is no proposal: the Mac's own reasons, or no answer from it at all. */
export type HoustonProblem = { error: HoustonErrorCode | 'unreachable'; until?: number }

export type HoustonAnswer = { proposal: HoustonProposal } | { problem: HoustonProblem }

const CODES: ReadonlySet<string> = new Set<HoustonErrorCode>(['off', 'signed_out', 'limit', 'timeout', 'failed', 'too_long'])

/**
 * `POST /api/command`. Never rejects; an answer nobody waits for any more
 * (`signal`) is the caller's to drop, since the phone's tunnel cannot take a
 * request back.
 */
export async function askHouston(request: HoustonRequest, signal: AbortSignal): Promise<HoustonAnswer> {
  const abort = new AbortController()
  let late = false
  const timer = setTimeout(() => {
    late = true
    abort.abort()
  }, HOUSTON_REQUEST_TIMEOUT_MS)
  const onStop = () => abort.abort()
  signal.addEventListener('abort', onStop, { once: true })
  try {
    return await read(request, abort.signal, () => late)
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onStop)
  }
}

async function read(request: HoustonRequest, signal: AbortSignal, late: () => boolean): Promise<HoustonAnswer> {
  let response: Response
  try {
    response = await apiFetch('/api/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      signal,
    })
  } catch {
    return { problem: { error: late() ? 'timeout' : 'unreachable' } }
  }
  let body: unknown
  try {
    body = await response.json()
  } catch {
    return { problem: { error: late() ? 'timeout' : 'failed' } }
  }
  if (response.ok) return { proposal: body as HoustonProposal }
  const { error, until } = (body ?? {}) as { error?: unknown; until?: unknown }
  if (typeof error !== 'string' || !CODES.has(error)) return { problem: { error: 'failed' } }
  return { problem: { error: error as HoustonErrorCode, ...(typeof until === 'number' ? { until } : {}) } }
}
