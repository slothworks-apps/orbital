import { swatch } from '../../lib/palette'
import { formatContextWindow } from '../../lib/format'
import { contextWindowFor } from '../../lib/models'
import type { ApiSession, OrbitalModel } from '../../lib/types'
import { contextFractionFor } from '../../lib/usage'

/**
 * The phone's context readout and sheet (spec 2026-10-05-mobile-next § 5;
 * canvas 10k, 10l). Pure; `session/useContextReadout.tsx` and
 * `ContextSheet.tsx` draw it.
 *
 * The fill gets brighter, never warmer: three steps of one neutral ink, the
 * Plan limits fill scale, at the canvas's two thresholds. The desktop's own
 * context thresholds and colours are a Mac setting and do not apply here.
 */

/** Canvas 10l "brighter from 80%". */
export const CONTEXT_BRIGHTER_AT = 0.8
/** Canvas 10l "full ink from 95%". */
export const CONTEXT_FULL_INK_AT = 0.95

export type PhoneContextLevel = 'normal' | 'brighter' | 'full'

/** Canvas 10k/10l `ctxRing`: the three inks of the fill, and its track. */
export const CONTEXT_INK: Record<PhoneContextLevel, string> = {
  normal: swatch('line', 0.42),
  brighter: swatch('ink-400', 0.72),
  full: swatch('ink-100'),
}
export const CONTEXT_TRACK = swatch('line', 0.1)
const RING_INK = swatch('line', 0.62)
const RING_TRACK = swatch('line', 0.16)

export function phoneContextLevel(fraction: number): PhoneContextLevel {
  if (fraction >= CONTEXT_FULL_INK_AT) return 'full'
  if (fraction >= CONTEXT_BRIGHTER_AT) return 'brighter'
  return 'normal'
}

export interface ContextReading {
  /** Tokens in the context as last measured; null before the first turn is measured. */
  used: number | null
  /** The model's window; null when the phone does not genuinely know it. */
  window: number | null
  /** The fill, clamped to 0..1 — a context above its window draws full. Null without both numbers. */
  fill: number | null
  /** Whole percent of the window as measured, unclamped (the sheet's "· 64%"). */
  percent: number | null
  level: PhoneContextLevel
}

/**
 * What the readout reads, or null where it is not drawn at all: a terminal
 * session's context is never measured (spec § 8 Decision 1).
 */
export function contextReading(
  session: ApiSession,
  models: OrbitalModel[],
  learned: Record<string, number> = {},
): ContextReading | null {
  if (session.source === 'terminal') return null
  const raw = session.contextUsedTokens
  const used = raw != null && Number.isFinite(raw) ? raw : null
  const found = contextWindowFor(session, models, learned)
  const window = found !== null && found > 0 ? found : null
  const fill = contextFractionFor(session, models, learned)
  // Floored, so the number never reads a threshold the ink has not reached.
  const percent = used !== null && window !== null ? Math.floor((used / window) * 100) : null
  return { used, window, fill, percent, level: phoneContextLevel(fill ?? 0) }
}

/** The session details' "311k of 1M"; without a window only what is used. */
export function usedOfWindow(reading: ContextReading): string {
  if (reading.used === null) return 'Not measured yet'
  // Rounded to the k, as 10k prints it; `formatContextWindow` is that form.
  const used = formatContextWindow(reading.used)
  return reading.window === null ? used : `${used} of ${formatContextWindow(reading.window)}`
}

const exact = (n: number) => n.toLocaleString('en-US')

/** The sheet's headline (10l): "640,212" and "of 1,000,000 tokens · 64%". */
export function sheetHeadline(reading: ContextReading): { used: string; rest: string } {
  const used = reading.used === null ? '—' : exact(reading.used)
  if (reading.window === null) return { used, rest: 'tokens' }
  const of = `of ${exact(reading.window)} tokens`
  return { used, rest: reading.percent === null ? of : `${of} · ${reading.percent}%` }
}

/**
 * The ring's fill: the level's ink up to the fill, the track after it. No
 * ring without a window; an empty one while unmeasured.
 */
export function ringGradient(reading: ContextReading): string | null {
  if (reading.window === null) return null
  const pct = Math.round((reading.fill ?? 0) * 1000) / 10
  // Canvas 89a: the ring stands without its numbers, so its fill and track are a step stronger than the sheet's bar.
  const ink = reading.level === 'normal' ? RING_INK : CONTEXT_INK[reading.level]
  return `conic-gradient(${ink} 0 ${pct}%,${RING_TRACK} ${pct}%)`
}
