import { useRef, useState } from 'react'
import { api } from '../../lib/api'
import { endCrewQuestion } from '../../lib/crew'
import { reportError } from '../../lib/errors'
import { useOrbital } from '../../store/store'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import type { EndDialogProps } from '../EndDialog'

/**
 * End crew's question (canvas `Feature - Crew` 86g): one End for the lead and
 * all of its members. Always asked. Cancel has the focus, so ⏎ is Cancel too.
 */
export function EndCrewDialog({ open, sessionId, onClose, onEnd }: EndDialogProps) {
  const session = useOrbital((s) => (sessionId ? s.sessions[sessionId] : undefined))
  const [pending, setPending] = useState(false)
  // What was asked about stays through the closing.
  const last = useRef<{ title: string; question: string } | null>(null)
  if (open && !pending && session?.crew) last.current = { title: session.title || 'the crew', question: endCrewQuestion(session.crew) }

  const end = async () => {
    if (!session || pending) return
    const cutOff = session.crew?.leadStatus === 'working'
    const pinned = session.pinnedAt != null
    setPending(true)
    try {
      await (onEnd ?? useOrbital.getState().endSession)(session.id, {})
      useOrbital.setState({
        toast: {
          kind: 'info',
          message: `Ended ${last.current?.title}`,
          action: {
            label: 'Undo',
            run: () =>
              void api
                .reopenSession(session.id, cutOff ? { cutOff: true } : {})
                .then(() => (pinned ? api.setSessionPinned(session.id, true) : undefined))
                .catch((err: unknown) => reportError(err, 'Could not bring the crew back')),
          },
        },
      })
      onClose()
    } catch (err) {
      reportError(err, 'Could not end the crew')
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog
      open={open}
      title={`End ${last.current?.title ?? ''}?`}
      onClose={pending ? () => {} : onClose}
      footer={
        <>
          <Button variant="ghost" size="lg" autoFocus onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button variant="lit" size="lg" onClick={() => void end()} disabled={pending}>
            {pending ? 'Ending…' : 'End crew'}
          </Button>
        </>
      }
    >
      <p className="fs-13 leading-[1.6] text-ink-600/92 [text-wrap:pretty]">{last.current?.question}</p>
    </Dialog>
  )
}
