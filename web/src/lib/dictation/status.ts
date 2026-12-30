/**
 * This Mac's dictation status (`GET /api/dictation`), shared by every
 * composer and the Labs row. The server has no push for it, so it is read
 * when dictation is switched on and while a download runs, and after each
 * of the row's own actions.
 */
import { useEffect } from 'react'
import { create } from 'zustand'
import type { DictationStatus } from '@orbital/shared/dictation'
import { dictationApi } from './api'

/** How often the status is read while the model downloads: the row's bar moves only as data arrives. */
const DOWNLOAD_POLL_MS = 1000

type StatusStore = {
  status: DictationStatus | null
  set(status: DictationStatus): void
}

export const useDictationStatusStore = create<StatusStore>()((set) => ({
  status: null,
  set: (status) => set({ status }),
}))

let inFlight: Promise<void> | null = null
let poll: ReturnType<typeof setTimeout> | null = null
/** The mounts reading the status with the switch on; with none, nothing polls. */
let readers = 0

function stopPolling() {
  if (poll !== null) clearTimeout(poll)
  poll = null
}

/** The next read, one poll tick from now, while anyone is reading. */
function pollLater() {
  stopPolling()
  if (readers > 0) poll = setTimeout(() => void refreshDictationStatus(), DOWNLOAD_POLL_MS)
}

/** Takes `status` as the current one, and keeps reading while it says a download runs. */
export function takeDictationStatus(status: DictationStatus): void {
  useDictationStatusStore.getState().set(status)
  if (status.assets.state === 'downloading') pollLater()
  else stopPolling()
}

/** Reads the status once; a read already under way is shared. A failed read keeps the last answer. */
export function refreshDictationStatus(): Promise<void> {
  inFlight ??= dictationApi
    .status()
    .then(takeDictationStatus)
    .catch(() => {
      // An older server without the route, or one restarting: dictation simply shows nowhere.
      // A download under way is read again on the next tick rather than left frozen.
      if (useDictationStatusStore.getState().status?.assets.state === 'downloading') pollLater()
    })
    .finally(() => {
      inFlight = null
    })
  return inFlight
}

/** The status while the switch is `on`, read again each time it turns on; null before the first answer and while off. */
export function useDictationStatus(on: boolean): DictationStatus | null {
  const status = useDictationStatusStore((s) => s.status)
  useEffect(() => {
    if (!on) return
    readers++
    void refreshDictationStatus()
    return () => {
      readers--
      if (readers === 0) stopPolling()
    }
  }, [on])
  return on ? status : null
}
