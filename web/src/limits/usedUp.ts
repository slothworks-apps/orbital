import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import { recordError } from '../lib/errors'
import type { ApiSession, ClaudeDirLimits } from '../lib/types'
import { dirKey } from './route'

/** How far apart two readings of one window may put its reset. */
const SAME_RESET_MS = 60_000

/**
 * The name of the window that ran out, where only its reset is known: the
 * profile's one full window that resets then. Null for none, and for two, of
 * which it could be either.
 */
export function usedUpWindow(dirs: readonly ClaudeDirLimits[], profile: string, resetsAt: string): string | null {
  const at = Date.parse(resetsAt)
  const full = (dirs.find((d) => dirKey(d.id, d.machine?.id) === profile)?.windows ?? []).filter(
    (w) => w.percent >= 100 && w.resetsAt !== null && Math.abs(Date.parse(w.resetsAt) - at) < SAME_RESET_MS,
  )
  return full.length === 1 ? full[0].label : null
}

/** `usedUpWindow` of the limits as they are now. Past its reset the window has begun anew, and nothing is asked. */
export function useUsedUpWindow(profile: string | null, resetsAt: string | null): string | null {
  const [label, setLabel] = useState<string | null>(null)
  useEffect(() => {
    setLabel(null)
    if (profile === null || resetsAt === null || !(Date.parse(resetsAt) > Date.now())) return
    let live = true
    api.getLimits().then(
      ({ dirs }) => { if (live) setLabel(usedUpWindow(dirs, profile, resetsAt)) },
      (err: unknown) => recordError(err, 'Could not read the plan limits'),
    )
    return () => { live = false }
  }, [profile, resetsAt])
  return label
}

/** The profile a session runs under, as the limits know it. Null from an older device. */
export function sessionProfile(session: Pick<ApiSession, 'claudeDirId' | 'machine'> | undefined): string | null {
  return session?.claudeDirId === undefined ? null : dirKey(session.claudeDirId, session.machine?.id)
}
