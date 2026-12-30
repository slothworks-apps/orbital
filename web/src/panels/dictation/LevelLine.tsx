import { useEffect, useRef } from 'react'
import type { Editor } from '@tiptap/core'
import type { DictationPhase } from '../../lib/dictation/control'
import { LEVEL_RELEASE_MS } from '../../lib/dictation/level'

/**
 * The open microphone as a line across the field (artboard 83b-1): flat in
 * silence, moved only by the voice, in the free room between the last line
 * of text and the hint row, centred in it; in an empty field, across its
 * middle. It draws in from the mic's side as listening starts, settles and
 * dims while transcribing, and fades as the text appears (83h).
 *
 * When the room is shorter than the line's box, the two composers part:
 * - the desktop's field never grows (83b-1, the canvas's `comp()`): the line
 *   fills what room is left under the text, and once the text takes every
 *   row it runs centred behind the words at `--dictation-behind`;
 * - the phone's field (`grow`) grows by exactly the box's height while
 *   dictating and shrinks back after (83c-2, 83j: "the field grows by the
 *   line's height only"), so the line never crosses the words.
 *
 * Drawn every frame while it shows: the path, the box and the room are
 * written to the DOM directly, never through React state.
 */

/** 83b-1: the wave's own 400 × 100 box, stretched over the free part of the field. */
const VIEW_W = 400
const VIEW_H = 100
/** 83h: the swing goes up to this share of the box either way. */
const SWING = 0.46
/** The box's height when the free part is taller: 83b-1's box over its three-line field. */
const BOX_MAX_PX = 42
/** 83h: how fast the wave travels; the voice sets only how far it swings. */
export const TRAVEL_PER_S = 2.2
const EASE = 'cubic-bezier(.2,.8,.2,1)'
/** 83h: Line in, line out — draw in, dim on Done, fade as the text appears. */
/** The canvas's row: under one row of room left, the text has filled the field. */
const ROW_PX = 22
/** `comp()`'s `tH + 4`: the line in the leftover room reaches a little past it. */
const ROOM_OVERHANG_PX = 4
const DRAW_IN_MS = 320
const SETTLE_MS = 160
const FADE_MS = 160

/** 83b-1's `wave`: three sines under an envelope that pins both ends to the middle. The phone's stage draws it too. */
export function levelWave(level: number, travel: number): string {
  let d = `M0 ${VIEW_H / 2}`
  for (let i = 1; i <= 100; i++) {
    const x = i / 100
    const envelope = Math.pow(Math.sin(Math.PI * x), 0.8)
    const y = Math.sin(x * 26 + travel) * 0.55 + Math.sin(x * 41 - travel * 1.4) * 0.3 + Math.sin(x * 11 + travel * 0.6) * 0.15
    d += `L${(x * VIEW_W).toFixed(1)} ${(VIEW_H / 2 - y * envelope * level * SWING * VIEW_H).toFixed(1)}`
  }
  return d
}

const FLAT = levelWave(0, 0)

function reducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
}

export function LevelLine({
  editor,
  phase,
  level,
  grow = false,
}: {
  editor: Editor | null
  phase: DictationPhase
  level: () => number
  /** The phone's composer: the field grows to make room for the line. */
  grow?: boolean
}) {
  const svgRef = useRef<SVGSVGElement | null>(null)
  /** The room the phone's field grows by under the text, when it has none of its own. */
  const roomRef = useRef<HTMLDivElement | null>(null)
  const pathRef = useRef<SVGPathElement | null>(null)
  const listening = phase === 'listening'
  const settled = phase === 'transcribing'
  const shown = listening || settled

  useEffect(() => {
    const svg = svgRef.current
    const path = pathRef.current
    const room = roomRef.current
    if (!shown) {
      // Dictation ended: the field shrinks back as the line fades.
      if (room) room.style.height = '0px'
      return
    }
    if (!svg || !path || !room || !editor) return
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
      path.setAttribute('d', levelWave(drawn, travel))
      place(svg, room, editor, grow)
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [shown, listening, editor, level, grow])

  return (
    <>
    {/* In the field's flow, under the editor: 0 tall unless the phone's text leaves no room for the line. */}
    <div
      ref={roomRef}
      aria-hidden
      className="pointer-events-none flex-none motion-reduce:!transition-none"
      style={{
        height: 0,
        transition: shown ? `height ${DRAW_IN_MS}ms ${EASE}` : `height ${FADE_MS}ms ease`,
      }}
    />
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
    </>
  )
}

/**
 * The box between the last line of text and the field's bottom, its centre
 * midway in that room; in an empty field, the field's middle. Where the room
 * is shorter than `BOX_MAX_PX`: with `grow` the field grows by `BOX_MAX_PX`
 * through `room`; without it the line takes the room that is left, and
 * behind the text when less than a row is left.
 */
function place(svg: SVGSVGElement, room: HTMLDivElement, editor: Editor, grow: boolean) {
  const field = svg.parentElement
  if (!field) return
  const dom = editor.view.dom
  const fieldTop = field.getBoundingClientRect().top
  const domBox = dom.getBoundingClientRect()
  const domTop = domBox.top - fieldTop
  const lastBlock = editor.isEmpty ? null : dom.lastElementChild
  const centred = () => {
    const box = Math.min(BOX_MAX_PX, domBox.height)
    svg.style.top = `${domTop + (domBox.height - box) / 2}px`
    svg.style.height = `${box}px`
  }
  svg.style.opacity = ''
  if (!lastBlock) {
    room.style.height = '0px'
    centred()
    return
  }
  // A field scrolled past its ceiling has its last line at its bottom edge.
  const textBottom = Math.min(domBox.height, Math.max(0, lastBlock.getBoundingClientRect().bottom - domBox.top))
  const free = domBox.height - textBottom
  if (grow) {
    const grown = free < BOX_MAX_PX ? BOX_MAX_PX : 0
    room.style.height = `${grown}px`
    svg.style.top = `${domTop + textBottom + (free + grown - BOX_MAX_PX) / 2}px`
    svg.style.height = `${BOX_MAX_PX}px`
    return
  }
  room.style.height = '0px'
  if (free >= BOX_MAX_PX) {
    svg.style.top = `${domTop + textBottom + (free - BOX_MAX_PX) / 2}px`
    svg.style.height = `${BOX_MAX_PX}px`
  } else if (free >= ROW_PX) {
    svg.style.top = `${domTop + textBottom}px`
    svg.style.height = `${free + ROOM_OVERHANG_PX}px`
  } else {
    centred()
    svg.style.opacity = 'var(--dictation-behind)'
  }
}
