import { useEffect, useMemo, useRef, useState } from 'react'
import { Capacitor } from '@capacitor/core'
import { DICTATION_SETTING } from '@orbital/shared/dictation'
import { TunnelError } from '@orbital/shared/remote/tunnel'
import type { DictationPhase } from '../../lib/dictation/control'
import type { ComposerDictation } from '../../panels/dictation/useDictation'
import { useDictationCore, type DictationBackend, type DictationKeeper } from '../../panels/dictation/useDictationCore'
import { LevelLine } from '../../panels/dictation/LevelLine'
import { useOrbital } from '../../store/store'
import { useMobile } from '../state'
import { clientRef, type DictationTarget } from '../transport/clientRef'
import { groupRef } from '../transport/groupRef'
import { deviceSupports, defaultSupports } from '../version'
import { leaveEvent, phoneAnswer, phoneFailure, phoneMic, type MicDevice, type PhoneMic } from './gate'
import { micTap } from './haptics'
import { keptRecording, sessionKeeper, useKeptRecording, type KeptMeta, type KeptWhy } from './keptRecording'
import { loadPhoneDictationSettings, usePhoneDictationSettings } from './settings'
import { readMachineDictation, useMachineDictationStatus, warmMachineDictation } from './status'

/**
 * Dictation in one of the phone's composers (artboards 83d, 83e, 83j; spec
 * 2026-12-29-voice-dictation-design § Phone): the session's own Mac
 * transcribes, over the relay; this phone's settings say how a take ends
 * and what follows it; a recording that could not be transcribed is kept on
 * the phone (`keptRecording`). Runs `useDictationCore`, as the desktop's
 * composers do, and hands the phone's screens what to draw.
 */

/** 83d INSERTED: Record again, the mic and Send ignore taps this long after the text lands, so a late second tap does nothing. */
export const INSERTED_GUARD_MS = 600

export type PhoneDictationMount =
  | {
      kind: 'session'
      sessionId: string
      /** The session screen's own send, for send when done once its window ran out. */
      onSend: () => void
    }
  /** New session's First prompt: the machine it will run on (null: the default member); never sends (83j). */
  | { kind: 'first'; machine: string | null }

/** What a phone screen draws for dictation; null where dictation does not show. */
export type PhoneDictation = {
  /** For the shared composer: its editor, the level line, the placeholder stepping aside. */
  composer: ComposerDictation
  mic: PhoneMic
  phase: DictationPhase
  seconds: number
  /** The line above the field: a refusal, why the mic is grey, the send window, a take cut by leaving. */
  line: { text: string; act?: string; retry?: boolean } | null
  /** This session's recording that waits for Try again or Discard. */
  kept: KeptMeta | null
  /** The name of the machine that transcribes. */
  machineName: string
  onMic(): void
  onAgain(): void
  onCancel(): void
  onRetry(): void
  onDiscard(): void
  /** Within `INSERTED_GUARD_MS` of the text landing: the row's taps do nothing. */
  guarded(): boolean
}

/**
 * Whether this phone's shell can record: the microphone permission came in
 * the same native build as the haptics plugin, so a bundle that runs ahead
 * of an older shell (over the air) finds the plugin missing and offers no
 * mic. In a browser (the website's demo) there is no shell to ask.
 */
export function shellRecords(): boolean {
  return !Capacitor.isNativePlatform() || Capacitor.isPluginAvailable('Haptics')
}

/** The machine a session runs on: the one that listed it, else the one it names. */
function ownerOf(sessionId: string): string | null {
  return groupRef.current?.federation.ownerOf(sessionId) ?? useOrbital.getState().sessions[sessionId]?.machine?.id ?? null
}

/** Why a refusal that keeps nothing was refused, in the words of the line above the field. */
type Refusal = 'forbidden' | 'too_large' | 'other'

function refusalLine(refusal: Refusal, name: string): string {
  if (refusal === 'forbidden') return `This phone isn’t allowed to dictate to ${name}.`
  if (refusal === 'too_large') return `The recording was too long for ${name}.`
  return `${name} couldn’t transcribe it.`
}

