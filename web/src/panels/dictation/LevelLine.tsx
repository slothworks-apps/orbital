import { useEffect, useRef } from 'react'
import type { Editor } from '@tiptap/core'
import type { DictationPhase } from '../../lib/dictation/control'
import { LEVEL_RELEASE_MS } from '../../lib/dictation/level'

/**
 * The open microphone as a line across the field (artboard 83b-1): flat in
 * silence, moved only by the voice, in the free part of the field under the
 * text — or, with no free line left, across the whole field behind the text,
 * dimmed. It draws in from the mic's side as listening starts, settles and
 * dims while transcribing, and fades as the text appears (83h).
 *
 * Drawn every frame while it shows: the path and the box are written to the
 * DOM directly, never through React state.
 */

/** 83b-1: the wave's own 400 × 100 box, stretched over the free part of the field. */
const VIEW_W = 400
const VIEW_H = 100
/** 83h: the swing goes up to this share of the box either way. */
const SWING = 0.46
/** The box's height when the free part is taller: 83b-1's box over its three-line field. */
const BOX_MAX_PX = 42
/** Less free room than one line of text, and the line goes behind the text (83b-1 THE FIELD IS FULL). */
const MIN_FREE_PX = 22
/** 83h: how fast the wave travels; the voice sets only how far it swings. */
const TRAVEL_PER_S = 2.2
const EASE = 'cubic-bezier(.2,.8,.2,1)'
/** 83h: Line in, line out — draw in, dim on Done, fade as the text appears. */
const DRAW_IN_MS = 320
const SETTLE_MS = 160
const FADE_MS = 160

/** 83b-1's `wave`: three sines under an envelope that pins both ends to the middle. */
function wave(level: number, travel: number): string {
  let d = `M0 ${VIEW_H / 2}`
  for (let i = 1; i <= 100; i++) {
    const x = i / 100
    const envelope = Math.pow(Math.sin(Math.PI * x), 0.8)
    const y = Math.sin(x * 26 + travel) * 0.55 + Math.sin(x * 41 - travel * 1.4) * 0.3 + Math.sin(x * 11 + travel * 0.6) * 0.15
    d += `L${(x * VIEW_W).toFixed(1)} ${(VIEW_H / 2 - y * envelope * level * SWING * VIEW_H).toFixed(1)}`
  }
  return d
}

const FLAT = wave(0, 0)

function reducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
}

export function LevelLine({ editor, phase, level }: { editor: Editor | null; phase: DictationPhase; level: () => number }) {
  const svgRef = useRef<SVGSVGElement | null>(null)
  const pathRef = useRef<SVGPathElement | null>(null)
  const listening = phase === 'listening'
  const settled = phase === 'transcribing'
  const shown = listening || settled

  useEffect(() => {
    const svg = svgRef.current
    const path = pathRef.current
    if (!shown || !svg || !path || !editor) return
    let frame = 0
    let last = performance.now()
    let travel = 0
    let drawn = 0
    const tick = (now: number) => {
      const dt = Math.min(60, now - last)
      last = now
      travel += (dt / 1000) * TRAVEL_PER_S
      // The recorder smooths the level; on Done it falls with the release (83h).
      drawn = reducedMotion() ? 0 : listening ? level() : drawn * Math.exp(-dt / LEVEL_RELEASE_MS)
      path.setAttribute('d', wave(drawn, travel))
      place(svg, editor)
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [shown, listening, editor, level])

  return (
    <svg
      ref={svgRef}
      aria-hidden
      viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
      preserveAspectRatio="none"
      className="pointer-events-none absolute left-0 top-0 w-full overflow-visible"
      style={{ height: BOX_MAX_PX }}
    >
      <g
        className="motion-reduce:!transition-none"
        style={{
          opacity: listening ? 1 : settled ? 'var(--dictation-settled)' : 0,
          transform: `scaleX(${shown ? 1 : 0})`,
          transformOrigin: '100% 50%',
          transformBox: 'view-box',
          transition: listening
            ? `transform ${DRAW_IN_MS}ms ${EASE}, opacity 120ms ease`
            : settled
              ? `opacity ${SETTLE_MS}ms ease`
              : `opacity ${FADE_MS}ms ease, transform 0ms linear ${FADE_MS}ms`,
        }}
      >
        <path
          ref={pathRef}
          d={FLAT}
          fill="none"
          className="stroke-accent"
          strokeWidth={1.7}
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </g>
    </svg>
  )
}

/**
 * The box over the free part of the field: under the text, centred in what
 * is left and at most `BOX_MAX_PX` tall; with less than `MIN_FREE_PX` left,
 * over the whole field and dimmed behind the text.
 */
function place(svg: SVGSVGElement, editor: Editor) {
  const field = svg.parentElement
  const dom = editor.view.dom
  if (!field) return
  const fieldBox = field.getBoundingClientRect()
  const height = fieldBox.height
  const lastBlock = editor.isEmpty ? null : (dom.lastElementChild as HTMLElement | null)
  const textBottom = lastBlock ? Math.max(0, lastBlock.getBoundingClientRect().bottom - fieldBox.top) : 0
  const free = height - textBottom
  const behind = free < MIN_FREE_PX
  const top = behind ? 0 : textBottom
  const room = behind ? height : free
  const box = Math.min(BOX_MAX_PX, room)
  svg.style.top = `${top + (room - box) / 2}px`
  svg.style.height = `${box}px`
  svg.style.opacity = behind ? 'var(--dictation-behind)' : '1'
}
