import { useMemo, useRef, type ComponentRef, type RefObject } from 'react'
import { Line } from '@react-three/drei'
import * as THREE from 'three'
import type { Crew } from '../lib/crew'
import { useSceneColours } from '../lib/sceneColours'
import { bodyZoomFactor } from './camera'
import { useFrameOnRender, useMapFrame } from './FrameBudget'
import { setOklchTagColor } from './Planet'
import type { ScenePlanet } from './sceneModel'
import type { SimState } from './simulation'
import { prefersReducedMotion } from './transition'
import { BODY_RADIUS } from './visuals'

/**
 * Who works for whom inside a crew (canvas `Feature - Crew` 86a): a dashed
 * line from the lead to its members and from a member to those it started.
 * When work is handed over, its line brightens once and settles.
 */

/** `.lvl`: 1px, 5px of line and 6px of gap, the tag's hue at .55. */
const WIDTH_PX = 1
const DASH_PX = 5
const GAP_PX = 6
const OPACITY = 0.55
/** `.lvh`: the dark round each planet a line fades into, in its radii. */
const CLEARANCE = 1.75
const HANDED_OVER_SEC = 2
const Z = -0.05
/** One array for good: a new one makes `<Line>` a new geometry, and the frame would not know to place it again. */
const START: [number, number, number][] = [[0, 0, Z], [1, 0, Z]]

export function CrewLines({
  crew,
  planets,
  simRef,
  scaleMultiplier,
}: {
  crew: Crew
  planets: readonly ScenePlanet[]
  simRef: RefObject<SimState>
  scaleMultiplier: number
}) {
  const palette = useSceneColours()
  const hue = planets[0]?.hue ?? 0
  const colour = useMemo(() => setOklchTagColor(new THREE.Color(), hue, palette.tagL, palette.tagC), [hue, palette])
  const scales = new Map(planets.map((p) => [p.session.id, p.scale * scaleMultiplier]))
  return (
    <>
      {crew.members.map((m) => {
        const id = m.session.id
        const from = scales.has(m.parentId) ? m.parentId : crew.leadId
        if (!scales.has(id) || !scales.has(from)) return null
        return (
          <CrewLine
            key={id}
            simRef={simRef}
            from={from}
            to={id}
            fromScale={scales.get(from)!}
            toScale={scales.get(id)!}
            // A new number is new work.
            work={m.assignmentId}
            colour={colour}
          />
        )
      })}
    </>
  )
}

function CrewLine({
  simRef,
  from,
  to,
  fromScale,
  toScale,
  work,
  colour,
}: {
  simRef: RefObject<SimState>
  from: string
  to: string
  fromScale: number
  toScale: number
  work: number | null
  colour: THREE.Color
}) {
  const ref = useRef<ComponentRef<typeof Line>>(null)
  const drawn = useRef('')
  const lit = useRef(0)
  const seen = useRef(work)
  if (seen.current !== work) {
    seen.current = work
    if (work !== null && !prefersReducedMotion()) lit.current = HANDED_OVER_SEC
  }
  useFrameOnRender()
  useMapFrame((frame, delta) => {
    const line = ref.current
    const a = simRef.current.bodies.get(from)
    const b = simRef.current.bodies.get(to)
    if (!line) return false
    line.visible = a !== undefined && b !== undefined
    if (!a || !b) return false
    const zoom = frame.camera.zoom
    const clear = CLEARANCE * BODY_RADIUS * bodyZoomFactor(zoom)
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1
    const [start, end] = [(clear * fromScale) / length, 1 - (clear * toScale) / length]
    if (end <= start) line.visible = false
    const at = [a.x + (b.x - a.x) * start, a.y + (b.y - a.y) * start, Z, a.x + (b.x - a.x) * end, a.y + (b.y - a.y) * end, Z]
    // Written only when an end moved: a crew at rest costs nothing.
    const key = at.map((n) => n.toFixed(3)).join()
    if (key !== drawn.current) {
      drawn.current = key
      line.geometry.setPositions(at)
      line.computeLineDistances()
    }
    line.material.dashSize = DASH_PX / zoom
    line.material.gapSize = GAP_PX / zoom
    lit.current = Math.max(0, lit.current - delta)
    line.material.opacity = OPACITY + (1 - OPACITY) * Math.sin((lit.current / HANDED_OVER_SEC) * Math.PI)
    return lit.current > 0
  })
  return (
    <Line
      ref={ref}
      points={START}
      color={colour}
      lineWidth={WIDTH_PX}
      transparent
      opacity={OPACITY}
      dashed
      raycast={() => null}
    />
  )
}
