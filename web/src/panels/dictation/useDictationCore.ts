import { useCallback, useEffect, useRef, useState } from 'react'
import type { Editor } from '@tiptap/core'
import type { TranscribeAnswer } from '../../lib/dictation/api'
import { IDLE, step, type DictationEffect, type DictationEvent, type DictationState } from '../../lib/dictation/control'
import {
  TINT_FADE_MS, TINT_HOLD_MS, captureLanding, clearField, clearTint, insertAtLanding, onForeignEdit, removeLast, showLanding,
} from '../../lib/dictation/field'
import { startRecording, type Recording, type RecordingEnd } from '../../lib/dictation/recorder'

/**
 * Dictation in one composer, whatever draws it (spec
 * 2026-12-29-voice-dictation-design): runs `lib/dictation/control`'s step
 * function and carries out its effects — the microphone, the transcriber,
 * the field. The desktop's composers (`useDictation`) and the phone's
 * (`mobile/dictation/usePhoneDictation`) each hand it where the recording
 * goes, where a failed one is kept, and how a take ends; and each draws
 * the result its own way.
 */

/** Send when done's window: long enough to read one sentence and press Cancel (83c, 83h). */
export const SEND_WINDOW_MS = 3000
/** How long a passing note (nothing heard, no model) stays before the usual hint comes back (83c 6c). */
export const NOTE_MS = 5000
/** How often the elapsed time is read; it is shown in whole seconds (83h: a text swap once a second). */
const ELAPSED_READ_MS = 250

/** Where a recording is transcribed: the Mac's routes on the desktop, the relay to the session's Mac on the phone. */
export type DictationBackend = {
  transcribe(wav: Blob): Promise<TranscribeAnswer>
  /** The mic was pressed: the model loads while the user speaks. */
  warm(): void
}

/** Where a recording whose transcription failed waits for Try again. */
export type DictationKeeper = {
  keep(wav: Blob): void
  /** The recording Try again transcribes; null when none waits. */
  take(): Blob | null | Promise<Blob | null>
  /** It was transcribed into text: it goes. The only answer that removes it. */
  done(): void
  /** The step function let it go: a new take, an edit, everything stopping. */
  release(): void
}

/** The desktop's keeper: the failed recording in memory, gone with the take that replaces it. */
function memoryKeeper(): DictationKeeper {
  let kept: Blob | null = null
  return {
    keep: (wav) => {
      kept = wav
    },
    take: () => kept,
    done: () => {
      kept = null
    },
    release: () => {
      kept = null
    },
  }
}

/** A plain text field in place of the composer's editor (Houston's): the text is handed over, and the field does the rest. */
export type PlainField = { insert(text: string): void }

export type DictationCoreMount = {
  /** Set, dictated text goes here and no editor is attached. */
  field?: PlainField
  /** What the dictation belongs to: a different one stops it, and an answer for the old one is dropped. */
  scope: string
  /** Dictation shows here at all; going false stops everything. */
  shown: boolean
  /** Send when done is on and this mount sends (never New session's First prompt). */
  autoSend: boolean
  /** Ends a take after this much silence following speech; null ends it only by a tap. */
  endOnPauseMs: number | null
  /** The mount's send, for send when done once its window ran out. */
  onSend?: () => void
  backend: DictationBackend
  /** Absent, a failed recording is kept in memory until the next take. */
  keeper?: DictationKeeper
  /** The microphone opened (`start`), or a take ended and goes to be transcribed (`end`). */
  onMic?: (moment: 'start' | 'end') => void
  /** Why the recorder ended a take on its own. */
  onEnded?: (reason: RecordingEnd) => void
  /** The text has just landed in the field. */
  onInsert?: () => void
}

export type DictationCore = {
  state: DictationState
  dispatch(event: DictationEvent): boolean
  /** The composer's editor, once it has one; null when it goes. Stable. */
  attach(editor: Editor | null): void
  editor: Editor | null
  /** Whole seconds recorded in this take. */
  seconds: number
  /** The voice's level now, 0..1. Stable. */
  level(): number
}

/**
 * The one composer whose microphone is open, as its reset: a press in
 * another composer stops it first, so only one ever records.
 */
let micOwner: (() => void) | null = null

/** Whether a take is being recorded in this window: what listens by itself must not end it. */
export const micInUse = (): boolean => micOwner !== null

