import { api } from '../lib/api'
import { reportError } from '../lib/errors'
import {
  OFFLINE_HIDES_KEY, hideableOn, isHiddenOffline, offersHide, offlineHides, withDeviceShown, withHidden, withHideUndone, type HideTarget,
} from '../lib/offlineHides'
import type { ApiSession } from '../lib/types'
import { holdsMapPlace, useOrbital, type Toast } from './store'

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
 * session closes, and Undo opens it again unless another is open by then.
 */
function hide(target: HideTarget, taken: ApiSession[], parts: NonNullable<Toast['parts']>, standalone: boolean): void {
  const { settings, sessions, ui } = useOrbital.getState()
  const now = Date.now()
  const value = withHidden(settings, sessions, target, now)
  const ids = taken.map((s) => s.id)
  const closed = !standalone && ui.selectedId !== null && ids.includes(ui.selectedId) ? ui.selectedId : null
  // What stands on the map fades out where it is, as an ended one does, before
  // the rest close up. What is not there any more must not come back to fade.
  const hides = offlineHides(settings)
  const standing = taken.filter((s) => holdsMapPlace(s) && !isHiddenOffline(s, hides))
  useOrbital.setState((s) => ({
    leavingSince: { ...s.leavingSince, ...Object.fromEntries(standing.map((x) => [x.id, now])) },
    ui: closed === null ? s.ui : { ...s.ui, selectedId: null },
    toast: {
      kind: 'info',
      message: parts.map((part) => part.text).join(' '),
      parts,
      action: {
        label: 'Undo',
        run: () => {
          const state = useOrbital.getState()
          save(withHideUndone(state.settings, state.sessions, target))
          if (closed !== null && state.ui.selectedId === null) void state.select(closed)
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
  hide(
    { session: id },
    [session],
    [{ text: session.title || 'Session', fit: 'cut' }, { text: 'hidden until' }, { text: session.machine.name, fit: 'name' }, { text: 'is back' }],
    standalone,
  )
}

/** Hides everything of the device session `id` runs on, its history included, until the device is back. */
export function hideDeviceOf(id: string, { standalone = false } = {}): void {
  const { sessions } = useOrbital.getState()
  const machine = sessions[id]?.machine
  if (!machine) return
  const taken = Object.values(sessions).filter((s) => s.machine?.id === machine.id)
  hide(
    { device: machine.id },
    taken,
    [{ text: 'Sessions of' }, { text: machine.name, fit: 'cut' }, { text: 'hidden until it is back' }],
    standalone,
  )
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
