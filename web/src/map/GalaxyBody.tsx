import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { Line } from '@react-three/drei'
import type { ThreeEvent } from '@react-three/fiber'
import * as THREE from 'three'
import { crewHoverLine } from '../lib/crew'
import { groupHoverLine } from '../lib/galaxies'
import { swatch } from '../lib/palette'
import { useSceneColours } from '../lib/sceneColours'
import type { MapStatePills } from '../lib/stateStyle'
import { parkedLabel, type SessionStateKey } from '../lib/types'
import { GroupNameField } from '../panels/GroupLayer'
import { Button } from '../ui/Button'
import { bodyZoomFactor } from './camera'
import { useFrameOnRender, useMapFrame } from './FrameBudget'
import { GALAXY_DUST } from './galaxyDust'
import { MapHtml } from './MapHtml'
import { BRACKET_POINTS, LABEL_COLOR_ACTIVE, PICKED_MARK_PX, StatePill, TickRing, setOklchTagColor } from './Planet'
import type { SceneGroup } from './sceneModel'
import type { SimBody, SimState } from './simulation'
import { bodyTexture, glowTexture } from './textures'
import {
  DEVICE_FADE_MS,
  STATE_TRANSITION_MS,
  advanceTween,
  createTween,
  mutedOpacity,
  prefersReducedMotion,
  retargetTween,
  useFadeTween,
  useHueTween,
  useLingering,
  useScaleTween,
} from './transition'
import {
  BODY_RADIUS,
  BRACKET_INSET,
  GROUP_LABEL_Y,
  GROUP_LEAN,
  GROUP_PILL_Y,
  GROUP_PX,
  GROUP_RING_RADIUS,
  GROUP_SQUASH,
  LABEL_TITLE_TRACKING_EM,
  truncateLabel,
} from './visuals'

/**
 * A group of sessions as one body on the map (canvas `Feature - Galaxy` 85b,
 * the picked *Spiral, without the dots*): a leaning spiral of dust in the
 * tag's hue, a ring of ticks round it while something in it works, a pill over
 * it when one waits or is done. It says the state everyone in it shares and
 * nothing of how many they are; hovering tells that, with Open.
 *
 * A crew is the same light with its lead in the middle, as a small planet
 * (`Feature - Crew` 86a).
 */

/** 85b: `transform: scale(.740, .429)` on the dust. */
const DUST_SCALE_X = 0.74 * GROUP_PX
const DUST_SCALE_Y = 0.429 * GROUP_PX
/** A grain's dot is 1.5px across, plus its own spread. */
const GRAIN_RADIUS = 0.75
const GRAIN_SEGMENTS = 6

/** The glow under it: 170.2 × 100.64px, `hue/.42` in the middle. */
const GLOW_WIDTH = 170.2 * GROUP_PX
const GLOW_HEIGHT = 100.64 * GROUP_PX
const GLOW_OPACITY = 0.42

/** How strong the dust is: with something working, with something to read, and neither. */
const DUST_WORKING = 1
const DUST_PILL = 0.75
const DUST_IDLE = 0.42

/** 85b `gturn`: once round in 260 s, clockwise, while something works. */
const TURN_SPEED = -(Math.PI * 2) / 260

/**
 * The ring by how big it is drawn (85b's three sizes): fewer, wider ticks as
 * it gets smaller, or they would run into a grey line.
 */
const RINGS = [
  { fromPx: 100, count: 72, widthDeg: 1.6, band: 0.075, opacity: 0.85 },
  { fromPx: 60, count: 30, widthDeg: 5.4, band: 0.12, opacity: 0.95 },
  { fromPx: 0, count: 15, widthDeg: 13, band: 0.14, opacity: 0.95 },
] as const

