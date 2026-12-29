import type { DictationStatus } from '@orbital/shared/dictation'
import type { DictationResult } from '@orbital/shared/remote/tunnel'
import { osLabel } from '@orbital/shared/remote/groupWords'
import type { TranscribeAnswer } from '../../lib/dictation/api'
import type { DictationEvent, DictationPhase } from '../../lib/dictation/control'
import type { KeptMeta } from './keptRecording'

/**
 * What the phone's mic shows for a session (artboards 83d, 83e; spec
 * 2026-12-29-voice-dictation-design § Phone), and what the Mac's answer to
 * a recording means for it. Pure, so the rules are tested apart from the
 * screens.
 */

export type PhoneMic =
  /** Not offered: the switch off, or a Mac too old to transcribe for the phone. */
  | { kind: 'none' }
  /** Grey, and a tap says why: the session's machine cannot transcribe as it stands. */
  | { kind: 'off'; line: string; act: string }
  /** A recording waits for Try again or Discard: the mic rests until then, so recordings do not pile up. */
  | { kind: 'resting' }
  | { kind: 'ready' }

/** The machine the session runs on, as the device list knows it. */
export type MicDevice = { name: string; os: string; kind: string }

export function phoneMic(input: {
  /** The group's Labs switch, as the phone last read it. */
  enabled: boolean
  /** The session's machine runs a release with dictation for the phone (`MAC_FEATURES.dictation`). */
  serves: boolean
  /** This phone's native shell has the microphone permission (`shellRecords`). */
  shell: boolean
  /** That machine's `GET /api/dictation`; null until it answered. */
  status: DictationStatus | null
  device: MicDevice | null
  kept: KeptMeta | null
  /** The session; null in New session, before it exists. */
  sessionId: string | null
}): PhoneMic {
  const { status } = input
  if (!input.enabled || !input.serves || !input.shell || status === null || !status.enabled) return { kind: 'none' }
  // A model on another Mac of the group does not count: only the session's own (83e).
  const name = input.device?.name ?? 'this Mac'
  if (!status.available) {
    const what = `${osLabel(input.device?.os ?? '')} ${input.device?.kind === 'server' ? 'server' : 'computer'}`
    const runs = input.sessionId === null ? 'will run' : 'runs'
    return { kind: 'off', line: 'Dictation needs a Mac.', act: `This session ${runs} on ${name}, a ${what.trim()}.` }
  }
  if (!status.ready) {
    return { kind: 'off', line: `The speech model isn’t on ${name}.`, act: `Download the model on ${name}: Settings → Labs` }
  }
  if (input.kept !== null) return { kind: 'resting' }
  return { kind: 'ready' }
}

/** The Mac's refusals that mean it cannot transcribe as it stands: off, no model, not a Mac. */
const NOT_READY = new Set(['off', 'not_ready', 'unavailable'])

/**
 * The Mac's answer as the composer's dictation reads it. Only a failure of
 * the Mac's transcriber keeps the recording for Try again; a refusal that
 * sending it again cannot mend (no `sessions` grant, too large, a Mac that
 * does not transcribe) lets it go.
 */
export function phoneAnswer(result: DictationResult): TranscribeAnswer {
  if ('text' in result) return { kind: 'text', text: result.text }
  if (NOT_READY.has(result.error)) return { kind: 'not_ready' }
  if (result.error === 'failed') return { kind: 'failed' }
  return { kind: 'failed', keep: false }
}

/** A recording that never got an answer — the relay or the Mac unreachable, the wait run out: it is kept. */
export function phoneFailure(_err: unknown): TranscribeAnswer {
  return { kind: 'failed' }
}

/**
 * The app went to the background (the screen locked, another app, a call):
 * a take that listens ends as if interrupted — what was heard is
 * transcribed and inserted, and never sent on its own (83e CAME BACK TO THE
 * APP). The WebView cannot keep the microphone in the background anyway.
 */
export function leaveEvent(phase: DictationPhase): DictationEvent | null {
  return phase === 'listening' ? { type: 'ended', reason: 'interrupted' } : null
}
