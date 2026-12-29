import { useAppUpdate } from '../store/appUpdate'
import { thisDevice } from '../lib/platform'
import { sessionProviderName } from '../lib/providers'
import type { ApiSession } from '../lib/types'
import { openSettingsSection } from '../store/store'
import { Button } from '../ui/Button'

/**
 * In place of the conversation of a session on a provider this Orbital has
 * no words for (canvas 84g "THE SAME ON AN OLDER MAC"): what to do about it,
 * and that the session goes on. Nothing is guessed, answered or approved.
 */
export function UnknownProvider({ session }: { session: Pick<ApiSession, 'provider' | 'providerName' | 'machine'> }) {
  const updatesHere = useAppUpdate((s) => s.source !== null)
  return (
    <div data-unknown-provider className="flex h-full flex-col items-start justify-center gap-[11px] px-10">
      <h3 className="fs-16 font-bold text-ink-100">This Orbital doesn’t know {sessionProviderName(session)} yet</h3>
      <p className="fs-13.5 leading-[1.55] text-ink-600/88 [text-wrap:pretty]">
        Update Orbital on {thisDevice()} to read and control the session. It goes on meanwhile
        {session.machine ? ` on ${session.machine.name}` : ''}.
      </p>
      {updatesHere && (
        <Button variant="ghost" size="row" onClick={() => openSettingsSection('updates', { persist: false })}>
          Check for updates
        </Button>
      )}
    </div>
  )
}