function deniedLine(): string {
  return Capacitor.getPlatform() === 'ios'
    ? 'Orbital can’t use the microphone — allow it in iOS Settings.'
    : 'Orbital can’t use the microphone — allow it in Android settings.'
}

export function usePhoneDictation(mount: PhoneDictationMount): PhoneDictation | null {
  const enabled = useOrbital((s) => s.settings[DICTATION_SETTING.enabled] === 'true')
  const settings = usePhoneDictationSettings()
  const sessionId = mount.kind === 'session' ? mount.sessionId : null
  const owner = useOrbital((s) => (sessionId === null ? null : (s.sessions[sessionId]?.machine?.id ?? null)))
  const machine = mount.kind === 'first' ? mount.machine : (ownerOf(mount.sessionId) ?? owner)
  const devices = useMobile((s) => s.devices)
  const macVersion = useMobile((s) => s.macVersion)
  const macName = useMobile((s) => s.macName)
  const serves = machine !== null ? deviceSupports('dictation', machine, devices) : defaultSupports('dictation', macVersion)
  const view = machine !== null ? devices.find((d) => d.id === machine) : undefined
  const device: MicDevice = view
    ? { name: view.name, os: view.os, kind: view.kind }
    : { name: macName ?? 'this Mac', os: 'macos', kind: 'desktop' }
  const status = useMachineDictationStatus(machine, enabled && serves)
  const keptAny = useKeptRecording((s) => s.kept)
  const mic = phoneMic({ enabled, serves, shell: shellRecords(), status, device, kept: keptAny, sessionId })
  const shown = mic.kind !== 'none'
  const ready = mic.kind === 'ready'

  const [offShown, setOffShown] = useState(false)
  const [leftApp, setLeftApp] = useState(false)
  const [refusal, setRefusal] = useState<Refusal | null>(null)
  const insertedAt = useRef(0)

  useEffect(() => {
    void loadPhoneDictationSettings()
    void keptRecording.load()
  }, [])

  const target: DictationTarget = mount.kind === 'session' ? { sessionId: mount.sessionId } : { machine: mount.machine }
  const live = useRef({ target, machine, sessionId })
  live.current = { target, machine, sessionId }
  /** Why the last recording that got no text failed, for the keeper and the line. */
  const lastWhy = useRef<KeptWhy>('unreached')

  const backend = useMemo<DictationBackend>(
    () => ({
      async transcribe(wav) {
        const bytes = new Uint8Array(await wav.arrayBuffer())
        try {
          const result = await clientRef.putDictation(bytes, live.current.target)
          const answer = phoneAnswer(result)
          lastWhy.current = 'failed'
          if (answer.kind === 'failed' && answer.keep === false && 'error' in result) {
            setRefusal(result.error === 'forbidden' || result.error === 'too_large' ? result.error : 'other')
          }
          return answer
        } catch (err) {
          lastWhy.current = err instanceof TunnelError ? 'unreached' : 'failed'
          return phoneFailure(err)
        }
      },
      warm() {
        warmMachineDictation(live.current.machine)
        // The status is read again too: a model downloaded meanwhile lights the mic.
        void readMachineDictation(live.current.machine)
      },
    }),
    [],
  )

  // A session's failed recording waits on the phone, through restarts; Discard or a
  // transcription that worked lets it go, nothing else. New session has no session to
  // keep it for: it waits in memory, as on the desktop.
  const keeper = useMemo<DictationKeeper | undefined>(
    () =>
      mount.kind !== 'session'
        ? undefined
        : sessionKeeper(keptRecording, () => live.current.sessionId, () => lastWhy.current),
    [mount.kind],
  )

  const core = useDictationCore({
    scope: sessionId ?? `first:${machine ?? ''}`,
    shown,
    // Never on New session, whatever the setting says (83j).
    autoSend: settings.after === 'send' && mount.kind === 'session',
    endOnPauseMs: settings.endsWith === 'pause' ? settings.pauseMs : null,
    onSend: mount.kind === 'session' ? mount.onSend : undefined,
    backend,
    keeper,
    onMic: micTap,
    onEnded: (reason) => {
      if (reason === 'interrupted') setLeftApp(true)
    },
  })
  const { state, dispatch } = core
  const { phase } = state

  // 83e: leaving the app (or a call taking the audio) ends the take as a cut one.
  useEffect(() => {
    if (phase !== 'listening') return
    const onHidden = () => {
      if (document.visibilityState !== 'hidden') return
      const event = leaveEvent(phase)
      if (!event) return
      setLeftApp(true)
      dispatch(event)
    }
    document.addEventListener('visibilitychange', onHidden)
    return () => document.removeEventListener('visibilitychange', onHidden)
  }, [phase, dispatch])

  useEffect(() => {
    if (phase === 'inserted' || phase === 'cancel') insertedAt.current = Date.now()
    // The words of a take cut by leaving stay until the next one starts or the text is the user's.
    if (phase === 'listening' || phase === 'idle') setLeftApp(false)
    if (phase !== 'failed') setRefusal(null)
  }, [phase])

  // The grey mic's line goes once the mic is no longer grey.
  useEffect(() => {
    if (mic.kind !== 'off' && mic.kind !== 'resting') setOffShown(false)
  }, [mic.kind])

  if (!shown) return null

  const kept = keptAny !== null && keptAny.sessionId === sessionId ? keptAny : null
  const name = device.name

  const line = ((): PhoneDictation['line'] => {
    if (mic.kind === 'off') return offShown ? { text: mic.line, act: mic.act } : null
    // Resting for a recording another session holds: a tap says where it waits.
    if (mic.kind === 'resting' && !kept) {
      return offShown ? { text: 'A recording that wasn’t sent waits in another session.', act: 'Try again or discard it there to dictate here.' } : null
    }
    switch (phase) {
      case 'cancel':
        return { text: 'Sending in a moment' }
      case 'nothing':
        return { text: 'Heard nothing, nothing added.' }
      case 'denied':
        return { text: deniedLine() }
      case 'nomodel':
        return { text: `The speech model isn’t on ${name}.`, act: `Download the model on ${name}: Settings → Labs` }
      case 'failed':
        // A session's kept recording has its card. Otherwise: a refusal sending again cannot
        // mend, or New session's recording, held in memory for Try again.
        if (kept) return null
        if (refusal) return { text: refusalLine(refusal, name) }
        return { text: lastWhy.current === 'unreached' ? `${name} couldn’t be reached.` : `${name} couldn’t transcribe it.`, retry: true }
      case 'inserted':
        return leftApp ? { text: 'Recording ended when you left the app.' } : null
      default:
        return null
    }
  })()

  const guarded = () => Date.now() - insertedAt.current < INSERTED_GUARD_MS

  return {
    composer: {
      attach: core.attach,
      quiet: phase === 'listening' || phase === 'transcribing',
      hint: null,
      control: null,
      line: <LevelLine editor={core.editor} phase={phase} level={core.level} />,
    },
    mic,
    phase,
    seconds: core.seconds,
    line,
    kept,
    machineName: name,
    guarded,
    onMic() {
      if (mic.kind === 'off') {
        // 83e: the line shows after a tap and goes with the next one.
        setOffShown((shownNow) => !shownNow)
        return
      }
      if (mic.kind === 'resting') {
        if (!kept) setOffShown((shownNow) => !shownNow)
        return
      }
      if (guarded()) return
      dispatch({ type: 'press', ready })
    },
    onAgain() {
      if (!guarded()) dispatch({ type: 'again' })
    },
    onCancel() {
      dispatch({ type: 'cancel' })
    },
    onRetry() {
      if (phase !== 'failed') dispatch({ type: 'restore' })
      dispatch({ type: 'retry' })
    },
    onDiscard() {
      void keptRecording.discard()
      if (phase === 'failed') dispatch({ type: 'edited' })
    },
  }
}
