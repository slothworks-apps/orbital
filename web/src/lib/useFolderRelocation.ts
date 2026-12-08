import { useCallback, useEffect, useState } from 'react'
import { useOrbital, type FolderMissingSend } from '../store/store'
import { api } from './api'
import { reportError } from './errors'
import { relocationRows, type RelocationChoice, type RelocationRow } from './relocation'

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
  failed: boolean
  busy: boolean
  choose: (choice: RelocationChoice) => Promise<void>
  dismiss: () => void
} {
  const kept = useOrbital((s) => (sessionId ? (s.folderMissing[sessionId] ?? null) : null))
  const [rows, setRows] = useState<RelocationRow[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setRows(null)
    setFailed(false)
    if (!kept || !sessionId || !asks) return
    let live = true
    api
      .sessionRelocation(sessionId)
      .then((options) => {
        if (live) setRows(relocationRows(options))
      })
      .catch(() => {
        if (live) setFailed(true)
      })
    return () => {
      live = false
    }
  }, [kept, sessionId, asks])

  const choose = useCallback(
    async (choice: RelocationChoice) => {
      if (!sessionId || !kept || busy) return
      setBusy(true)
      try {
        await api.relocateSession(sessionId, choice)
      } catch (err) {
        setBusy(false)
        reportError(err, 'Could not move the session')
        return
      }
      const store = useOrbital.getState()
      // The kept message goes out instead of waiting in the composer.
      if (store.composerDrafts[sessionId] === kept.text) store.setComposerDraft(sessionId, '')
      store.clearFolderMissing(sessionId)
      setBusy(false)
      await store.sendPrompt(sessionId, kept.text, kept.attachments)
    },
    [sessionId, kept, busy],
  )

  const dismiss = useCallback(() => {
    if (sessionId) useOrbital.getState().clearFolderMissing(sessionId)
  }, [sessionId])

  return { kept, rows, failed, busy, choose, dismiss }
}
