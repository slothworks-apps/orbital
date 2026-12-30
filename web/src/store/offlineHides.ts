import { api } from '../lib/api'
import { reportError } from '../lib/errors'
import { broadcastSettings } from '../lib/settingsBroadcast'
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

type Settings = Record<string, string>

/** Sets the hides here and in this app's other windows. */
function put(value: string): void {
  useOrbital.setState((s) => ({ settings: { ...s.settings, [OFFLINE_HIDES_KEY]: value } }))
  broadcastSettings({ [OFFLINE_HIDES_KEY]: value })
}

let writing: Promise<void> = Promise.resolve()

/**
 * Changes the hides at once and saves them. What is saved is the change made to
 * the server's own value, read just before: a browser beside the desktop app
 * never hears of the other's hides, and would otherwise write over them. One
 * write at a time, in order. A failed one puts the old value back, unless
 * another change came since.
 */
function save(change: (settings: Settings) => string): void {
  const before = useOrbital.getState().settings[OFFLINE_HIDES_KEY] ?? '{}'
  const value = change(useOrbital.getState().settings)
  put(value)
  const settle = (next: string) => {
    if (next !== value && useOrbital.getState().settings[OFFLINE_HIDES_KEY] === value) put(next)
  }
  writing = writing.then(async () => {
    try {
      const merged = change(await api.getSettings())
      await api.patchSettings({ [OFFLINE_HIDES_KEY]: merged })
      settle(merged)
    } catch (err) {
      settle(before)
      reportError(err, 'Failed to save what is hidden')
    }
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
          save((stored) => withHideUndone(stored, state.sessions, target))
          if (closed !== null && state.ui.selectedId === null) void state.select(closed)
        },
      },
    },
  }))
  save((stored) => withHidden(stored, sessions, target, now))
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
  if (isHiddenOffline(session, offlineHides(state.settings))) return
  if (hideableWith(state, id) > 1) state.setDialog('hide', id)
  else hideSession(id, opts)
}

/** Shows everything of a device again, before it is back (its chip). */
export function showDevice(deviceId: string): void {
  const { sessions } = useOrbital.getState()
  save((stored) => withDeviceShown(stored, sessions, deviceId))
}
