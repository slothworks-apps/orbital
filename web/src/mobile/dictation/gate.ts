import { DICTATION_REFUSALS, type DictationStatus } from '@orbital/shared/dictation'
import type { DictationResult } from '@orbital/shared/remote/tunnel'
import { osLabel } from '@orbital/shared/remote/groupWords'
import type { TranscribeAnswer } from '../../lib/dictation/api'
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

/** The machine the session runs on, as the device list knows it; `os` and `kind` null when the phone knows neither. */
export type MicDevice = { name: string; os: string | null; kind: string | null }

/** `a Linux server`, `a Windows computer`; null when the phone knows nothing of the machine's OS. */
function machineWords(device: MicDevice | null): string | null {
  if (!device?.os) return null
  return `a ${osLabel(device.os)} ${device.kind === 'headless' ? 'server' : 'computer'}`
}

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
    const runs = input.sessionId === null ? 'will run' : 'runs'
    // A Mac that cannot run the transcriber says what it lacks; otherwise the machine's OS, when the phone knows it.
    if (status.unavailableReason === 'not_apple_silicon' || status.unavailableReason === 'macos_too_old') {
      return { kind: 'off', line: 'Dictation needs a Mac with Apple silicon and macOS 13.3 or later.', act: `This session ${runs} on ${name}.` }
    }
    const what = machineWords(input.device)
    return { kind: 'off', line: 'Dictation needs a Mac.', act: what ? `This session ${runs} on ${name}, ${what}.` : `This session ${runs} on ${name}.` }
  }
  if (!status.ready) {
    // Words true of a Mac that keeps it in Labs → Dictation too: the phone updates first.
    return { kind: 'off', line: `The speech model isn’t on ${name}.`, act: `Download the model on ${name}: Dictation in Settings` }
  }
  if (input.kept !== null) return { kind: 'resting' }
  return { kind: 'ready' }
}

/** The Mac's refusals that mean it cannot transcribe as it stands: off, no model, not a Mac. */
const NOT_READY: ReadonlySet<string> = new Set(DICTATION_REFUSALS)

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
