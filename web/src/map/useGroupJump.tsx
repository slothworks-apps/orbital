import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { swatch } from '../lib/palette'
import { useGalaxyUi } from '../store/galaxies'
import { prefersReducedMotion } from './transition'

/**
 * The jump into a group and back (canvas `Feature - Galaxy` 85c). One canvas
 * draws both, so it goes in two halves: what is on screen leaves, the map
 * swaps what it shows, and the other arrives. A click or a key is there at
 * once; with reduced motion the two only cross over.
 */

interface Leg {
  keyframes: Keyframe[]
  ms: number
  easing: string
}

const FADED = { opacity: 0 }
const SHOWN = { opacity: 1 }
const at = (scale: number) => ({ transform: `scale(${scale})`, opacity: 0 })
const REST = { transform: 'none', opacity: 1 }

const IN_OUT: Leg = { keyframes: [REST, at(7)], ms: 700, easing: 'cubic-bezier(.6,0,.85,.35)' }
const IN_IN: Leg = { keyframes: [at(0.55), REST], ms: 600, easing: 'cubic-bezier(.15,.7,.25,1)' }
const BACK_OUT: Leg = { keyframes: [REST, at(0.55)], ms: 300, easing: 'ease-in' }
const BACK_IN: Leg = { keyframes: [at(3), REST], ms: 400, easing: 'cubic-bezier(.15,.7,.25,1)' }
const STILL_OUT: Leg = { keyframes: [SHOWN, FADED], ms: 100, easing: 'linear' }
const STILL_IN: Leg = { keyframes: [FADED, SHOWN], ms: 100, easing: 'linear' }

/** Into a crew that is already inside a group: the second step of two, shorter and without the light (`Feature - Crew` 86e). */
const STEP_OUT: Leg = { ...IN_OUT, ms: 270 }
const STEP_IN: Leg = { ...IN_IN, ms: 230 }

type Point = { x: number; y: number }

/** A crew's inside, among the ids of what can be shown: a group goes by its own id. */
const CREW_PLACE = 'crew:'
export const crewPlace = (leadId: string): string => `${CREW_PLACE}${leadId}`
export const crewOfPlace = (place: string | null): string | null =>
  place?.startsWith(CREW_PLACE) ? place.slice(CREW_PLACE.length) : null
const goesDeeper = (to: string | null, from: string | null) => to !== null && (from === null || crewOfPlace(to) !== null)

/**
 * The group or crew (`crewPlace`) whose inside is drawn now, trailing `openId` by the first half of
 * the jump. `originOf` is where a group's body stands in the layer, `onSwap`
 * is told right after what is drawn has changed, before it is seen.
 */
export function useGroupJump(
  openId: string | null,
  layerRef: RefObject<HTMLElement | null>,
  originOf: (groupId: string) => Point | null,
  onSwap: (shownId: string | null) => void,
): { shownId: string | null; rays: Point | null } {
  const [shownId, setShownId] = useState(openId)
  const [rays, setRays] = useState<Point | null>(null)
  const previous = useRef(shownId)
  /** The first half was cut short: the second does not play either. */
  const skip = useRef(false)
  const latest = useRef({ originOf, onSwap })
  latest.current = { originOf, onSwap }

  const play = (leg: Leg, origin: Point | null, fill: FillMode): Animation | null => {
    const layer = layerRef.current
    if (!layer || typeof layer.animate !== 'function') return null
    layer.style.transformOrigin = origin ? `${origin.x}px ${origin.y}px` : '50% 50%'
    return layer.animate(leg.keyframes, { duration: leg.ms, easing: leg.easing, fill })
  }

  useEffect(() => {
    if (openId === shownId) return
    const into = goesDeeper(openId, shownId)
    const second = into && shownId !== null
    const reduced = prefersReducedMotion()
    const origin = into ? latest.current.originOf(openId!) : null
    const out = play(reduced ? STILL_OUT : into ? (second ? STEP_OUT : IN_OUT) : BACK_OUT, origin, 'forwards')
    if (!out) {
      skip.current = true
      setShownId(openId)
      return
    }
    setRays(into && !second && !reduced ? origin : null)
    const finishJump = () => {
      skip.current = true
      out.finish()
    }
    useGalaxyUi.setState({ finishJump })
    out.onfinish = () => setShownId(openId)
    return () => {
      out.onfinish = null
      out.cancel()
      // Changed its mind before the swap: what was leaving is simply back.
      useGalaxyUi.setState((s) => (s.finishJump === finishJump ? { finishJump: null } : s))
    }
  }, [openId, shownId, layerRef])

  useLayoutEffect(() => {
    const from = previous.current
    if (from === shownId) return
    previous.current = shownId
    latest.current.onSwap(shownId)
    const over = () => {
      setRays(null)
      useGalaxyUi.setState({ finishJump: null })
    }
    if (skip.current) {
      skip.current = false
      return over()
    }
    const reduced = prefersReducedMotion()
    const back = !goesDeeper(shownId, from)
    const origin = back && from !== null ? latest.current.originOf(from) : null
    const arriving = play(reduced ? STILL_IN : back ? BACK_IN : from === null ? IN_IN : STEP_IN, origin, 'backwards')
    if (!arriving) return over()
    useGalaxyUi.setState({ finishJump: () => arriving.finish() })
    arriving.onfinish = over
  }, [shownId, layerRef])

  useEffect(
    () => () => {
      useGalaxyUi.setState({ finishJump: null })
    },
    [],
  )

  return { shownId, rays }
}

/** 85c's rays: thin wedges of light, uneven in width, gap and strength. */
const RAYS = (() => {
  const stops: string[] = []
  // A fixed sequence, so every jump has the same light.
  let seed = 7
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  for (let deg = 1 + next() * 3; deg < 356; ) {
    const width = 0.2 + next() * 0.5
    stops.push(
      `transparent ${deg.toFixed(1)}deg`,
      `${swatch('highlight', 0.27 + next() * 0.48)} ${deg.toFixed(1)}deg ${(deg + width).toFixed(1)}deg`,
      `transparent ${(deg + width).toFixed(1)}deg`,
    )
    deg += width + 1 + next() * 5
  }
  return `conic-gradient(${stops.join(',')})`
})()

/** Over the map while a jump plays: its light, and the click that is done with it. */
export function JumpLight({ rays }: { rays: Point | null }) {
  const finishJump = useGalaxyUi((s) => s.finishJump)
  useEffect(() => {
    if (!finishJump) return
    // Escape has its own order of things (`escapeGroup`).
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') finishJump()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [finishJump])
  if (!finishJump) return null
  return (
    <div
      className="absolute inset-0 z-[7] overflow-hidden"
      onPointerDown={(e) => {
        e.stopPropagation()
        finishJump()
      }}
    >
      {rays && (
        <div
          aria-hidden
          className="orbital-jump-rays pointer-events-none absolute size-[2400px] rounded-full"
          style={{ left: rays.x - 1200, top: rays.y - 1200, background: RAYS }}
        />
      )}
    </div>
  )
}
