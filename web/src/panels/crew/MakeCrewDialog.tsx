import { useCallback, useEffect, useState } from 'react'
import { api } from '../../lib/api'
import { reportError, reportFailure } from '../../lib/errors'
import { command, matches, shortcutLabel } from '../../lib/keymap'
import { useCrewStore } from '../../store/crew'
import { useOrbital } from '../../store/store'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { refusalWords } from '../crewTemplates/logic'
import { CREW_STEP_GRID, CrewStep, useCrewChoice } from '../NewSessionCrew'

const close = () => useCrewStore.setState({ makingId: null })

/**
 * *Make it a crew…* (canvas `Feature - Crew` 86e): New session's second step
 * without FIRST PROMPT, for a session that runs and keeps its conversation.
 * Open while the crew store's `makingId` names the session.
 */
export function MakeCrewDialog() {
  const makingId = useCrewStore((s) => s.makingId)
  // Kept through the closing, so the dialog does not empty as it fades.
  const [shownId, setShownId] = useState<string | null>(null)
  if (makingId !== null && makingId !== shownId) setShownId(makingId)
  const session = useOrbital((s) => (shownId ? s.sessions[shownId] : undefined))
  const open = makingId !== null && session !== undefined
  const [pending, setPending] = useState(false)

  const { start, summary, view, reset } = useCrewChoice({ active: open, cwd: session && !session.machine ? session.cwd : null })
  useEffect(() => {
    if (makingId !== null) reset()
  }, [makingId, reset])

  const make = useCallback(async () => {
    if (!makingId || !start || pending) return
    setPending(true)
    try {
      await api.startCrew(makingId, start)
      close()
    } catch (err) {
      const said = refusalWords(err)
      if (said) reportFailure(said)
      else reportError(err, 'Could not make the session a crew')
    } finally {
      setPending(false)
    }
  }, [makingId, start, pending])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (!matches(command('composer.start').chords[0], e)) return
      // The session's own composer is under the dialog and takes the same keys.
      e.preventDefault()
      e.stopPropagation()
      void make()
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [open, make])

  return (
    <Dialog
      open={open}
      size="2xl"
      eyebrow="CREW"
      title={`Make ${session?.title || 'this session'} a crew`}
      onClose={close}
      footerCaption={summary}
      footer={
        <>
          <Button variant="ghost" size="lg" onClick={close} disabled={pending}>Cancel</Button>
          <Button variant="primary" size="lg" onClick={() => void make()} disabled={pending || !start}>
            Make it a crew <span className="font-mono fs-10 opacity-70">{shortcutLabel('composer.start')}</span>
          </Button>
        </>
      }
    >
      <div className={CREW_STEP_GRID}>
        <CrewStep view={view} leadMode={session?.permissionMode ?? 'acceptEdits'} running />
      </div>
    </Dialog>
  )
}
