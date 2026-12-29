import { sessionOfRequest } from '@orbital/shared/remote/segments'
import { api, ApiError } from './api'
import { errorMessage } from './providerRefusal'
import { useOrbital } from '../store/store'
import { isUnauthorized } from './unauthorized'
import { isMemberOffline } from './devices'
import { copyToClipboard } from './clipboard'

/**
 * Turns whatever was thrown into the long form the error log keeps.
 *
 * An `ApiError`'s `message` IS the response body (see `request()` in
 * `api.ts`, which reads `response.text()` into it), so for those the body is
 * the detail. Anything else contributes its stack.
 */
function detailOf(err: unknown): string | null {
  if (err instanceof ApiError) return err.message || null
  if (err instanceof Error) return err.stack ?? null
  if (err === undefined || err === null) return null
  if (typeof err === 'string') return err
  // Something that is not an Error was thrown. `String()` on an object gives
  // `[object Object]`, which records nothing; JSON at least keeps the fields.
  try {
    return JSON.stringify(err) ?? null
  } catch {
    return null
  }
}

/**
 * Sets the shared error toast for a failed fire-and-forget API call kicked
 * off directly from a component (rename, tag-toggle, stop, clear), mirroring
 * the pattern the store's own `sendPrompt` action uses for the same class of
 * error. Shared across `DetailPanel`/`StopDialog`/`ClearDialog` rather than
 * duplicated in each.
 *
 * It also records the failure in the shared error log, with the two things
 * the toast has never had room for and this function used to throw away: the
 * HTTP status and the response body
 * (`docs/superpowers/specs/2026-09-17-error-surface-design.md`).
 */
export function reportError(err: unknown, fallback: string): void {
  // A page without the API token: the unauthorized screen already says it,
  // and the report would be refused the same way.
  if (isUnauthorized()) return
  // A session's device went offline before this tab heard: the composer
  // gives way to the lock, and a toast would only repeat it. A refusal about
  // no session (a device picked for a new one) still says so.
  const refusedFor = isMemberOffline(err) && err instanceof ApiError && err.url ? sessionOfRequest(err.url) : null
  if (refusedFor !== null) {
    useOrbital.getState().refusedOffline(refusedFor, err)
    return
  }
  const message = errorMessage(err, fallback)
  useOrbital.setState({ toast: { kind: 'error', message } })
  record(err, message)
}

/**
 * Something a menu row could not do, said and recorded (adr
 * errors-are-recorded-not-announced): the menu has closed by then and
 * nothing else draws a receipt, so the failure is not dropped. `message` is
 * both what the toast says and what the log keeps.
 */
export function reportFailure(message: string): void {
  reportError(new Error(message), message)
}

/**
 * Text to the clipboard from a menu row, and `reportFailure` when it did not
 * land. `what` names it in the failure ("the path"). Whether it landed.
 */
export async function copyOrReport(text: string, what: string): Promise<boolean> {
  const landed = await copyToClipboard(text)
  if (!landed) reportFailure(`Could not copy ${what} to the clipboard`)
  return landed
}

/** A path to the clipboard from a menu row; see `copyOrReport`. */
export function copyPathOrReport(path: string): Promise<boolean> {
  return copyOrReport(path, 'the path')
}

/** A session's id to the clipboard from a menu row; see `copyOrReport`. */
export function copySessionIdOrReport(id: string): Promise<boolean> {
  return copyOrReport(id, 'the session ID')
}

/**
 * Records a failure in the shared error log without the toast: for a read
 * nobody asked for by hand (a background refresh), whose view already says
 * it failed in its own place.
 */
export function recordError(err: unknown, fallback: string): void {
  if (isUnauthorized()) return
  record(err, errorMessage(err, fallback) || fallback)
}

function record(err: unknown, message: string): void {
  const context: Record<string, unknown> = {}
  if (err instanceof ApiError) {
    context.status = err.status
    if (err.url) context.url = err.url
  }

  void api
    .reportErrorToServer({
      kind: 'api_request',
      message,
      detail: detailOf(err),
      context: Object.keys(context).length > 0 ? context : null,
    })
    // The one call in this design that must NOT be reported the normal way.
    // Routing a failed report back through `reportError` would post about
    // the post, fail again, and keep going — so it stops at the console.
    .catch((reportErr) => {
      console.error('orbital: failed to record an error', reportErr)
    })
}
