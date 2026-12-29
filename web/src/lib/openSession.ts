import { useOrbital } from '../store/store'
import { fileOpenHandlers } from './fileOpen'

/** Opens a session named in a transcript: the phone's own navigation, else selection as from the sidebar (an ended one opens in history). */
export function openSession(id: string): void {
  const routed = fileOpenHandlers()?.openSession
  if (routed) routed(id)
  else void useOrbital.getState().select(id)
}
