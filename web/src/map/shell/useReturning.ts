import { useEffect, useState } from 'react'
import { hiddenSessions, offlineHides } from '../../lib/offlineHides'
import { useOrbital } from '../../store/store'

/**
 * Whether a body mounting now is back from a hide (`isHiddenOffline`), so its
 * renderer brings it in gently instead of at once (canvas `Feature - Hide
 * offline sessions` 87e), however the hide ended. True for the one render the
 * session comes back in: read it on mount.
 */
export function useReturning(): (id: string) => boolean {
  // One string, so a store change that hides nothing new re-renders nothing.
  const hiddenKey = useOrbital((s) => hiddenSessions(s.sessions, offlineHides(s.settings)).map((x) => x.id).join('\n'))
  const [seenHidden] = useState(() => new Set<string>())
  useEffect(() => {
    seenHidden.clear()
    if (hiddenKey) for (const id of hiddenKey.split('\n')) seenHidden.add(id)
  }, [hiddenKey, seenHidden])
  return (id) => seenHidden.has(id)
}
