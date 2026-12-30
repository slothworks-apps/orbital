import { useEffect } from 'react'
import { offersHide } from '../lib/offlineHides'
import { command, matches } from '../lib/keymap'
import { hideDeviceOf, hideSession, hideableWith } from '../store/offlineHides'
import { useOrbital } from '../store/store'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { KindGlyph } from '../ui/KindGlyph'

export interface HideDialogProps {
  open: boolean
  sessionId: string | null
  onClose: () => void
  /** A detached session window, whose panel stays (`hideSession`). */
  standalone?: boolean
}

/**
 * Hide on a session whose offline device has more of them: this one, or all
 * (canvas `Feature - Hide offline sessions` 87d), in End's shell.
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
      // The ⏎ that ran the menu's row and opened this is still on its way up here; held, it repeats.
      if (e.defaultPrevented || e.repeat) return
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

  return (
    <Dialog
      open={open}
      title="Hide until the device is back?"
      eyebrow="HIDE"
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
        <div className="line-clamp-2 fs-14 font-semibold leading-[1.45] [overflow-wrap:anywhere]">{session.title}</div>
      )}
      {/* The device on a line of its own, where a long name is cut and what follows it is not. */}
      <div className={`${session.title ? 'mt-3' : ''} flex min-h-9 items-center gap-[9px] rounded-[9px] border border-line/14 bg-space/40 px-3 py-[7px] fs-12.5`}>
        <span className="text-ink-500/80">
          <KindGlyph kind={session.machine.kind} untitled />
        </span>
        <span className="min-w-0 truncate font-semibold">{session.machine.name}</span>
        <span className="flex-none text-ink-600/88">is offline</span>
        <span className="ml-auto flex-none font-mono fs-10.5 text-ink-900/85">{count} sessions here</span>
      </div>
      <p className="mt-3 fs-13 leading-[1.55] text-ink-600/90 [text-wrap:pretty]">
        What you hide leaves the map and the list, and returns by itself when the device is back. Nothing is stopped. Hiding
        all takes its ended sessions out of History too.
      </p>
    </Dialog>
  )
}