/** 86a: the lead is 22.2px across with a 1.5px edge and a 6.7px dot, in a clearing 30.192px across. */
const LEAD_RADIUS = 11.1 * GROUP_PX
const LEAD_EDGE = 1.5 * GROUP_PX
const LEAD_DOT = 3.35 * GROUP_PX
const LEAD_CLEARING = 15.096 * GROUP_PX
const LEAD_EDGE_OPACITY = 0.85
/** The planet it was, as large as it stood there: where it shrinks from while the light grows (86e). */
const LEAD_WAS = BODY_RADIUS / LEAD_RADIUS
/** A picked planet's marks, as far out as the ring and closer over its flat sides. */
const PICKED_REACH = GROUP_RING_RADIUS / BRACKET_INSET
const PICKED_SQUASH = 0.7
export const CREW_LINE = 'CREW'

const ENTER_MS = 300
const GROW_MS = 2000
/** The hover card stays this long after the pointer left, long enough to reach it. */
const CARD_LINGER_MS = 120

const BODY_Z = 0
const GLOW_Z = -0.02
const HIT_Z = 0.02
const LEAD_Z = 0.01

const PILL_LABEL = { needs_input: 'NEEDS INPUT', done: 'DONE' } as const

/** What the pill over a group says, for the body and for the room the simulation keeps. */
export function groupPill(group: SceneGroup): { key: SessionStateKey; label: string } | null {
  // A pause says so in the ink of what nobody has to act on.
  if (group.crew && 'paused' in group.state && group.state.paused) return { key: 'idle', label: 'PAUSED' }
  const key = group.state.pill
  if (group.crew && key === 'needs_input') return { key, label: parkedLabel(group.crew) }
  return key && { key, label: PILL_LABEL[key] }
}

let dust: THREE.BufferGeometry[] | null = null

/** One geometry per strength of dust, shared by every group: three draws each, whatever their number. */
function dustGeometries(): THREE.BufferGeometry[] {
  dust ??= GALAXY_DUST.map(({ grains }) => {
    const points: number[] = []
    for (let i = 0; i < grains.length; i += 3) {
      const [x, y, spread] = [grains[i], -grains[i + 1], grains[i + 2]]
      const r = GRAIN_RADIUS + spread
      for (let k = 0; k < GRAIN_SEGMENTS; k++) {
        const a = (k / GRAIN_SEGMENTS) * Math.PI * 2
        const b = ((k + 1) / GRAIN_SEGMENTS) * Math.PI * 2
        points.push(x, y, 0, x + r * Math.cos(a), y + r * Math.sin(a), 0, x + r * Math.cos(b), y + r * Math.sin(b), 0)
      }
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3))
    return geometry
  })
  return dust
}

const flat = () => new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })

export interface GalaxyBodyProps {
  group: SceneGroup
  /** Appearance → planet size, as `Planet`'s. */
  scaleMultiplier: number
  simBody: SimBody | undefined
  labelTitlePx: number
  labelFamilyPx: number
  statePills: MapStatePills
  /** Its name is a field (85d MAKE 3). */
  naming: boolean
  /** ⇧-clicked, to be put in a group: a crew goes into one as a session does. */
  picked: boolean
  /** Its context menu is open: it holds its hover look, without the card. */
  menuSubject: boolean
  /** Something is in hand or being picked: hovering says nothing then. */
  quiet: boolean
  /** Takes the body's id, as the rest of these do. */
  onOpen: (bodyId: string) => void
  /** The card's Open and the pill: their press never reaches the map, which so cannot tell a click from a drag for them. */
  onOpenNow: (bodyId: string) => void
  onContextMenu: (bodyId: string, e: MouseEvent) => void
  onBodyPointerDown: (bodyId: string, e: ThreeEvent<PointerEvent>) => void
}

