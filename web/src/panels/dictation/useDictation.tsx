import { useMemo, type ReactNode } from 'react'
import type { Editor } from '@tiptap/core'
import { useShallow } from 'zustand/react/shallow'
import { DICTATION_SETTING, parseDictationSettings } from '@orbital/shared/dictation'
import { dictationApi } from '../../lib/dictation/api'
import { formatElapsed } from '../../lib/format'
import type { DictationPhase } from '../../lib/dictation/control'
import { useDictationStatus } from '../../lib/dictation/status'
import { canOpenMicrophoneSettings, openMicrophoneSettings } from '../../lib/desktop'
import { chordLabel, shortcutLabel } from '../../lib/keymap'
import { openSettingsSection, useOrbital } from '../../store/store'
import { useEscapeLayer } from '../../ui/escapeLayer'
import { DictationControl } from './DictationControl'
import { LevelLine } from './LevelLine'
import { useDictationCore, type DictationBackend } from './useDictationCore'

export { SEND_WINDOW_MS } from './useDictationCore'

/**
 * Dictation in one of the desktop's composers (spec
 * 2026-12-29-voice-dictation-design; artboards 83a–83c, 83j): this Mac's
 * settings and transcriber into `useDictationCore`, drawn as the hint row's
 * mic. The composer only draws what this hands it (`ComposerDictation`).
 */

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
  /** Called before a link takes the user away from the mount (Settings ↗), so the mount can keep what was typed. */
  onLeave?: () => void
}

/** Settings → Dictation, from the no-model refusal's link; `onLeave` first, since Settings replaces the mount's dialog. */
function openDictationSettings(onLeave?: () => void) {
  onLeave?.()
  openSettingsSection('dictation')
}

const SETTING_KEYS = Object.values(DICTATION_SETTING)

export function useDictation({ scope, mount, onSend, crowded = false, onLeave }: DictationMount): ComposerDictation | undefined {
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

  const { state, dispatch, attach, editor, seconds, level } = useDictationCore({
    scope,
    shown,
    autoSend: settings.after === 'send' && mount === 'panel',
    endOnPauseMs: settings.endsWith === 'pause' ? settings.pauseMs : null,
    onSend,
    backend: DESKTOP_BACKEND,
  })

  const { phase } = state
  const listening = phase === 'listening'
  const marked = listening || phase === 'transcribing'

  // Esc ends listening and closes the send window; the next one is the panel's (83a).
  useEscapeLayer(listening || phase === 'cancel', () => dispatch({ type: 'escape' }))

  if (!shown) return undefined

  return {
    attach,
    quiet: marked,
    hint: dictationHint(phase, seconds, mount, crowded, () => dispatch({ type: 'retry' }), onLeave),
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

/** This Mac's own transcriber, over its routes. */
const DESKTOP_BACKEND: DictationBackend = {
  transcribe: (wav) => dictationApi.transcribe(wav),
  warm: () => void dictationApi.warm(),
}

/** The hint line's words for a phase (83c), with the link a refusal offers; null at rest. */
function dictationHint(
  phase: DictationPhase,
  seconds: number,
  mount: 'panel' | 'dialog',
  crowded: boolean,
  retry: () => void,
  onLeave: (() => void) | undefined,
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
      return words(crowded ? formatElapsed(seconds * 1000) : `listening ${formatElapsed(seconds * 1000)}`)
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
      return words('no speech model on this Mac ·', { label: 'Settings ↗', onClick: () => openDictationSettings(onLeave) })
    case 'dropped':
      // Not drawn on the canvas: the words of 83c's notes, for a take the switch let go.
      return words('switched away, the dictation was discarded')
  }
}
