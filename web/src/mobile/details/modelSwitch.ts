import { api } from '../../lib/api'
import { reportError } from '../../lib/errors'
import type { ApiSession } from '../../lib/types'
import { patchSession } from '../../store/patchSession'

type Choice = Pick<ApiSession, 'model' | 'effort'>

/** The switches of one session still waiting for the Mac. */
interface Waiting {
  /** What the Mac last had: before the first of them, or what it has accepted since. */
  confirmed: Choice
  /** Which switch `confirmed` comes from, so an older answer arriving late does not take its place. */
  confirmedBy: number
  latest: number
  inFlight: number
}

const waiting = new Map<string, Waiting>()

/**
 * Switches a session's model or effort, as the desktop switcher's `apply`:
 * the store first, taken back if the switch fails. Several may be on their
 * way at once, since the effort can be picked again and again and the page
 * left and reopened meanwhile. So a failure goes back to what the Mac last
 * accepted, never to an earlier pick, and only while no later pick stands.
 * `effort` is null for a model without levels.
 */
export async function switchModel(session: Pick<ApiSession, 'id'> & Choice, model: string, effort: string | null): Promise<void> {
  const { id } = session
  const entry = waiting.get(id) ?? {
    confirmed: { model: session.model, effort: session.effort }, confirmedBy: 0, latest: 0, inFlight: 0,
  }
  waiting.set(id, entry)
  const mine = ++entry.latest
  entry.inFlight++
  patchSession(id, { model, effort })
  try {
    await api.setSessionModel(id, model, effort ?? undefined)
    if (mine > entry.confirmedBy) Object.assign(entry, { confirmed: { model, effort }, confirmedBy: mine })
  } catch (err) {
    if (mine === entry.latest) patchSession(id, entry.confirmed)
    reportError(err, 'Failed to switch model')
  } finally {
    if (--entry.inFlight === 0) waiting.delete(id)
  }
}
