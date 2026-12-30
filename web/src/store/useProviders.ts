import { useEffect } from 'react'
import type { ApiProvider } from '@orbital/shared/providers'
import { providerMarkOf, providerOfSession, sessionCatalog } from '../lib/providers'
import type { ApiSession, OrbitalModel } from '../lib/types'
import { useOrbital } from './store'

const NONE: ApiProvider[] = []

/** The providers of this device, or of the member `machine`, which is asked the first time something wants them. */
export function useProviders(machine?: string, enabled = true): ApiProvider[] {
  const providers = useOrbital((s) => (machine === undefined ? s.providers : (s.machineProviders[machine] ?? NONE)))
  const unread = useOrbital((s) => machine !== undefined && s.machineProviders[machine] === undefined)
  const load = useOrbital((s) => s.loadProviders)
  useEffect(() => {
    if (enabled && unread) void load({ machine })
  }, [enabled, unread, machine, load])
  return providers
}

/** The provider a session runs on, as the device it runs on describes it; undefined until read, and for one it does not know. */
export function useSessionProvider(session: Pick<ApiSession, 'provider' | 'machine'> | undefined): ApiProvider | undefined {
  // Asks the session's device; until it answers, this one's description stands in.
  useProviders(session?.machine?.id, session !== undefined && session.machine?.online !== false)
  return useOrbital((s) => (session ? providerOfSession(session, s) : undefined))
}

/** The models a session's ids are named by: its provider's own list, or the store's for Claude's and before there is a session. */
export function useSessionModels(session: Pick<ApiSession, 'provider' | 'machine'> | undefined): OrbitalModel[] {
  const claudeModels = useOrbital((s) => s.models)
  const provider = useSessionProvider(session)
  return session ? sessionCatalog(session, provider, claudeModels) : claudeModels
}

/** The provider's name to draw before a session's model or path; null while every session is Claude's. */
export function useProviderMark(session: Pick<ApiSession, 'provider' | 'providerName'> | undefined): string | null {
  return useOrbital((s) => (session ? providerMarkOf(session, s.sessions) : null))
}