function GalaxyBodyView({
  group: scene,
  scaleMultiplier,
  simBody,
  labelTitlePx,
  labelFamilyPx,
  statePills,
  naming,
  picked,
  menuSubject,
  quiet,
  onOpen,
  onOpenNow,
  onContextMenu,
  onBodyPointerDown,
}: GalaxyBodyProps) {
  const { group, state, muted, hue } = scene
  const palette = useSceneColours()
  const gone = scene.leaving || scene.deviceOff
  const pill = groupPill(scene)

  const materials = useMemo(() => {
    const glow = flat()
    glow.map = glowTexture()
    return { dust: GALAXY_DUST.map(flat), rings: RINGS.map(flat), glow, lead: { clearing: flat(), body: flat(), edge: flat() } }
  }, [])
  useEffect(
    () => () => {
      for (const m of [...materials.dust, ...materials.rings, materials.glow, ...Object.values(materials.lead)]) m.dispose()
    },
    [materials],
  )

  // It fades in where it appears: the light the planets shrink into (85d MAKE 2).
  const [presence] = useState(() => createTween(0, ENTER_MS))
  // The planet was there: only the light round it is new.
  const [grows] = useState(scene.grows)
  useLayoutEffect(() => {
    retargetTween(presence, gone ? 0 : 1, gone ? DEVICE_FADE_MS : grows ? GROW_MS : ENTER_MS, prefersReducedMotion())
  }, [presence, gone, grows])
  const hueTween = useHueTween(hue)
  const muteFade = useFadeTween(muted, STATE_TRANSITION_MS, STATE_TRANSITION_MS)
  const ringFade = useFadeTween(state.running, STATE_TRANSITION_MS, STATE_TRANSITION_MS)
  const strength = useScaleTween(state.running ? DUST_WORKING : pill ? DUST_PILL : DUST_IDLE)

  const [over, setOver] = useState(false)
  const [overCard, setOverCard] = useState(false)
  const hovered = useLingering((over || overCard) && !quiet, CARD_LINGER_MS, false) && !quiet && !gone
  const card = hovered && !naming && !menuSubject

  const leadRef = useRef<THREE.Group>(null)
  const groupRef = useRef<THREE.Group>(null)
  const turnRefs = useRef<Array<THREE.Group | null>>([])
  const labelRef = useRef<HTMLDivElement>(null)
  const pillRef = useRef<HTMLSpanElement>(null)
  const [colour] = useState(() => new THREE.Color())

  useFrameOnRender()
  useMapFrame((frame, delta) => {
    let moving = false
    for (const tween of [presence, hueTween, muteFade, ringFade, strength]) if (advanceTween(tween, delta)) moving = true
    const root = groupRef.current
    if (!root) return moving
    const scale = scaleMultiplier * bodyZoomFactor(frame.camera.zoom)
    root.position.set(simBody?.x ?? scene.x, simBody?.y ?? scene.y, 0)
    root.scale.setScalar(scale)
    const whole = presence.value * mutedOpacity(muteFade.value)
    root.visible = whole > 0.001
    if (labelRef.current) labelRef.current.style.opacity = String(whole)
    if (pillRef.current) pillRef.current.style.opacity = String(whole)
    if (!root.visible) return moving

    setOklchTagColor(colour, hueTween.value, palette.tagL, palette.tagC)
    materials.dust.forEach((m, i) => {
      m.color.copy(colour)
      m.opacity = GALAXY_DUST[i].opacity * strength.value * whole
    })
    materials.glow.color.copy(colour)
    materials.glow.opacity = GLOW_OPACITY * strength.value * whole
    const across = 2 * GROUP_RING_RADIUS * scale * frame.camera.zoom
    const drawn = RINGS.findIndex((ring) => across >= ring.fromPx)
    materials.rings.forEach((m, i) => {
      m.color.copy(colour)
      m.opacity = i === drawn ? RINGS[i].opacity * ringFade.value * whole : 0
      m.visible = m.opacity > 0.001
    })

    const { clearing, body, edge } = materials.lead
    const leadShown = (grows && !gone ? 1 : presence.value) * mutedOpacity(muteFade.value)
    clearing.color.copy(palette.space)
    clearing.opacity = leadShown
    const texture = bodyTexture(palette)
    if (body.map !== texture) {
      body.map = texture
      body.needsUpdate = true
    }
    body.opacity = leadShown
    edge.color.copy(colour)
    edge.opacity = LEAD_EDGE_OPACITY * leadShown
    leadRef.current?.scale.setScalar(grows && !gone ? LEAD_WAS + (1 - LEAD_WAS) * presence.value : 1)

    if (state.running && !prefersReducedMotion()) {
      for (const turn of turnRefs.current) if (turn) turn.rotation.z += TURN_SPEED * delta
      moving = true
    }
    return moving
  })

  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation()
  const live = !gone
  return (
    <group
      ref={groupRef}
      position={[simBody?.x ?? scene.x, simBody?.y ?? scene.y, 0]}
      onClick={(e) => {
        if (!live) return
        e.stopPropagation()
        onOpen(scene.bodyId)
      }}
      onContextMenu={(e) => {
        if (!live) return
        e.stopPropagation()
        onContextMenu(scene.bodyId, e.nativeEvent)
      }}
      onPointerDown={(e) => {
        if (live) onBodyPointerDown(scene.bodyId, e)
      }}
    >
      <group rotation={[0, 0, GROUP_LEAN]}>
        {materials.glow.map && (
          <mesh position={[0, 0, GLOW_Z]} material={materials.glow}>
            <planeGeometry args={[GLOW_WIDTH, GLOW_HEIGHT]} />
          </mesh>
        )}
        <group scale={[DUST_SCALE_X, DUST_SCALE_Y, 1]} position={[0, 0, BODY_Z]}>
          <group ref={(g) => void (turnRefs.current[0] = g)}>
            {dustGeometries().map((geometry, i) => (
              <mesh key={i} geometry={geometry} material={materials.dust[i]} dispose={null} />
            ))}
          </group>
        </group>
        <group scale={[1, GROUP_SQUASH, 1]} position={[0, 0, BODY_Z]}>
          <group ref={(g) => void (turnRefs.current[1] = g)}>
            {RINGS.map((ring, i) => (
              <TickRing
                key={ring.count}
                count={ring.count}
                radius={GROUP_RING_RADIUS * (1 - ring.band / 2)}
                widthDeg={ring.widthDeg}
                length={GROUP_RING_RADIUS * ring.band}
                material={materials.rings[i]}
              />
            ))}
          </group>
          {/* The pointer's target: the whole ellipse, drawn by nothing, as a planet's disc is. */}
          <mesh position={[0, 0, HIT_Z]} visible={false} onPointerOver={() => setOver(true)} onPointerOut={() => setOver(false)}>
            <circleGeometry args={[GROUP_RING_RADIUS, 48]} />
          </mesh>
        </group>
      </group>

      {scene.crew && (
        <group ref={leadRef} position={[0, 0, LEAD_Z]}>
          <mesh material={materials.lead.clearing}>
            <circleGeometry args={[LEAD_CLEARING, 48]} />
          </mesh>
          <mesh position={[0, 0, 0.001]} material={materials.lead.body}>
            <circleGeometry args={[LEAD_RADIUS, 48]} />
          </mesh>
          <mesh position={[0, 0, 0.002]} material={materials.lead.edge}>
            <ringGeometry args={[LEAD_RADIUS - LEAD_EDGE, LEAD_RADIUS, 48]} />
          </mesh>
          <mesh position={[0, 0, 0.002]} material={materials.lead.edge}>
            <circleGeometry args={[LEAD_DOT, 32]} />
          </mesh>
        </group>
      )}

      {picked && (
        <group scale={[PICKED_REACH, PICKED_REACH * PICKED_SQUASH, 1]}>
          {BRACKET_POINTS.map((points, i) => (
            <Line key={i} points={points} color={palette['ink-100']} lineWidth={PICKED_MARK_PX} />
          ))}
        </group>
      )}

      {pill && (
        <StatePill
          stateKey={pill.key}
          label={pill.label}
          mode={statePills}
          expanded={hovered}
          innerRef={pillRef}
          clearsGauge={false}
          initialOpacity={presence.value * mutedOpacity(muteFade.value)}
          onClick={() => onOpenNow(scene.bodyId)}
          above={GROUP_PILL_Y}
        />
      )}

      <MapHtml position={[0, GROUP_LABEL_Y, 0]} zIndexRange={card || naming ? [20, 10] : [5, 0]} style={{ pointerEvents: 'none' }}>
        <div
          ref={labelRef}
          className="flex w-max -translate-x-1/2 flex-col items-center"
          style={{ opacity: presence.value * mutedOpacity(muteFade.value) }}
        >
          {naming ? (
            <div className="pointer-events-auto">
              <GroupNameField group={group} />
            </div>
          ) : (
            <span
              className="whitespace-nowrap font-mono"
              style={{ fontSize: labelTitlePx, letterSpacing: `${LABEL_TITLE_TRACKING_EM}em`, color: LABEL_COLOR_ACTIVE }}
            >
              {truncateLabel(group.name)}
            </span>
          )}
          {scene.crew && !naming && (
            <span className="font-mono tracking-[0.08em] text-ink-900/75" style={{ fontSize: labelFamilyPx }}>
              {CREW_LINE}
            </span>
          )}
          {card && (
            <div
              // The gap to the name is the card's own, so the pointer crosses no hole on its way to Open.
              className="pointer-events-auto absolute left-1/2 top-full -translate-x-1/2 pt-1.5"
              onPointerEnter={() => setOverCard(true)}
              onPointerLeave={() => setOverCard(false)}
              onPointerDown={stop}
              onPointerMove={stop}
              onPointerUp={stop}
            >
              <div
                className="flex h-9 items-center gap-3 whitespace-nowrap rounded-[10px] pl-[13px] pr-1.5 font-mono fs-10.5"
                style={{
                  background: swatch('panel', 0.96),
                  border: `1px solid ${swatch('line', 0.2)}`,
                  color: swatch('ink-500', 0.9),
                }}
              >
                {scene.crew?.crew ? crewHoverLine(scene.crew.crew) : groupHoverLine(group.sessions)}
                <Button
                  variant="lit"
                  size="bar-open"
                  onClick={(e) => {
                    e.stopPropagation()
                    onOpenNow(scene.bodyId)
                  }}
                >
                  Open
                </Button>
              </div>
            </div>
          )}
        </div>
      </MapHtml>
    </group>
  )
}

