import { useOrbital } from '../store/store'
import type { DeviceView } from './state'

type Readiness = Pick<DeviceView, 'id' | 'ready'>

/** The open session read again: nothing its Mac said while it was away is replayed. */
export async function rereadSession(id: string): Promise<void> {
  const { historyLoaded, reloadTranscript, loadSessionHistory, select } = useOrbital.getState()
  // What ended meanwhile too, and the session itself when the list left it out.
  if (historyLoaded[id]) await Promise.all([reloadTranscript(id), loadSessionHistory(id)])
  else await select(id)
}

/**
 * Reads the open session again when its own Mac comes back to a group whose
 * tunnel another Mac kept up. The first one up opens the tunnel, and `resync`
 * reads for it.
 */
export async function rereadReturned(before: readonly Readiness[], now: readonly Readiness[]): Promise<void> {
  const { sessions, ui } = useOrbital.getState()
  const id = ui.selectedId
  const mac = id ? sessions[id]?.machine?.id : undefined
  if (!id || !mac || !before.some((d) => d.ready)) return
  const isUp = (devices: readonly Readiness[]) => devices.some((d) => d.id === mac && d.ready)
  if (isUp(now) && !isUp(before)) await rereadSession(id)
}