export function useDictationCore(mount: DictationCoreMount): DictationCore {
  const [editor, setEditor] = useState<Editor | null>(null)
  const [state, setState] = useState<DictationState>(IDLE)
  const [seconds, setSeconds] = useState(0)

  /** What the effects read: they run outside render, after any number of renders. */
  const live = useRef({ ...mount, editor })
  live.current = { ...mount, editor: live.current.editor }
  const fallbackKeeper = useRef<DictationKeeper | null>(null)
  const keeper = () => live.current.keeper ?? (fallbackKeeper.current ??= memoryKeeper())
  /** The scope the current take started in: an answer that comes back to another one is dropped. */
  const takeScope = useRef(mount.scope)
  const stateRef = useRef<DictationState>(IDLE)
  /** The recording being opened or running; replaced or nulled the moment it is let go. */
  const opening = useRef<Promise<Recording> | null>(null)
  const recording = useRef<Recording | null>(null)
  /** Bumped by every new transcription and every reset: an answer for an older one is dropped. */
  const take = useRef(0)
  const timers = useRef<{ window?: ReturnType<typeof setTimeout>; note?: ReturnType<typeof setTimeout>; tint?: ReturnType<typeof setTimeout> }>({})

  const dispatch = useCallback((event: DictationEvent): boolean => {
    const field = live.current.editor
    const result = step(stateRef.current, event, {
      autoSend: live.current.autoSend,
      hasField: live.current.field !== undefined || (field !== null && !field.isDestroyed),
    })
    stateRef.current = result.state
    setState(result.state)
    for (const effect of result.effects) run(effect)
    return result.consumed
    // `run` reads everything through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** This composer's reset, as `micOwner` holds it. */
  const resetMine = useRef(() => {
    dispatch({ type: 'reset' })
  }).current

  /**
   * The composer's editor, or null once it goes: the panel closed, the
   * session window shut. Going, dictation stops and leaves the field clean.
   */
  const attach = useCallback(
    (next: Editor | null) => {
      const prev = live.current.editor
      if (next === prev) return
      if (prev) {
        dispatch({ type: 'reset' })
        clearField(prev)
      }
      live.current.editor = next
      setEditor(next)
    },
    [dispatch],
  )

  /** An answer for the take that is still current, in the scope it started in. */
  const current = (mine: number) => mine === take.current && takeScope.current === live.current.scope

  function transcribe(wav: Blob) {
    const mine = ++take.current
    void live.current.backend.transcribe(wav).then((answer) => {
      if (!current(mine)) return
      if (answer.kind === 'text') {
        keeper().done()
        dispatch({ type: 'heard', text: answer.text })
        return
      }
      // Only text lets a kept recording go. A Mac not ready, or a refusal sending again cannot
      // mend, leaves whatever is kept where it is; the step function's `drop-recording` decides
      // the rest (the desktop's keeper lets go there, the phone's never does).
      if (answer.kind === 'failed' && answer.keep !== false) keeper().keep(wav)
      dispatch({ type: 'failed', reason: answer.kind })
    })
  }

  function letGo(): Promise<Recording> | null {
    const pending = opening.current
    opening.current = null
    recording.current = null
    return pending
  }

  function clearTimer(name: 'window' | 'note' | 'tint') {
    const timer = timers.current[name]
    if (timer !== undefined) clearTimeout(timer)
    timers.current[name] = undefined
  }

  function run(effect: DictationEffect) {
    const field = live.current.editor
    switch (effect.type) {
      case 'capture-landing':
        if (field) captureLanding(field)
        break
      case 'warm':
        live.current.backend.warm()
        break
      case 'open-mic': {
        if (micOwner !== null && micOwner !== resetMine) micOwner()
        micOwner = resetMine
        takeScope.current = live.current.scope
        const pending = startRecording({
          endOnPauseMs: live.current.endOnPauseMs,
          onEnd: (reason) => {
            if (opening.current !== pending) return
            live.current.onEnded?.(reason)
            dispatch({ type: 'ended', reason })
          },
        })
        opening.current = pending
        setSeconds(0)
        // A take let go before its microphone opened is stopped or cancelled by
        // whoever let it go (`stop-mic`, `cancel-mic`): it is never left running.
        pending.then(
          (rec) => {
            if (opening.current !== pending) return
            recording.current = rec
            live.current.onMic?.('start')
          },
          () => {
            if (opening.current !== pending) return
            opening.current = null
            if (micOwner === resetMine) micOwner = null
            dispatch({ type: 'refused' })
          },
        )
        break
      }
      case 'restart-mic':
        recording.current?.restart()
        setSeconds(0)
        break
      case 'stop-mic': {
        if (micOwner === resetMine) micOwner = null
        const pending = letGo()
        const mine = ++take.current
        if (!pending) break
        pending.then(
          (rec) => {
            live.current.onMic?.('end')
            void rec.stop().then(
              (wav) => {
                if (!current(mine)) return
                if (wav) transcribe(wav)
                else dispatch({ type: 'heard', text: null })
              },
              () => {
                if (current(mine)) dispatch({ type: 'failed', reason: 'failed' })
              },
            )
          },
          // Done before the microphone opened, and then it was refused.
          () => {
            if (current(mine)) dispatch({ type: 'refused' })
          },
        )
        break
      }
      case 'cancel-mic':
        if (micOwner === resetMine) micOwner = null
        take.current++
        void letGo()?.then((rec) => rec.cancel(), () => {})
        break
      case 'retranscribe': {
        const mine = take.current
        void Promise.resolve(keeper().take()).then((wav) => {
          if (mine !== take.current) return
          if (wav) transcribe(wav)
          else dispatch({ type: 'failed', reason: 'failed' })
        })
        break
      }
      case 'drop-recording':
        keeper().release()
        break
      case 'insert':
        if (live.current.field) {
          live.current.field.insert(effect.text)
          live.current.onInsert?.()
          break
        }
        if (!field || field.isDestroyed) break
        insertAtLanding(field, effect.text)
        live.current.onInsert?.()
        clearTimer('tint')
        timers.current.tint = setTimeout(() => {
          const now = live.current.editor
          if (now && !now.isDestroyed) clearTint(now)
        }, TINT_HOLD_MS + TINT_FADE_MS)
        break
      case 'remove-last':
        if (field && !field.isDestroyed) removeLast(field)
        break
      case 'send':
        live.current.onSend?.()
        break
      case 'start-window':
        clearTimer('window')
        timers.current.window = setTimeout(() => dispatch({ type: 'window-elapsed' }), SEND_WINDOW_MS)
        break
      case 'clear-window':
        clearTimer('window')
        break
      case 'start-note-timer':
        clearTimer('note')
        timers.current.note = setTimeout(() => dispatch({ type: 'note-elapsed' }), NOTE_MS)
        break
      case 'clear-field':
        clearTimer('tint')
        if (field) clearField(field)
        break
    }
  }

  // Another scope, dictation no longer shown here, the composer gone: everything stops.
  // Moved to another scope, a take let go is said there (`dropped`), not lost without a word.
  const { scope, shown } = mount
  const lastScope = useRef(scope)
  useEffect(() => {
    const moved = lastScope.current !== scope
    lastScope.current = scope
    const { phase } = stateRef.current
    if (phase === 'idle') return
    // A failed take that a mount's own keeper holds (the phone's) is not lost by moving.
    const lost = moved && (phase !== 'failed' || live.current.keeper === undefined)
    dispatch({ type: 'reset', moved: lost })
  }, [scope, shown, dispatch])
  useEffect(
    () => () => {
      dispatch({ type: 'reset' })
      clearTimer('note')
      clearTimer('tint')
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  useEffect(() => {
    if (!editor) return
    return onForeignEdit(editor, () => dispatch({ type: 'edited' }))
  }, [editor, dispatch])

  const { phase } = state
  const listening = phase === 'listening'
  const marked = listening || phase === 'transcribing'
  useEffect(() => {
    if (editor && !editor.isDestroyed) showLanding(editor, marked)
  }, [editor, marked])

  useEffect(() => {
    if (!listening) return
    const timer = setInterval(() => setSeconds(Math.floor((recording.current?.elapsedMs() ?? 0) / 1000)), ELAPSED_READ_MS)
    return () => clearInterval(timer)
  }, [listening])

  const level = useCallback(() => recording.current?.level() ?? 0, [])

  return { state, dispatch, attach, editor, seconds, level }
}