/** Memoised for the reason `Planet` is: every `sessions` event renders the map. */
export const GalaxyBody = memo(GalaxyBodyView)

/** 85f, inside: the same dust, 4.80 × 2.98 its size, at .2 of its strength, over a 960 × 595px glow of `hue/.1`. */
const HAZE_SCALE_X = 4.8 * GROUP_PX
const HAZE_SCALE_Y = 2.98 * GROUP_PX
const HAZE_OPACITY = 0.2
const HAZE_GLOW_WIDTH = 960 * GROUP_PX
const HAZE_GLOW_HEIGHT = 595 * GROUP_PX
const HAZE_GLOW_OPACITY = 0.1
const HAZE_Z = -1

/** The dust its sessions are in, while the map shows the inside of a group. It holds still. */
export function GalaxyHaze({ hue }: { hue: number }) {
  const palette = useSceneColours()
  const materials = useMemo(() => {
    const glow = flat()
    glow.map = glowTexture()
    glow.opacity = glow.map ? HAZE_GLOW_OPACITY : 0
    // Without the brightest layer: this far apart its grains would read as stars.
    const dust = GALAXY_DUST.map((layer, i) => {
      const m = flat()
      m.opacity = i === 0 ? 0 : layer.opacity * HAZE_OPACITY
      m.visible = i !== 0
      return m
    })
    return { glow, dust }
  }, [])
  useEffect(
    () => () => {
      for (const m of [materials.glow, ...materials.dust]) m.dispose()
    },
    [materials],
  )
  useLayoutEffect(() => {
    for (const m of [materials.glow, ...materials.dust]) setOklchTagColor(m.color, hue, palette.tagL, palette.tagC)
  }, [materials, hue, palette])
  useFrameOnRender()
  return (
    <group rotation={[0, 0, GROUP_LEAN]} position={[0, 0, HAZE_Z]}>
      <mesh material={materials.glow}>
        <planeGeometry args={[HAZE_GLOW_WIDTH, HAZE_GLOW_HEIGHT]} />
      </mesh>
      <group scale={[HAZE_SCALE_X, HAZE_SCALE_Y, 1]}>
        {dustGeometries().map((geometry, i) => (
          <mesh key={i} geometry={geometry} material={materials.dust[i]} dispose={null} />
        ))}
      </group>
    </group>
  )
}

