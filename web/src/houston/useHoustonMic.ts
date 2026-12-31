import { useCallback, useEffect, useRef } from 'react'
import { useDictationCore, type DictationBackend, type DictationCore } from '../panels/dictation/useDictationCore'
import { hearHouston } from './store'

/**
 * Houston's microphone: the composers' dictation with a plain field, so one
 * microphone records at a time and a failed take can be tried again. What is
 * heard goes to be understood by itself (`Feature - Houston` 88c 3).
 */
export function useHoustonMic({ shown, endOnPauseMs, backend, onMic, onNothing }: {
  shown: boolean
  endOnPauseMs: number | null
  backend: DictationBackend
  onMic?: (moment: 'start' | 'end') => void
}& { onNothing?: () => void }): DictationCore {
  const core = useDictationCore({
    scope: 'houston',
    shown,
    // There is nothing to send: Houston takes the text itself.
    autoSend: false,
    endOnPauseMs,
    backend,
    field: { insert: hearHouston },
    onMic,
  })
  const { phase } = core.state
  const { dispatch } = core
  // The text is Houston's now, so there is nothing "just inserted" to say or take back.
  useEffect(() => {
    if (phase === 'inserted') dispatch({ type: 'edited' })
  }, [phase, dispatch])
  const nothing = useRef(onNothing)
  nothing.current = onNothing
  const toldNothing = useCallback(() => nothing.current?.(), [])
  useEffect(() => {
    if (phase === 'nothing') toldNothing()
  }, [phase, toldNothing])
  return core
}
