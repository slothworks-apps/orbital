import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Editor } from '@tiptap/core'
import { useShallow } from 'zustand/react/shallow'
import { DICTATION_SETTING, parseDictationSettings } from '@orbital/shared/dictation'
import { dictationApi } from '../../lib/dictation/api'
import { IDLE, step, type DictationEffect, type DictationEvent, type DictationPhase, type DictationState } from '../../lib/dictation/control'
import {
  TINT_FADE_MS, TINT_HOLD_MS, captureLanding, clearField, clearTint, insertAtLanding, onForeignEdit, removeLast, showLanding,
} from '../../lib/dictation/field'
import { startRecording, type Recording } from '../../lib/dictation/recorder'
import { useDictationStatus } from '../../lib/dictation/status'
import { canOpenMicrophoneSettings, openMicrophoneSettings } from '../../lib/desktop'
import { chordLabel, shortcutLabel } from '../../lib/keymap'
import { useOrbital } from '../../store/store'
import { useEscapeLayer } from '../../ui/escapeLayer'
import { DictationControl } from './DictationControl'
import { LevelLine } from './LevelLine'

/**
 * Dictation in one composer (spec 2026-12-29-voice-dictation-design;
 * artboards 83a–83c, 83j): runs `lib/dictation/control`'s step function and
 * carries out its effects — the microphone, the Mac's transcriber, the field.
 * The composer only draws what this hands it (`ComposerDictation`).
 */

/** Send when done's window: long enough to read one sentence and press Cancel (83c, 83h). */
export const SEND_WINDOW_MS = 3000
/** How long a passing note (nothing heard, no model) stays before the usual hint comes back (83c 6c). */
export const NOTE_MS = 5000
/** How often the elapsed time is read; it is shown in whole seconds (83h: a text swap once a second). */
const ELAPSED_READ_MS = 250

/** What a composer mounts for dictation; absent, the composer is exactly as without it. */
export interface ComposerDictation {
  /** The composer's editor, once it has one; null when it goes. Stable. */
  attach(editor: Editor | null): void
  /** Replaces the hint line while dictation has something to say; null leaves the mount's own. */
  hint: ReactNode
  /** The mic, Done, Record again and Cancel: before the mount's own actions. */
  control: ReactNode
  /** The level line, drawn over the field. */
  line: ReactNode
  /** The placeholder steps aside while listening and transcribing (83b-1). */
  quiet: boolean
}

