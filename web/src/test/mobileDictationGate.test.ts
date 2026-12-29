import { describe, expect, it } from 'vitest'
import type { DictationStatus } from '@orbital/shared/dictation'
import { TunnelError } from '@orbital/shared/remote/tunnel'
import { IDLE, step, type DictationContext, type DictationEvent, type DictationState } from '../lib/dictation/control'
import { leaveEvent, phoneAnswer, phoneFailure, phoneMic } from '../mobile/dictation/gate'
import { MAC_FEATURES, macSupports } from '../mobile/version'

const status = (over: Partial<DictationStatus> = {}): DictationStatus => ({
  available: true,
  enabled: true,
  ready: true,
  model: 'large-v3-turbo-q5_0',
  assets: { state: 'present', received: 1, total: 1 },
  running: false,
  ...over,
})

const MAC = { name: 'studio-mbp', os: 'macos', kind: 'desktop' }
const LINUX = { name: 'build-01', os: 'linux', kind: 'server' }
const base = { enabled: true, serves: true, shell: true, status: status(), device: MAC, kept: null, sessionId: 's1' }

describe('the phone mic', () => {
  it('is not there against a Mac older than dictation, or with the switch off', () => {
    expect(phoneMic({ ...base, serves: false }).kind).toBe('none')
    expect(phoneMic({ ...base, enabled: false }).kind).toBe('none')
    // A bundle ahead of its shell: no microphone permission in the app yet.
    expect(phoneMic({ ...base, shell: false }).kind).toBe('none')
    // The Mac's own status says off: the switch has not reached the phone yet.
    expect(phoneMic({ ...base, status: status({ enabled: false }) }).kind).toBe('none')
  })

  it('is gated on the first desktop release that transcribes for the phone', () => {
    expect(macSupports('dictation', '0.56.1')).toBe(false)
    expect(macSupports('dictation', MAC_FEATURES.dictation)).toBe(true)
  })

  it('is grey on a Mac without the model, and says where to download it', () => {
    const mic = phoneMic({ ...base, status: status({ ready: false }) })
    expect(mic).toEqual({
      kind: 'off',
      line: 'The speech model isn’t on studio-mbp.',
      act: 'Download the model on studio-mbp: Settings → Labs',
    })
  })

  it('is grey for a session on a machine that is not a Mac', () => {
    const mic = phoneMic({ ...base, device: LINUX, status: status({ available: false, ready: false }) })
    expect(mic).toEqual({ kind: 'off', line: 'Dictation needs a Mac.', act: 'This session runs on build-01, a Linux server.' })
    const before = phoneMic({ ...base, device: LINUX, status: status({ available: false, ready: false }), sessionId: null })
    expect(before.kind === 'off' && before.act).toBe('This session will run on build-01, a Linux server.')
  })

  it('rests while a recording waits for Try again or Discard, wherever it was made', () => {
    expect(phoneMic({ ...base, kept: { sessionId: 's1', seconds: 3, at: 0, why: 'unreached' as const } }).kind).toBe('resting')
    expect(phoneMic({ ...base, kept: { sessionId: 's2', seconds: 3, at: 0, why: 'unreached' as const } }).kind).toBe('resting')
  })

  it('is ready otherwise', () => {
    expect(phoneMic(base).kind).toBe('ready')
  })
})

describe("the Mac's answer to a recording", () => {
  it('is the text, or not ready for a Mac that cannot transcribe as it stands', () => {
    expect(phoneAnswer({ text: 'ahoj' })).toEqual({ kind: 'text', text: 'ahoj' })
    for (const error of ['off', 'not_ready', 'unavailable']) expect(phoneAnswer({ error })).toEqual({ kind: 'not_ready' })
  })

  it('keeps the recording when the Mac failed or could not be reached, and not when sending it again cannot help', () => {
    expect(phoneAnswer({ error: 'failed' })).toEqual({ kind: 'failed' })
    for (const reason of ['offline', 'timeout', 'lost', 'bye'] as const) {
      expect(phoneFailure(new TunnelError(reason))).toEqual({ kind: 'failed' })
    }
    for (const error of ['forbidden', 'too_large', 'not_image']) expect(phoneAnswer({ error })).toEqual({ kind: 'failed', keep: false })
  })
})

describe('leaving the app', () => {
  const SEND: DictationContext = { autoSend: true, hasField: true }
  const run = (events: (DictationEvent | null)[], from: DictationState = IDLE) => {
    let state = from
    const effects: string[] = []
    for (const event of events) {
      if (!event) continue
      const next = step(state, event, SEND)
      state = next.state
      effects.push(...next.effects.map((e) => e.type))
    }
    return { state, effects }
  }

  it('ends a take that listens and transcribes it, and the text is never sent on its own, even with send when done', () => {
    const listening = run([{ type: 'press', ready: true }]).state
    const left = run([leaveEvent(listening.phase), { type: 'heard', text: 'cut where you left' }], listening)
    expect(left.effects).toEqual(['stop-mic', 'insert'])
    expect(left.state.phase).toBe('inserted')
  })

  it('leaves everything else as it is', () => {
    for (const phase of ['idle', 'transcribing', 'inserted', 'cancel', 'failed'] as const) expect(leaveEvent(phase)).toBeNull()
  })
})
