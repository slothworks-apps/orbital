/**
 * How loud the microphone is, as the composer shows it, and when speech has
 * been heard and has paused. Values from artboard 83h (spec
 * 2026-12-29-voice-dictation-design, Global Constraints).
 */

/** At or below this the level is 0: the room, not a voice. */
export const LEVEL_GATE_DB = -50
/** At or above this the level is 1. */
export const LEVEL_CAP_DB = -12
/** The time constant of a rising level. */
export const LEVEL_ATTACK_MS = 90
/** The time constant of a falling level. */
export const LEVEL_RELEASE_MS = 320

/** A falling level below this is 0: the release only approaches 0, and the gate means a real zero. */
const LEVEL_FLOOR = 1e-4

/** How long sound must stay above `LEVEL_GATE_DB` to count as speech: a click or a bump does not. */
export const SPEECH_MIN_MS = 120

/** The RMS of `samples` in dBFS; −Infinity for silence or no samples. */
export function rmsDb(samples: Float32Array): number {
  if (samples.length === 0) return -Infinity
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  const rms = Math.sqrt(sum / samples.length)
  return rms > 0 ? 20 * Math.log10(rms) : -Infinity
}

/** The level a steady `rmsDb` settles at: 0 to 1, linear in dB from `LEVEL_GATE_DB` to `LEVEL_CAP_DB`. */
function target(rmsDb: number): number {
  if (!(rmsDb > LEVEL_GATE_DB)) return 0
  return Math.min(1, (rmsDb - LEVEL_GATE_DB) / (LEVEL_CAP_DB - LEVEL_GATE_DB))
}

/**
 * The smoothed level after `dtMs` of input at `rmsDb`, from `prev`: it moves
 * toward the target with the time constant `LEVEL_ATTACK_MS` when rising and
 * `LEVEL_RELEASE_MS` when falling, the same whatever the frame size.
 */
export function levelFromRms(rmsDb: number, prev: number, dtMs: number): number {
  const goal = target(rmsDb)
  if (goal === prev || !(dtMs > 0)) return prev
  const tau = goal > prev ? LEVEL_ATTACK_MS : LEVEL_RELEASE_MS
  const next = prev + (goal - prev) * (1 - Math.exp(-dtMs / tau))
  return goal === 0 && next < LEVEL_FLOOR ? 0 : next
}

export type SpeechTracker = {
  /** Takes `dtMs` of input at `rmsDb`; true when it completes a pause after speech. */
  push(rmsDb: number, dtMs: number): boolean
  /** Whether speech has been heard since the start or the last reset. */
  heard(): boolean
  reset(): void
}

/**
 * Speech is sound above `LEVEL_GATE_DB` for `SPEECH_MIN_MS` running; a pause
 * is `endOnPauseMs` below the gate after it. Before speech, silence never
 * ends anything. It reads the gate, not the smoothed level, so the release's
 * tail does not lengthen the pause.
 */
export function createSpeechTracker(endOnPauseMs: number | null): SpeechTracker {
  let heard = false
  let loudMs = 0
  let quietMs = 0
  return {
    push(rmsDb, dtMs) {
      if (target(rmsDb) > 0) {
        loudMs += dtMs
        quietMs = 0
        if (loudMs >= SPEECH_MIN_MS) heard = true
        return false
      }
      loudMs = 0
      if (!heard || endOnPauseMs === null) return false
      const before = quietMs
      quietMs += dtMs
      return before < endOnPauseMs && quietMs >= endOnPauseMs
    },
    heard: () => heard,
    reset() {
      heard = false
      loudMs = 0
      quietMs = 0
    },
  }
}
