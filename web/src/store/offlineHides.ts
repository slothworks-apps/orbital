import { api } from '../lib/api'
import { reportError } from '../lib/errors'
import {
  OFFLINE_HIDES_KEY, hideableOn, offersHide, offlineHides, withDeviceShown, withHidden, withHideUndone, type HideTarget,
} from '../lib/offlineHides'
import type { ApiSession } from '../lib/types'
import { useOrbital } from './store'

/**
 * Hide on a session of an offline device, and its ways back (spec
 * 2026-12-30-hide-offline-sessions-design), for the context menu, the detail
 * header, the dialog and the sidebar's device chips.
 */

/** Writes the hides at once and saves them; a failed save puts the old value back, unless another came since. */
function save(value: string): void {
  const before = useOrbital.getState().settings[OFFLINE_HIDES_KEY] ?? '{}'
  useOrbital.setState((s) => ({ settings: { ...s.settings, [OFFLINE_HIDES_KEY]: value } }))
  api.patchSettings({ [OFFLINE_HIDES_KEY]: value }).catch((err) => {
    useOrbital.setState((s) =>
      s.settings[OFFLINE_HIDES_KEY] === value ? { settings: { ...s.settings, [OFFLINE_HIDES_KEY]: before } } : s,
    )
    reportError(err, 'Failed to save what is hidden')
  })
}

/**
 * Hides the target, with an Undo. `standalone`: a detached window, which is
 * the session's panel itself and stays; elsewhere a panel open on a hidden
 * session closes.
 */
function hide(target: HideTarget, taken: ApiSession[], message: string, standalone: boolean): void {
  const { settings, sessions } = useOrbital.getState()
  const now = Date.now()
  const value = withHidden(settings, sessions, target, now)
  const ids = taken.map((s) => s.id)
  useOrbital.setState((s) => ({
    // Each fades out where it stands, as an ended one does, before the rest close up.
    leavingSince: { ...s.leavingSince, ...Object.fromEntries(ids.map((id) => [id, now])) },
    ui: !standalone && s.ui.selectedId !== null && ids.includes(s.ui.selectedId) ? { ...s.ui, selectedId: null } : s.ui,
    toast: {
      kind: 'info',
      message,
      action: {
        label: 'Undo',
        run: () => {
          const state = useOrbital.getState()
          save(withHideUndone(state.settings, state.sessions, target))
        },
      },
    },
  }))
  save(value)
}

/** Hides one session until its device is back. */
export function hideSession(id: string, { standalone = false } = {}): void {
  const session = useOrbital.getState().sessions[id]
  if (!session?.machine) return
  hide({ session: id }, [session], `${session.title || 'Session'} hidden until ${session.machine.name} is back`, standalone)
}

/** Hides everything of the device session `id` runs on, its history included, until the device is back. */
export function hideDeviceOf(id: string, { standalone = false } = {}): void {
  const { sessions } = useOrbital.getState()
  const machine = sessions[id]?.machine
  if (!machine) return
  const taken = Object.values(sessions).filter((s) => s.machine?.id === machine.id)
  hide({ device: machine.id }, taken, `Sessions of ${machine.name} hidden until it is back`, standalone)
}

/** How many sessions of its device Hide could take away, session `id` included. */
export function hideableWith(state: Pick<ReturnType<typeof useOrbital.getState>, 'sessions' | 'settings'>, id: string): number {
  const deviceId = state.sessions[id]?.machine?.id
  return deviceId === undefined ? 0 : hideableOn(state.sessions, deviceId, offlineHides(state.settings)).length
}

/** Hide as the menu and the header ask for it: at once for a device's only session, else the dialog asks which. */
export function askToHide(id: string, opts: { standalone?: boolean } = {}): void {
  const state = useOrbital.getState()
  const session = state.sessions[id]
  if (!session || !offersHide(session, state.remote?.group?.members)) return
  if (hideableWith(state, id) > 1) state.setDialog('hide', id)
  else hideSession(id, opts)
}

/** Shows everything of a device again, before it is back (its chip). */
export function showDevice(deviceId: string): void {
  const { settings, sessions } = useOrbital.getState()
  save(withDeviceShown(settings, sessions, deviceId))
}
