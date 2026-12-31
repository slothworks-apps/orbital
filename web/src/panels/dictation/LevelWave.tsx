import { useEffect, useRef } from 'react'
import type { DictationPhase } from '../../lib/dictation/control'
import { LEVEL_RELEASE_MS } from '../../lib/dictation/level'
import { prefersReducedMotion } from '../../ui/usePresence'
import { TRAVEL_PER_S, levelWave } from './LevelLine'

const EASE = 'cubic-bezier(.2,.8,.2,1)'
/** 83h: Line in, line out. */
const LINE_IN_MS = 320
const LINE_OUT_MS = 160

/**
 * The microphone's level line in a box of its own: the phone's stage (83d)
 * and Houston's field (`Feature - Houston` 88c, 88g). Over an editor's text
 * it is `LevelLine`. Drawn every frame while it shows, written to the DOM,
 * never through state.
 */
export function LevelWave({ phase, level, className }: {
  phase: DictationPhase
  level: () => number
  /** Its box: place and size. */
  className?: string
}) {
  const path = useRef<SVGPathElement | null>(null)
  const listening = phase === 'listening'
  const shown = listening || phase === 'transcribing'
  useEffect(() => {
    const node = path.current
    if (!shown || !node) return
    const reduced = prefersReducedMotion()
    let frame = 0
    let last = performance.now()
    let travel = 0
    let drawn = 0
    const tick = (now: number) => {
      const dt = Math.min(60, now - last)
      last = now
      travel += (dt / 1000) * TRAVEL_PER_S
      // 83h reduced motion: the level stays 0, a flat line.
      drawn = reduced ? 0 : listening ? level() : drawn * Math.exp(-dt / LEVEL_RELEASE_MS)
      node.setAttribute('d', levelWave(drawn, travel))
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [shown, listening, level])
  return (
    <svg
      aria-hidden
      viewBox="0 0 400 100"
      preserveAspectRatio="none"
      className={`pointer-events-none block overflow-visible ${className ?? ''}`}
    >
      <g
        className="motion-reduce:!transition-none"
        style={{
          opacity: listening ? 1 : shown ? 'var(--dictation-settled)' : 0,
          transform: `scaleX(${shown ? 1 : 0})`,
          transformOrigin: '100% 50%',
          transformBox: 'view-box',
          transition: listening
            ? `transform ${LINE_IN_MS}ms ${EASE}, opacity 120ms ease`
            : shown
              ? `opacity ${LINE_OUT_MS}ms ease`
              : `opacity ${LINE_OUT_MS}ms ease, transform 0ms linear ${LINE_OUT_MS}ms`,
        }}
      >
        <path ref={path} d={levelWave(0, 0)} fill="none" className="stroke-accent" strokeWidth={1.7} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </g>
    </svg>
  )
}
