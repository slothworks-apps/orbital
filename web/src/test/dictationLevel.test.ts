import { describe, expect, it } from 'vitest'
import {
  LEVEL_ATTACK_MS, LEVEL_CAP_DB, LEVEL_GATE_DB, LEVEL_RELEASE_MS, SPEECH_MIN_MS,
  createSpeechTracker, levelFromRms, rmsDb,
} from '../lib/dictation/level'

/** The level after `ms` of a steady input, fed in frames of `stepMs`. */
function settle(db: number, prev: number, ms: number, stepMs = 10): number {
  let level = prev
  for (let t = 0; t < ms; t += stepMs) level = levelFromRms(db, level, stepMs)
  return level
}

describe('levelFromRms', () => {
  it('is 0 below the gate, and stays 0', () => {
    expect(levelFromRms(LEVEL_GATE_DB - 1, 0, 16)).toBe(0)
    expect(settle(LEVEL_GATE_DB - 10, 0, 5000)).toBe(0)
    expect(levelFromRms(-Infinity, 0, 16)).toBe(0)
    expect(levelFromRms(Number.NaN, 0, 16)).toBe(0)
  })

  it('is 1 at the cap and above it', () => {
    expect(levelFromRms(LEVEL_CAP_DB, 1, 16)).toBe(1)
    expect(levelFromRms(0, 1, 16)).toBe(1)
    expect(settle(LEVEL_CAP_DB, 0, 5000)).toBeCloseTo(1, 6)
  })

  it('sits between the gate and the cap in proportion to the dB', () => {
    const mid = (LEVEL_GATE_DB + LEVEL_CAP_DB) / 2
    expect(settle(mid, 0, 5000)).toBeCloseTo(0.5, 6)
  })

  it('rises to 63 % in the attack time, whatever the frame size', () => {
    expect(levelFromRms(LEVEL_CAP_DB, 0, LEVEL_ATTACK_MS)).toBeCloseTo(1 - Math.exp(-1), 6)
    expect(settle(LEVEL_CAP_DB, 0, LEVEL_ATTACK_MS)).toBeCloseTo(1 - Math.exp(-1), 6)
  })

  it('falls to 37 % in the release time, slower than it rises', () => {
    expect(levelFromRms(LEVEL_GATE_DB - 1, 1, LEVEL_RELEASE_MS)).toBeCloseTo(Math.exp(-1), 6)
    expect(settle(-90, 1, LEVEL_RELEASE_MS, 8)).toBeCloseTo(Math.exp(-1), 6)
  })

  it('holds still over no time', () => {
    expect(levelFromRms(LEVEL_CAP_DB, 0.3, 0)).toBe(0.3)
  })
})

describe('rmsDb', () => {
  it('is 0 dBFS for a full-scale square and -Infinity for silence', () => {
    expect(rmsDb(new Float32Array([1, -1, 1, -1]))).toBeCloseTo(0, 6)
    expect(rmsDb(new Float32Array(8))).toBe(-Infinity)
    expect(rmsDb(new Float32Array(0))).toBe(-Infinity)
  })

  it('is -20 dBFS for a square at a tenth of full scale', () => {
    expect(rmsDb(new Float32Array([0.1, -0.1]))).toBeCloseTo(-20, 5)
  })
})

describe('createSpeechTracker', () => {
  const loud = LEVEL_CAP_DB
  const quiet = LEVEL_GATE_DB - 10
  const pause = 1000

  function feed(t: ReturnType<typeof createSpeechTracker>, db: number, ms: number, stepMs = 10): boolean {
    let ended = false
    for (let i = 0; i < ms; i += stepMs) ended = t.push(db, stepMs) || ended
    return ended
  }

  it('has heard nothing until sound stays above the gate for the minimum', () => {
    const t = createSpeechTracker(pause)
    feed(t, loud, SPEECH_MIN_MS - 10)
    expect(t.heard()).toBe(false)
    feed(t, loud, 10)
    expect(t.heard()).toBe(true)
  })

  it('does not count a click shorter than the minimum, even repeated', () => {
    const t = createSpeechTracker(pause)
    for (let i = 0; i < 20; i++) {
      feed(t, loud, SPEECH_MIN_MS / 2)
      feed(t, quiet, 100)
    }
    expect(t.heard()).toBe(false)
  })

  it('never ends on a pause before speech, however long the silence', () => {
    const t = createSpeechTracker(pause)
    expect(feed(t, quiet, pause * 10)).toBe(false)
  })

  it('ends after the pause once speech was heard', () => {
    const t = createSpeechTracker(pause)
    feed(t, loud, SPEECH_MIN_MS * 2)
    expect(feed(t, quiet, pause - 10)).toBe(false)
    expect(feed(t, quiet, 10)).toBe(true)
  })

  it('starts the pause again when speech resumes', () => {
    const t = createSpeechTracker(pause)
    feed(t, loud, SPEECH_MIN_MS * 2)
    feed(t, quiet, pause - 100)
    feed(t, loud, 20)
    expect(feed(t, quiet, pause - 10)).toBe(false)
  })

  it('never ends without a pause setting', () => {
    const t = createSpeechTracker(null)
    feed(t, loud, SPEECH_MIN_MS * 2)
    expect(feed(t, quiet, 60_000, 100)).toBe(false)
    expect(t.heard()).toBe(true)
  })

  it('forgets everything on reset', () => {
    const t = createSpeechTracker(pause)
    feed(t, loud, SPEECH_MIN_MS * 2)
    feed(t, quiet, pause / 2)
    t.reset()
    expect(t.heard()).toBe(false)
    expect(feed(t, quiet, pause * 2)).toBe(false)
  })
})