const CIRCLE: [number, number, number][] = Array.from({ length: 65 }, (_, i) => {
  const a = (i / 64) * Math.PI * 2
  return [Math.cos(a), Math.sin(a), 0]
})

/** 85d *by dragging*: the edge round two planets is 136.88 × 85.84px where their bodies are 40px across. */
const JOIN_PX = (2 * BODY_RADIUS) / 40
const JOIN_HALF_WIDTH = (136.88 / 2) * JOIN_PX
const JOIN_HALF_HEIGHT = (85.84 / 2) * JOIN_PX
/** 85d *add a session*: the edge just outside a group's ring. */
const JOIN_GROUP_REACH = 1.044
const JOIN_EDGE_PX = 1.4

/** The edge that says letting go will group: round both planets, or round the group the planet is over (85d). */
export function JoinEdge({
  simRef,
  draggedId,
  overId,
  overGroup,
  scaleMultiplier,
}: {
  simRef: RefObject<SimState>
  draggedId: string
  overId: string
  overGroup: boolean
  scaleMultiplier: number
}) {
  const palette = useSceneColours()
  const ref = useRef<THREE.Group>(null)
  useFrameOnRender()
  useMapFrame((frame) => {
    const over = simRef.current.bodies.get(overId)
    const dragged = simRef.current.bodies.get(draggedId)
    if (!ref.current || !over || !dragged) return false
    const scale = scaleMultiplier * bodyZoomFactor(frame.camera.zoom)
    if (overGroup) {
      ref.current.position.set(over.x, over.y, HIT_Z)
      const reach = GROUP_RING_RADIUS * JOIN_GROUP_REACH * scale
      ref.current.scale.set(reach, reach * GROUP_SQUASH, 1)
    } else {
      ref.current.position.set((over.x + dragged.x) / 2, (over.y + dragged.y) / 2, HIT_Z)
      ref.current.scale.set(JOIN_HALF_WIDTH * scale, JOIN_HALF_HEIGHT * scale, 1)
    }
    return false
  })
  return (
    <group ref={ref} rotation={[0, 0, GROUP_LEAN]}>
      <Line points={CIRCLE} color={palette.accent} lineWidth={JOIN_EDGE_PX} transparent opacity={0.8} />
    </group>
  )
}

/** 85d MAKE 2: where each planet was, and the way to their middle. */
export function GatherMarks({
  from,
  to,
  hue,
}: {
  from: ReadonlyArray<{ x: number; y: number }>
  to: { x: number; y: number }
  hue: number
}) {
  const palette = useSceneColours()
  const colour = useMemo(
    () => setOklchTagColor(new THREE.Color(), hue, palette.tagL, palette.tagC),
    [hue, palette],
  )
  return (
    <>
      {from.map(({ x, y }, i) => (
        <group key={i} position={[0, 0, GLOW_Z]}>
          <Line points={[[x, y, 0], [to.x, to.y, 0]]} color={colour} lineWidth={1} transparent opacity={0.35} />
          <group position={[x, y, 0]} scale={BODY_RADIUS}>
            <Line points={CIRCLE} color={palette['ink-900']} lineWidth={1} transparent opacity={0.45} dashed dashSize={0.2} gapSize={0.2} />
          </group>
        </group>
      ))}
    </>
  )
}
