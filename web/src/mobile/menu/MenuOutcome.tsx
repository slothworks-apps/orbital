import { useEffect } from 'react'
import { create } from 'zustand'
import type { SlotKeyProps, SlotProps } from '../session/slot'
import { FEEDBACK_NOTICE_MS } from '../../ui/FeedbackNotice'
import { AckLine } from '../ui'
import { shortSessionId } from '../../lib/orbitalMentions'

/** End or Clear, said in canvas 10i's words, or a move, in the line `moveOutcome` wrote. */
type Outcome =
  | { sessionId: string; kind: 'ended' | 'cleared' }
  | { sessionId: string; kind: 'moved'; line: string }
  /** The session's id went to the clipboard (canvas `Feature - Mention list` 79f, PHONE · AFTER THE TAP). */
  | { sessionId: string; kind: 'copied-id' }

/**
 * What Session details' End or Clear just did, for the session it left on
 * screen: the ended one, or the fresh one Clear opened in its place. Outside
 * the sheet, because Clear swaps the session screen (and the sheet with it)
 * for the new session's. It goes away by itself after `FEEDBACK_NOTICE_MS`,
 * the time the Mac shows its own confirmations for.
 */
export const useMenuOutcome = create<{ outcome: Outcome | null }>()(() => ({ outcome: null }))

let hideTimer: ReturnType<typeof setTimeout> | null = null

export function noteOutcome(outcome: Outcome): void {
  if (hideTimer !== null) clearTimeout(hideTimer)
  hideTimer = setTimeout(() => {
    hideTimer = null
    if (useMenuOutcome.getState().outcome === outcome) useMenuOutcome.setState({ outcome: null })
  }, FEEDBACK_NOTICE_MS)
  useMenuOutcome.setState({ outcome })
}

/** Canvas 10i's copy for the line under the transcript. */
const LINE: Record<'ended' | 'cleared', string> = {
  ended: 'Ended · moved to Ended in the list',
  cleared: 'Cleared · a fresh session started here',
}

/**
 * The ✓ line at the end of the transcript after End or Clear (canvas 10i).
 * It belongs to the session it names and is forgotten when that session's
 * screen closes, or after a few seconds, whichever comes first.
 */
export function MenuOutcome({ session }: SlotProps) {
  const outcome = useMenuOutcome((s) => (s.outcome?.sessionId === session.id ? s.outcome : null))
  const id = session.id
  useEffect(
    () => () => {
      if (useMenuOutcome.getState().outcome?.sessionId === id) useMenuOutcome.setState({ outcome: null })
    },
    [id],
  )
  if (!outcome) return null
  // canvas 10i: the cyan-tinted confirmation row.
  return (
    <AckLine mark="✓" className="my-3">
      {outcome.kind === 'moved' ? outcome.line : outcome.kind === 'copied-id' ? (
        <>
          Copied session ID · <span className="font-mono fs-12">{shortSessionId(outcome.sessionId)}</span>
        </>
      ) : LINE[outcome.kind]}
    </AckLine>
  )
}

/** The tail's key piece: the line appearing keeps a reader at the bottom. */
export function useMenuOutcomeKey({ session }: SlotKeyProps): string | null {
  return useMenuOutcome((s) => (session && s.outcome?.sessionId === session.id ? s.outcome.kind : null))
}
