import { sessionHas, type Capability } from '@orbital/shared/providers'
import { useOrbital } from './store'

/** `sessionHas` for a control that knows only the session's id; true for a session not loaded, as nothing says otherwise. */
export function useSessionHas(sessionId: string | null | undefined, capability: Capability): boolean {
  return useOrbital((s) => {
    const session = sessionId ? s.sessions[sessionId] : undefined
    return session ? sessionHas(session, capability) : true
  })
}
