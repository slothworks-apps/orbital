import { useEffect } from 'react'
import { offersHide } from '../lib/offlineHides'
import { command, matches } from '../lib/keymap'
import { hideDeviceOf, hideSession, hideableWith } from '../store/offlineHides'
import { useOrbital } from '../store/store'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'

export interface HideDialogProps {
  open: boolean
  sessionId: string | null
  onClose: () => void
  /** A detached session window, whose panel stays (`hideSession`). */
  standalone?: boolean
}

/**
 * Hide on a session whose offline device has more of them: this one, or all
 * (spec 2026-12-30-hide-offline-sessions-design). Built on End's dialog; not
 * drawn in Claude Design yet.
 */
export function HideDialog({ open, sessionId, onClose, standalone = false }: HideDialogProps) {
  const session = useOrbital((s) => (open && sessionId ? s.sessions[sessionId] : undefined))
  const count = useOrbital((s) => (open && sessionId ? hideableWith(s, sessionId) : 0))
  // The device came back, or the session went, while the dialog was up: nothing to hide.
  const over = useOrbital((s) => {
    if (!open) return false
    const it = sessionId ? s.sessions[sessionId] : undefined
    return !it || !offersHide(it, s.remote?.group?.members)
  })
  useEffect(() => {
    if (over) onClose()
  }, [over, onClose])

  useEffect(() => {
    if (!open || !sessionId) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!matches(command('dialogs.confirm').chords[0], e)) return
      // ⏎ on a focused button of the dialog is that button's: two of them hide, and not the same.
      if ((e.target as Element | null)?.closest('[role="dialog"] button')) return
      e.preventDefault()
      hideSession(sessionId, { standalone })
      onClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [open, sessionId, standalone, onClose])

  if (!session?.machine) return null
  const { id } = session
  const device = session.machine.name

  return (
    <Dialog
      open={open}
      title="Hide this session?"
      onClose={onClose}
      footerCaption="esc · ⏎ hide this one"
      footer={
        <>
          <Button variant="ghost" size="lg" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="ghost"
            size="lg"
            onClick={() => {
              hideDeviceOf(id, { standalone })
              onClose()
            }}
          >
            Hide all {count}
          </Button>
          <Button
            variant="primary"
            size="lg"
            onClick={() => {
              hideSession(id, { standalone })
              onClose()
            }}
          >
            Hide this one
          </Button>
        </>
      }
    >
      {session.title && (
        <div className="fs-13 font-mono leading-[1.55] text-ink-100 [overflow-wrap:anywhere]">{session.title}</div>
      )}
      <p className={`${session.title ? 'mt-0.5' : ''} fs-13 leading-[1.55] text-ink-600/85 [text-wrap:pretty]`}>
        {device} is offline and has {count} sessions here. What you hide comes back when {device} does. Hide all takes its
        history off the list too.
      </p>
    </Dialog>
  )
}