export type DictationMount = {
  /** What the dictation belongs to: a different session or directory stops it. */
  scope: string
  /** The panel's ⏎ sends; New session's First prompt never sends on its own, whatever Send when done says (83j). */
  mount: 'panel' | 'dialog'
  /** The mount's send, for send when done once its window ran out. */
  onSend?: () => void
  /** The session works and its Stop shares the row: Record again keeps only its glyph, "listening" goes (83a). */
  crowded?: boolean
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

/** Settings → Labs, from the no-model refusal's link. */
function openLabs() {
  useOrbital.setState((state) => ({ settings: { ...state.settings, settings_last_section: 'labs' } }))
  useOrbital.getState().setDialog('settings')
}

const SETTING_KEYS = Object.values(DICTATION_SETTING)

/**
 * The one composer whose microphone is open, as its reset: a press in
 * another composer stops it first, so only one ever records.
 */
let micOwner: (() => void) | null = null

export function useDictation({ scope, mount, onSend, crowded = false }: DictationMount): ComposerDictation | undefined {
  const raw = useOrbital(useShallow((s) => SETTING_KEYS.map((key) => s.settings[key])))
  // Re-read only when one of dictation's own settings changed, not on every settings write.
  const rawKey = JSON.stringify(raw)
  const settings = useMemo(
    () => parseDictationSettings(Object.fromEntries(SETTING_KEYS.map((key, i) => [key, raw[i]]))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rawKey],
  )
  const status = useDictationStatus(settings.enabled)
  const shown = settings.enabled && status !== null && status.available && status.enabled
  const ready = shown && status.ready

  const [editor, setEditor] = useState<Editor | null>(null)
  const [state, setState] = useState<DictationState>(IDLE)
  const [seconds, setSeconds] = useState(0)

  /** What the effects read: they run outside render, after any number of renders. */
  const live = useRef({ editor, settings, onSend, mount, scope })
  live.current = { editor, settings, onSend, mount, scope }
  /** The scope the current take started in: an answer that comes back to another one is dropped. */
  const takeScope = useRef(scope)
  const stateRef = useRef<DictationState>(IDLE)
  /** The recording being opened or running; replaced or nulled the moment it is let go. */
  const opening = useRef<Promise<Recording> | null>(null)
  const recording = useRef<Recording | null>(null)
  /** A recording whose transcription failed, for Try again. */
  const kept = useRef<Blob | null>(null)
  /** Bumped by every new transcription and every reset: an answer for an older one is dropped. */
  const take = useRef(0)
  const timers = useRef<{ window?: ReturnType<typeof setTimeout>; note?: ReturnType<typeof setTimeout>; tint?: ReturnType<typeof setTimeout> }>({})

  const dispatch = useCallback((event: DictationEvent): boolean => {
    const { settings: s, mount: m } = live.current
    const field = live.current.editor
    const result = step(stateRef.current, event, {
      autoSend: s.after === 'send' && m === 'panel',
      hasField: field !== null && !field.isDestroyed,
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
    void dictationApi.transcribe(wav).then((answer) => {
      if (!current(mine)) return
      if (answer.kind === 'text') {
        kept.current = null
        dispatch({ type: 'heard', text: answer.text })
      } else {
        kept.current = answer.kind === 'failed' ? wav : null
        dispatch({ type: 'failed', reason: answer.kind })
      }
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
        void dictationApi.warm()
        break
      case 'open-mic': {
        const { settings: s } = live.current
        if (micOwner !== null && micOwner !== resetMine) micOwner()
        micOwner = resetMine
        takeScope.current = live.current.scope
        const pending = startRecording({
          endOnPauseMs: s.endsWith === 'pause' ? s.pauseMs : null,
          onEnd: (reason) => {
            if (opening.current === pending) dispatch({ type: 'ended', reason })
          },
        })
        opening.current = pending
        setSeconds(0)
        // A take let go before its microphone opened is stopped or cancelled by
        // whoever let it go (`stop-mic`, `cancel-mic`): it is never left running.
        pending.then(
          (rec) => {
            if (opening.current === pending) recording.current = rec
          },
          () => {
            if (opening.current !== pending) return
            opening.current = null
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
          (rec) =>
            void rec.stop().then(
              (wav) => {
                if (!current(mine)) return
                if (wav) transcribe(wav)
                else dispatch({ type: 'heard', text: null })
              },
              () => {
                if (current(mine)) dispatch({ type: 'failed', reason: 'failed' })
              },
            ),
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
      case 'retranscribe':
        if (kept.current) transcribe(kept.current)
        else dispatch({ type: 'failed', reason: 'failed' })
        break
      case 'drop-recording':
        kept.current = null
        break
      case 'insert':
        if (!field || field.isDestroyed) break
        insertAtLanding(field, effect.text)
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

  // Another session or directory, the switch off or this Mac not ready, the composer gone: everything stops.
  useEffect(() => {
    if (stateRef.current.phase !== 'idle') dispatch({ type: 'reset' })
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

  // Esc ends listening and closes the send window; the next one is the panel's (83a).
  useEscapeLayer(listening || phase === 'cancel', () => dispatch({ type: 'escape' }))

  const level = useCallback(() => recording.current?.level() ?? 0, [])

  if (!shown) return undefined

  return {
    attach,
    quiet: marked,
    hint: dictationHint(phase, seconds, mount, crowded, () => dispatch({ type: 'retry' })),
    control: (
      <DictationControl
        phase={phase}
        ready={ready}
        crowded={crowded}
        onMic={() => dispatch({ type: 'press', ready })}
        onAgain={() => dispatch({ type: 'again' })}
        onCancel={() => dispatch({ type: 'cancel' })}
      />
    ),
    line: <LevelLine editor={editor} phase={phase} level={level} />,
  }
}

/** The hint line's words for a phase (83c), with the link a refusal offers; null at rest. */
function dictationHint(
  phase: DictationPhase,
  seconds: number,
  mount: 'panel' | 'dialog',
  crowded: boolean,
  retry: () => void,
): ReactNode {
  const words = (text: string, link?: { label: string; onClick: () => void }) => (
    // 83c: the hint in the words' own ink, cross-fading over 160ms (83h); a link in sky.
    <span className="min-w-0 truncate font-mono fs-10 tracking-[0.06em] text-ink-500/80 transition-colors duration-[160ms]">
      {text}
      {link && (
        <>
          {' '}
          <button
            type="button"
            onClick={link.onClick}
            className="cursor-pointer whitespace-nowrap border-0 bg-transparent p-0 font-[inherit] tracking-[inherit] text-sky"
          >
            {link.label}
          </button>
        </>
      )}
    </span>
  )
  switch (phase) {
    case 'idle':
      return null
    case 'listening':
      return words(crowded ? mmss(seconds) : `listening ${mmss(seconds)}`)
    case 'transcribing':
      return words('transcribing…')
    case 'inserted':
      return words(
        mount === 'panel' ? `added · ${chordLabel('Enter')} send` : `added · ${shortcutLabel('composer.start')} launch`,
      )
    case 'cancel':
      return words('sending in a moment')
    case 'nothing':
      return words('heard nothing, nothing added')
    case 'failed':
      return words('couldn’t transcribe it ·', { label: 'Try again', onClick: retry })
    case 'denied':
      return canOpenMicrophoneSettings()
        ? words('microphone not allowed ·', { label: 'System Settings ↗', onClick: openMicrophoneSettings })
        : words('microphone not allowed')
    case 'nomodel':
      return words('no speech model on this Mac ·', { label: 'Labs ↗', onClick: openLabs })
  }
}
