import { useCallback, useEffect, useRef, useState } from 'react'
import type { RelocationChoice } from '@orbital/shared/relocation'
import { useOrbital, type FolderMissingSend } from '../store/store'
import { api, ApiError } from './api'
import { refusalCode, relocationRows, type RelocationRow } from './relocation'

/** The Mac's words for a failed choice: its `message`, else its code, else the error's own. */
function failureMessage(err: unknown): string {
  if (err instanceof ApiError) {
    try {
      const body = JSON.parse(err.message) as { message?: unknown; error?: unknown }
      if (typeof body.message === 'string' && body.message) return body.message
      if (typeof body.error === 'string') return body.error.replace(/_/g, ' ')
    } catch {
      // Not JSON: said as it came.
    }
  }
  return err instanceof Error ? err.message : String(err)
}

/**
 * The folder-missing notice's state (spec
 * 2026-12-08-move-a-session-to-another-folder-design § What is offered when
 * the folder is gone), shared by the desktop's panel and the phone's session
 * screen: the send the Mac refused, where the session can continue (`GET
 * /api/sessions/:id/relocation`, read once per refusal), and the choice,
 * which relocates the session and then sends the kept message the normal way.
 *
 * `asks` false reads nothing: the phone against a Mac that does not serve the
 * choice shows only the sentence.
 */
export function useFolderRelocation(sessionId: string | null, asks = true): {
  kept: FolderMissingSend | null
  /** null while it is read, or when it could not be. */
  rows: RelocationRow[] | null
  /** The read failed: the notice says only that the folder is gone. */
  unread: boolean
  /** The choice under way (canvas 75b RUNNING: its button spins, the rest rest at 40 %). */
  running: RelocationChoice | null
  /** The last choice that failed, and the Mac's words for why (75b FAILURE). */
  failure: { choice: RelocationChoice; message: string } | null
  choose: (choice: RelocationChoice) => Promise<void>
  dismiss: () => void
} {
  const kept = useOrbital((s) => (sessionId ? (s.folderMissing[sessionId] ?? null) : null))
  const [rows, setRows] = useState<RelocationRow[] | null>(null)
  const [unread, setUnread] = useState(false)
  const [running, setRunning] = useState<RelocationChoice | null>(null)
  const [failure, setFailure] = useState<{ choice: RelocationChoice; message: string } | null>(null)
  // Set in the press itself: a second press in the same frame, before the
  // re-render that disables the buttons, finds it and does nothing.
  const inFlight = useRef(false)

  useEffect(() => {
    setRows(null)
    setUnread(false)
    setFailure(null)
    if (!kept || !sessionId || !asks) return
    let live = true
    api
      .sessionRelocation(sessionId)
      .then((options) => {
        if (live) setRows(relocationRows(options))
      })
      .catch(() => {
        if (live) setUnread(true)
      })
    return () => {
      live = false
    }
  }, [kept, sessionId, asks])

  const choose = useCallback(
    async (choice: RelocationChoice) => {
      if (!sessionId || !kept || inFlight.current) return
      inFlight.current = true
      setFailure(null)
      setRunning(choice)
      try {
        await api.relocateSession(sessionId, choice)
      } catch (err) {
        const code = refusalCode(err)
        // Another window or the phone is choosing for this session right
        // now: its choice stands, and this one is not an error.
        if (code === 'relocating') {
          inFlight.current = false
          setRunning(null)
          return
        }
        // The folder came back meanwhile (chosen elsewhere): the message can go.
        if (code !== 'folder_exists') {
          inFlight.current = false
          setRunning(null)
          // 75b: a failure changes only the sentence; the buttons stay.
          setFailure({ choice, message: failureMessage(err) })
          return
        }
      }
      const store = useOrbital.getState()
      // The kept message goes out instead of waiting in the composer.
      if (store.composerDrafts[sessionId] === kept.text) store.setComposerDraft(sessionId, '')
      store.clearFolderMissing(sessionId)
      inFlight.current = false
      setRunning(null)
      await store.sendPrompt(sessionId, kept.text, kept.attachments)
    },
    [sessionId, kept],
  )

  const dismiss = useCallback(() => {
    if (sessionId) useOrbital.getState().clearFolderMissing(sessionId)
  }, [sessionId])

  return { kept, rows, unread, running, failure, choose, dismiss }
}
