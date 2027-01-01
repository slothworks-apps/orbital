import { describe, it, expect } from 'vitest'
import {
  bodyUnderDrag,
  createSimulation,
  reconcileSimulation,
  stepSimulation,
  settleSimulation,
  simulationAwake,
  dragSimBody,
  holeDropState,
  minDistance,
  rehomeTarget,
  separation,
  HOLE_DROP_RADIUS,
  HOLE_REPEL_RADIUS,
  CROSS_TAG_EXTRA,
  NEIGHBOUR_AIR_PX,
  bodyExtent,
  holeLabelBox,
  OUTLINE_ZOOM,
  planetOutline,
  type Extent,
  type PlanetOutline,
  type SimInput,
  type SimState,
} from '../map/simulation'
import {
  ACTIVE_SCALE,
  ENDED_SCALE,
  GOLDEN_ANGLE,
  IDLE_SCALE,
  MIN_GAP,
  SPIRAL_SAFETY_MARGIN,
} from '../map/layout'
import { REFERENCE_ZOOM, bodyZoomFactor } from '../map/camera'
import {
  BADGE_OFFSET_X,
  BADGE_OFFSET_Y,
  BRACKET_INSET,
  HOLE_LABEL_GAP,
  HOLE_RADIUS,
  holeLabelSizePx,
  LABEL_SELECTED_REST_Y,
  LABEL_TOP_REST_Y,
  labelRestY,
  labelFontPx,
  moonVisuals,
  restingLabelSizePx,
  statePillSizePx,
} from '../map/visuals'
import { moonOrbitRadius } from '../map/sceneModel'
import { statePill, type ApiSession, type SessionStatus } from '../lib/types'
import { stateDot, type MapStatePills } from '../lib/stateStyle'

/**
 * The spring simulation is pure and deterministic: no Math.random, no
 * Date.now — every test here drives fixed 60Hz ticks by hand and asserts on
 * plain numbers. This is the contract that keeps the physics unit-testable
 * in jsdom (spec 2026-09-18-tag-clusters-design § 1).
 */

const TICK = 1 / 60

function makeInput(overrides: Partial<SimInput> = {}): SimInput {
  return {
    bodies: [
      { id: 'a1', tagId: 1, x: -4, y: 0, r: 1, trash: 'confirm' },
      { id: 'a2', tagId: 1, x: -3, y: 1.2, r: 0.71, trash: 'end' },
      { id: 'a3', tagId: 1, x: -5, y: -1, r: 0.44, trash: 'end' },
      { id: 'b1', tagId: 2, x: 5, y: 0.5, r: 1, trash: 'confirm' },
      { id: 'b2', tagId: 2, x: 4, y: -1, r: 0.71, trash: 'end' },
    ],
    anchors: [
      { tagId: 1, x: -4, y: 0 },
      { tagId: 2, x: 4.5, y: 0 },
    ],
    hole: { x: 30, y: -30 },
    ...overrides,
  }
}

function makeSim(input: SimInput = makeInput()): SimState {
  const sim = createSimulation()
  reconcileSimulation(sim, input)
  return sim
}

function step(sim: SimState, ticks: number) {
  for (let i = 0; i < ticks; i++) stepSimulation(sim, TICK)
}

function body(sim: SimState, id: string) {
  const b = sim.bodies.get(id)
  if (!b) throw new Error(`no body ${id}`)
  return b
}

describe('reconcileSimulation', () => {
  it('seeds a new clump straight into its slots round the tag’s anchor, clear of one another, awake and holding', () => {
    const sim = makeSim()
    const a1 = body(sim, 'a1')
    expect(a1.asleep).toBe(false)
    // Its radius-weighted barycentre is the anchor…
    const mates = [...sim.bodies.values()].filter((b) => b.tagId === 1)
    const w = mates.reduce((s, b) => s + b.r, 0)
    expect(mates.reduce((s, b) => s + b.x * b.r, 0) / w).toBeCloseTo(-4, 10)
    expect(mates.reduce((s, b) => s + b.y * b.r, 0) / w).toBeCloseTo(0, 10)
    // …and nothing in it overlaps: nothing is pushed on the first tick.
    for (const a of mates) {
      for (const b of mates) {
        if (a === b) continue
        const d = Math.hypot(b.x - a.x, b.y - a.y)
        expect(d).toBeGreaterThanOrEqual(minDistance(a.extent, b.extent, (b.x - a.x) / d, (b.y - a.y) / d, true) - 1e-9)
      }
    }
  })

  it('removes bodies that left the model and keeps the survivors where they stood', () => {
    const sim = makeSim()
    step(sim, 30)
    const before = { x: body(sim, 'a1').x, y: body(sim, 'a1').y }
    const input = makeInput()
    input.bodies = input.bodies.filter((b) => b.id !== 'b2')
    reconcileSimulation(sim, input)
    expect(sim.bodies.has('b2')).toBe(false)
    expect({ x: body(sim, 'a1').x, y: body(sim, 'a1').y }).toEqual(before)
  })

  it('a retag keeps the body in place — the springs walk it over, it never cuts', () => {
    const sim = makeSim()
    settleSimulation(sim)
    const before = { x: body(sim, 'a2').x, y: body(sim, 'a2').y }
    const input = makeInput()
    input.bodies = input.bodies.map((b) => (b.id === 'a2' ? { ...b, tagId: 2 } : b))
    reconcileSimulation(sim, input)
    expect({ x: body(sim, 'a2').x, y: body(sim, 'a2').y }).toEqual(before)
    expect(body(sim, 'a2').asleep).toBe(false)

    // …and over time it walks toward its new tag's anchor.
    const distBefore = Math.hypot(body(sim, 'a2').x - 4.5, body(sim, 'a2').y - 0)
    step(sim, 600)
    const distAfter = Math.hypot(body(sim, 'a2').x - 4.5, body(sim, 'a2').y - 0)
    expect(distAfter).toBeLessThan(distBefore)
  })
})

describe('stepSimulation', () => {
  it('is deterministic: same input, same ticks, bit-identical state', () => {
    const simA = makeSim()
    const simB = makeSim()
    step(simA, 300)
    step(simB, 300)
    for (const [id, a] of simA.bodies) {
      const b = body(simB, id)
      expect(b.x).toBe(a.x)
      expect(b.y).toBe(a.y)
      expect(b.vx).toBe(a.vx)
      expect(b.vy).toBe(a.vy)
    }
  })

  it('runs at the same speed whatever the frame rate: time accumulates across frames', () => {
    const positions = (sim: SimState) => [...sim.bodies.values()].map((b) => [b.x, b.y, b.vx, b.vy])
    const reference = makeSim()
    for (let i = 0; i < 60; i++) stepSimulation(reference, TICK)
    // 120Hz: a tick every other frame, not one per frame (the old double speed).
    const fast = makeSim()
    for (let i = 0; i < 120; i++) stepSimulation(fast, TICK / 2)
    // A 30 fps cap: two ticks a frame.
    const slow = makeSim()
    for (let i = 0; i < 30; i++) stepSimulation(slow, TICK * 2)
    // A 60Hz display whose frames jitter around the tick still gets one per frame.
    const jittery = makeSim()
    for (let i = 0; i < 60; i++) stepSimulation(jittery, TICK + (i % 2 ? -0.0004 : 0.0004))
    expect(positions(fast)).toEqual(positions(reference))
    expect(positions(slow)).toEqual(positions(reference))
    expect(positions(jittery)).toEqual(positions(reference))
  })

  it('reports itself awake while anything moves, and asleep once everything rests', () => {
    const sim = makeSim()
    expect(simulationAwake(sim)).toBe(true)
    settleSimulation(sim)
    expect(simulationAwake(sim)).toBe(false)
    dragSimBody(sim, [...sim.bodies.keys()][0], { x: 0, y: 0 })
    expect(simulationAwake(sim)).toBe(true)
  })

  it('settles to rest: every body ends asleep and stays put', () => {
    const sim = makeSim()
    let ticks = 0
    while (ticks < 3600 && [...sim.bodies.values()].some((b) => !b.asleep)) {
      step(sim, 1)
      ticks++
    }
    expect(ticks).toBeLessThan(3600)
    const rested = [...sim.bodies.values()].map((b) => ({ x: b.x, y: b.y }))
    step(sim, 60)
    const after = [...sim.bodies.values()].map((b) => ({ x: b.x, y: b.y }))
    expect(after).toEqual(rested)
  })

  it('keeps bodies from overlapping, and rests cross-tag pairs farther apart than same-tag pairs', () => {
    const sim = makeSim()
    settleSimulation(sim)
    const bodies = [...sim.bodies.values()]
    let sameMin = Infinity
    let crossMin = Infinity
    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) {
        const a = bodies[i]
        const b = bodies[j]
        const d = Math.hypot(a.x - b.x, a.y - b.y)
        expect(d).toBeGreaterThan(a.r + b.r)
        if (a.tagId === b.tagId) sameMin = Math.min(sameMin, d)
        else crossMin = Math.min(crossMin, d)
      }
    }
    expect(crossMin).toBeGreaterThan(sameMin)
    // The two gaps the canvas footer names, as constants callers can read.
    expect(CROSS_TAG_EXTRA).toBeGreaterThan(0)
  })

  it('a dragged body pins to the pointer and its tag-mates trail after it', () => {
    const sim = makeSim()
    settleSimulation(sim)
    const mateBefore = { x: body(sim, 'a2').x, y: body(sim, 'a2').y }

    dragSimBody(sim, 'a1', { x: -4, y: 10 })
    step(sim, 1)
    expect(body(sim, 'a1').x).toBe(-4)
    expect(body(sim, 'a1').y).toBe(10)

    // The barycentre moved with the dragged body, so the clump follows.
    step(sim, 300)
    const mateAfter = body(sim, 'a2')
    expect(mateAfter.y).toBeGreaterThan(mateBefore.y + 0.5)

    dragSimBody(sim, 'a1', null)
    expect(body(sim, 'a1').drag).toBeNull()
    void mateBefore
  })

  it('leaves the clump where it is when a body is dragged out of a group', () => {
    const sim = makeSim()
    sim.clumpStays = true
    settleSimulation(sim)
    const before = { x: body(sim, 'a2').x, y: body(sim, 'a2').y }
    dragSimBody(sim, 'a1', { x: -4, y: 14 })
    step(sim, 300)
    expect(Math.hypot(body(sim, 'a2').x - before.x, body(sim, 'a2').y - before.y)).toBeLessThan(0.3)
  })

  it('finds the nearest body under the one in hand, by the size it is drawn at', () => {
    const sim = makeSim()
    settleSimulation(sim)
    const b1 = body(sim, 'b1')
    dragSimBody(sim, 'a1', { x: b1.x + 0.5, y: b1.y })
    expect(bodyUnderDrag(sim, 'a1', () => 1)).toBe('b1')
    expect(bodyUnderDrag(sim, 'a1', () => 0.4)).toBeNull()
    expect(bodyUnderDrag(sim, 'b1', () => 1)).toBeNull()
  })

  it('repels a bonded body out of the hole halo instead of letting it rest there', () => {
    const input = makeInput()
    // Park a lone live body just inside the halo.
    input.bodies = [{ id: 'x', tagId: 1, x: 26, y: -26, r: 1, trash: 'confirm' }]
    input.anchors = [{ tagId: 1, x: 24, y: -24 }]
    const sim = makeSim(input)
    const distBefore = Math.hypot(body(sim, 'x').x - 30, body(sim, 'x').y + 30)
    step(sim, 240)
    const distAfter = Math.hypot(body(sim, 'x').x - 30, body(sim, 'x').y + 30)
    expect(distAfter).toBeGreaterThan(distBefore)
  })

  it('with the trash hidden, nothing keeps a body out of the corner', () => {
    const input = makeInput({ hole: null })
    input.bodies = [{ id: 'x', tagId: 1, x: 26, y: -26, r: 1, trash: 'end' }]
    input.anchors = [{ tagId: 1, x: 26, y: -26 }]
    const sim = makeSim(input)
    settleSimulation(sim)
    expect(Math.hypot(body(sim, 'x').x - 26, body(sim, 'x').y + 26)).toBeLessThan(0.01)
  })
})

describe('settleSimulation', () => {
  it('puts every body to sleep (reduced motion)', () => {
    const sim = makeSim()
    settleSimulation(sim)
    for (const b of sim.bodies.values()) expect(b.asleep).toBe(true)
  })
})

// spec 2026-09-24-sessions-end-only-by-hand-design § 3.
describe('holeDropState', () => {
  // Trash at (30,-30) — see makeInput. 'a2' ends at once, 'a1' asks first.
  function simWithDrag(id: string, x: number, y: number, input: SimInput = makeInput()): SimState {
    const sim = makeSim(input)
    dragSimBody(sim, id, { x, y })
    stepSimulation(sim, TICK) // the drag pin is applied on the next tick
    return sim
  }

  /** `makeInput` plus a terminal session's body, which the trash refuses. */
  function withTerminal(): SimInput {
    const input = makeInput()
    input.bodies = [...input.bodies, { id: 't1', tagId: 2, x: 6, y: 2, r: 0.71, trash: 'refuse' }]
    return input
  }

  it('is none with no drag, and none for a body that is not actually dragging', () => {
    const sim = makeSim()
    expect(holeDropState(sim, null, 1)).toBe('none')
    expect(holeDropState(sim, 'a2', 1)).toBe('none')
    expect(holeDropState(sim, 'unknown', 1)).toBe('none')
  })

  it('is eligible while a body the trash takes is dragged anywhere outside the halo', () => {
    expect(holeDropState(simWithDrag('a2', -10, 5), 'a2', 1)).toBe('eligible')
    expect(holeDropState(simWithDrag('a1', -10, 5), 'a1', 1)).toBe('eligible')
  })

  it('arms inside the drop halo, for a body that ends at once and one that asks first', () => {
    const inside = 30 - HOLE_DROP_RADIUS / 2
    expect(holeDropState(simWithDrag('a2', inside, -30), 'a2', 1)).toBe('armed')
    expect(holeDropState(simWithDrag('a1', inside, -30), 'a1', 1)).toBe('armed')
  })

  it('refuses a terminal body over the trash, and says nothing about it anywhere else', () => {
    expect(holeDropState(simWithDrag('t1', 30, -30, withTerminal()), 't1', 1)).toBe('refused')
    expect(holeDropState(simWithDrag('t1', -10, 5, withTerminal()), 't1', 1)).toBe('none')
  })

  it('is none for every drag while the trash is hidden', () => {
    const sim = simWithDrag('a2', 30, -30, makeInput({ hole: null }))
    expect(holeDropState(sim, 'a2', 1)).toBe('none')
  })

  it('follows the counter-zoomed halo: a drop just outside the base radius arms when the factor inflates it', () => {
    const d = HOLE_DROP_RADIUS * 1.2
    const sim = simWithDrag('a2', 30 - d, -30)
    expect(holeDropState(sim, 'a2', 1)).toBe('eligible')
    expect(holeDropState(sim, 'a2', 1.5)).toBe('armed')
  })
})

// Tag clusters follow-up (agreed in chat): a drop re-homes the clump — the
// tag's anchor moves to where the body was released — EXCEPT when the drop
// lands on the trash (the survivors keep their old home) or inside its
// repulsion halo (a home the physics fights forever is no home).
describe('rehomeTarget', () => {
  function simWithDrag(id: string, x: number, y: number, input: SimInput = makeInput()): SimState {
    const sim = makeSim(input)
    dragSimBody(sim, id, { x, y })
    stepSimulation(sim, TICK)
    return sim
  }

  /** The home that puts the body's own slot at (`x`, `y`). */
  function homeFor(sim: SimState, id: string, x: number, y: number) {
    return { tagId: 1, x: x - body(sim, id).slotX, y: y - body(sim, id).slotY }
  }

  it('homes the clump so that the body let go of stays where it was put, live bodies included', () => {
    const a2 = simWithDrag('a2', -10, 5)
    expect(rehomeTarget(a2, 'a2', 1)).toEqual(homeFor(a2, 'a2', -10, 5))
    const a1 = simWithDrag('a1', 8, 8)
    expect(rehomeTarget(a1, 'a1', 1)).toEqual(homeFor(a1, 'a1', 8, 8))
  })

  it('re-homes anywhere, the corner included, while the trash is hidden', () => {
    const sim = simWithDrag('a2', 30, -30, makeInput({ hole: null }))
    expect(rehomeTarget(sim, 'a2', 1)).toEqual(homeFor(sim, 'a2', 30, -30))
  })

  it('returns null when the release lands on the trash — the survivors keep their old home', () => {
    const sim = simWithDrag('a2', 30 - HOLE_DROP_RADIUS / 2, -30)
    expect(holeDropState(sim, 'a2', 1)).toBe('armed')
    expect(rehomeTarget(sim, 'a2', 1)).toBeNull()
  })

  it('returns null inside the repulsion halo, where a home would fight the physics', () => {
    const nearHole = HOLE_REPEL_RADIUS * 0.8
    const sim = simWithDrag('a1', 30 - nearHole, -30)
    expect(rehomeTarget(sim, 'a1', 1)).toBeNull()
  })

  it('returns null with no active drag', () => {
    const sim = makeSim()
    expect(rehomeTarget(sim, null, 1)).toBeNull()
    expect(rehomeTarget(sim, 'a2', 1)).toBeNull()
  })
})

// A planet's `r` is its FOOTPRINT — its own radius, or its outermost moon
// shell when the moon system reaches further — so spawning subagents has to
// make room rather than grow moons through the neighbours.
describe('footprints and separation', () => {
  /** Two same-tag bodies either side of a shared anchor, nothing else on the map. */
  function pair(r: number): SimState {
    const sim = createSimulation()
    reconcileSimulation(sim, {
      bodies: [
        { id: 'p1', tagId: 1, x: -1, y: 0, r, trash: 'confirm' },
        { id: 'p2', tagId: 1, x: 1, y: 0, r, trash: 'confirm' },
      ],
      anchors: [{ tagId: 1, x: 0, y: 0 }],
      hole: { x: 100, y: -100 },
    })
    return sim
  }

  function spread(sim: SimState): number {
    settleSimulation(sim)
    return Math.hypot(body(sim, 'p1').x - body(sim, 'p2').x, body(sim, 'p1').y - body(sim, 'p2').y)
  }

  it('keeps the two boxes plus the air apart, and a different tag further still', () => {
    const air = NEIGHBOUR_AIR_PX / OUTLINE_ZOOM
    expect(minDistance(square(3), square(3), 1, 0, true)).toBeCloseTo(6 + air, 10)
    expect(minDistance(square(3), square(3), -1, 0, false)).toBeCloseTo(6 + air + CROSS_TAG_EXTRA, 10)
  })

  it('measures along the line between the two, so a corner neighbour sits further off than a side one', () => {
    const air = NEIGHBOUR_AIR_PX / OUTLINE_ZOOM
    const diagonal = minDistance(square(3), square(3), Math.SQRT1_2, Math.SQRT1_2, true)
    expect(diagonal).toBeCloseTo((6 + air) * Math.SQRT2, 10)
  })

  it('reads a lopsided box from the side the neighbour is on, the same from either end', () => {
    // A label hanging below `a`: a neighbour straight under it has to clear
    // the label, one straight above only the body.
    const a: Extent = { left: -1, right: 1, bottom: -3, top: 1 }
    const b = square(1)
    const air = NEIGHBOUR_AIR_PX / OUTLINE_ZOOM
    expect(minDistance(a, b, 0, -1, true)).toBeCloseTo(4 + air, 10)
    expect(minDistance(a, b, 0, 1, true)).toBeCloseTo(2 + air, 10)
    // Seen from the neighbour, the direction flips and the distance holds.
    expect(minDistance(b, a, 0, 1, true)).toBeCloseTo(minDistance(a, b, 0, -1, true), 10)
    expect(minDistance(b, a, -0.6, 0.8, true)).toBeCloseTo(minDistance(a, b, 0.6, -0.8, true), 10)
  })

  it('settles bigger footprints further apart, never inside one another', () => {
    const small = spread(pair(1))
    const withMoons = spread(pair(2.04))
    const many = spread(pair(3))

    expect(withMoons).toBeGreaterThan(small)
    expect(many).toBeGreaterThan(withMoons)
    // The real requirement: the two systems never share space.
    expect(withMoons).toBeGreaterThan(2 * 2.04)
    expect(many).toBeGreaterThan(2 * 3)
  })

  it('keeps them clear as drawn at OUTLINE_ZOOM, where every body is inflated by the counter-zoom', () => {
    const r = 2.04
    expect(spread(pair(r))).toBeGreaterThan(2 * r * bodyZoomFactor(OUTLINE_ZOOM))
  })

  it('wakes a settled clump when a body grows a moon, so the springs walk it open', () => {
    const sim = pair(1)
    // Centre to centre: the repack may turn the pair diagonal (`packSlots`).
    const apart = () => Math.hypot(body(sim, 'p1').x - body(sim, 'p2').x, body(sim, 'p1').y - body(sim, 'p2').y)
    settleSimulation(sim)
    expect([...sim.bodies.values()].every((b) => b.asleep)).toBe(true)
    const before = apart()

    reconcileSimulation(sim, {
      bodies: [
        { id: 'p1', tagId: 1, x: -1, y: 0, r: 2.04, trash: 'confirm' },
        { id: 'p2', tagId: 1, x: 1, y: 0, r: 1, trash: 'confirm' },
      ],
      anchors: [{ tagId: 1, x: 0, y: 0 }],
      hole: { x: 100, y: -100 },
    })
    expect([...sim.bodies.values()].some((b) => b.asleep)).toBe(false)

    // …and it opens gradually rather than jumping: one tick moves it a
    // little, the settle moves it the rest of the way.
    step(sim, 1)
    const afterOneTick = apart()
    expect(afterOneTick).toBeGreaterThan(before)
    expect(afterOneTick - before).toBeLessThan(0.1)

    settleSimulation(sim)
    const settled = apart()
    expect(settled).toBeGreaterThan(afterOneTick)
    expect(settled).toBeGreaterThan(2.04 + 1)
  })
})

// The contact: a pair rests where `minDistance` says, not somewhere inside
// it. The canvas script's soft ramp let cohesion press a settled clump to
// 64–81 % of its minimum, which is how labels spaced to clear each other
// still met (ADR separation-rests-at-the-outline).
describe('separation', () => {
  const REFERENCE_MIN = minDistance(bodyExtent(1, null, square(0)), bodyExtent(1, null, square(0)), 1, 0, true)

  it('rests a settled clump within a few percent of every touching pair’s minimum', () => {
    const sim = mixedCluster()
    const bodies = [...sim.bodies.values()]
    let tightest = Infinity
    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) {
        const a = bodies[i]
        const b = bodies[j]
        const d = Math.hypot(b.x - a.x, b.y - a.y)
        const min = minDistance(a.extent, b.extent, (b.x - a.x) / d, (b.y - a.y) / d, true)
        tightest = Math.min(tightest, d / min)
      }
    }
    expect(tightest).toBeGreaterThan(0.95)
  })

  it('stops a collision in one approach, without bouncing back out', () => {
    // Two bodies seeded deep inside each other's minimum: the contact
    // throws them apart, and they must come to rest at it rather than
    // overshoot past it and fall back in.
    const sim = createSimulation()
    reconcileSimulation(sim, {
      bodies: [
        { id: 'p1', tagId: 1, x: -0.5, y: 0, r: 1, trash: 'confirm' },
        { id: 'p2', tagId: 1, x: 0.5, y: 0, r: 1, trash: 'confirm' },
      ],
      anchors: [{ tagId: 1, x: 0, y: 0 }],
      hole: { x: 100, y: -100 },
    })
    let widest = 0
    let ticks = 0
    while (ticks < 3600 && [...sim.bodies.values()].some((b) => !b.asleep)) {
      step(sim, 1)
      ticks++
      widest = Math.max(widest, Math.hypot(body(sim, 'p1').x - body(sim, 'p2').x, 0))
    }
    expect(ticks).toBeLessThan(3600)
    // The slots keep a pair's organic air on top of the minimum, so the
    // pair rests a little past it; overshooting is going past where it rests.
    const rest = Math.hypot(body(sim, 'p1').x - body(sim, 'p2').x, body(sim, 'p1').y - body(sim, 'p2').y)
    expect(rest).toBeGreaterThan(REFERENCE_MIN * 0.98)
    expect(widest).toBeLessThan(rest * 1.02)
  })

  it('pushes the same overlap equally hard whatever the pair’s size, and harder at full contact the bigger it is', () => {
    const push = (r: number, depth: number) => {
      const min = minDistance(square(r), square(r), 1, 0, true)
      return separation(min, min - depth, true)
    }
    expect(push(2.04, 0.01)).toBeCloseTo(push(1, 0.01), 12)
    expect(push(3, 0.01)).toBeCloseTo(push(1, 0.01), 12)
    expect(push(2.04, 3)).toBeGreaterThan(push(1, 3))
    expect(push(3, 3)).toBeGreaterThan(push(2.04, 3))
  })

  it('never pushes at or beyond the minimum distance, and stays bounded inside it', () => {
    const min = minDistance(square(3), square(3), 1, 0, true)
    expect(separation(min, min, true)).toBe(0)
    expect(separation(min, 0, true)).toBe(separation(min, min / 2, true))
    expect(separation(min, 0, true)).toBeGreaterThan(0)
  })
})

describe('bodyExtent', () => {
  const outline = {
    scale: 1,
    labelTop: -LABEL_TOP_REST_Y,
    labelWidthPx: 180,
    labelHeightPx: 30,
    pillX: BADGE_OFFSET_X,
    pillY: BADGE_OFFSET_Y,
    pillWidthPx: 0,
    pillHeightPx: 0,
  }
  const extent = (r: number, o: PlanetOutline | null) => bodyExtent(r, o, square(0))
  // Everything is measured at OUTLINE_ZOOM: bodies at their counter-zoom
  // there, labels and pills at their px there.
  const zf = bodyZoomFactor(OUTLINE_ZOOM)
  const px = 1 / OUTLINE_ZOOM

  it('is the footprint alone for a bare body, at its counter-zoomed size', () => {
    const bare = extent(2, null)
    expect(bare.right).toBeCloseTo(2 * zf, 12)
    expect(bare.bottom).toBeCloseTo(-2 * zf, 12)
  })

  it('hangs the label below the body and the pill off to the right', () => {
    const plain = extent(0.44, outline)
    expect(plain.left).toBeCloseTo(-90 * px, 12)
    expect(plain.right).toBeCloseTo(90 * px, 12)
    expect(plain.bottom).toBeCloseTo(LABEL_TOP_REST_Y * zf - 30 * px, 12)
    expect(plain.top).toBeCloseTo(BRACKET_INSET * zf, 12)

    const withPill = extent(0.44, { ...outline, pillWidthPx: 200, pillHeightPx: 20 })
    expect(withPill.right).toBeCloseTo(BADGE_OFFSET_X * zf + 200 * px, 12)
    expect(withPill.left).toBe(plain.left)

    // A moon system wider than all of it is measured by its moons.
    expect(extent(8, outline)).toEqual(extent(8, null))
  })

  it('never lets a selected planet’s reticle push its neighbours: the brackets always count', () => {
    const bare = extent(0, { ...outline, labelWidthPx: 0, labelHeightPx: 0 })
    expect(bare.right).toBeCloseTo(BRACKET_INSET * zf, 12)
    expect(bare.top).toBeCloseTo(BRACKET_INSET * zf, 12)
  })
})


// The acceptance check: in ordinary settled clusters, nothing a planet draws
// below or beside it — its label, its pill — touches anything a neighbour
// draws. Measured with rectangles built straight from the drawing constants
// (not from `bodyExtent`), at the default zoom and down to OUTLINE_ZOOM,
// the zoom the outlines are measured at. Further out labels may touch:
// the layout no longer follows the camera there (ADR
// separation-rests-at-the-outline).
describe('settled clusters keep labels and pills clear', () => {
  const AIR_PX = 8

  function rects(sim: SimState, zoom: number, specs: ClusterSpec[], mode: MapStatePills) {
    const out: Array<{ id: string; kind: string; x0: number; x1: number; y0: number; y1: number }> = []
    const perPx = 1 / zoom
    const zf = bodyZoomFactor(zoom)
    for (const spec of specs) {
      const b = body(sim, spec.id)
      const s = scaleFor(spec.status) * zf
      // Body, halo, tick ring and the selection brackets all sit inside this square.
      const edge = BRACKET_INSET * s
      out.push({ id: spec.id, kind: 'body', x0: b.x - edge, x1: b.x + edge, y0: b.y - edge, y1: b.y + edge })
      const label = restingLabelSizePx(spec.title, 'OPUS', FONT)
      // A selected planet hangs its label under the reticle's brackets instead.
      const top = b.y + (spec.selected ? LABEL_SELECTED_REST_Y : LABEL_TOP_REST_Y) * s
      out.push({
        id: spec.id,
        kind: 'label',
        x0: b.x - (label.width / 2) * perPx,
        x1: b.x + (label.width / 2) * perPx,
        y0: top - label.height * perPx,
        y1: top,
      })
      const pill = statePill(session(spec))
      if (pill) {
        const size = statePillSizePx(pill.label, stateDot(pill.key, mode).shape, mode)
        const x = b.x + BADGE_OFFSET_X * s
        const y = b.y + BADGE_OFFSET_Y * s
        out.push({ id: spec.id, kind: pill.label, x0: x, x1: x + size.width * perPx, y0: y - size.height * perPx, y1: y })
      }
    }
    return out
  }

  // Both pill modes: a dot-mode map keeps room only for the resting disc,
  // which must still clear every neighbour.
  for (const mode of ['label', 'dot'] as const) {
    for (const [name, specs] of Object.entries(CLUSTERS)) {
      for (const zoom of [REFERENCE_ZOOM, 40, OUTLINE_ZOOM]) {
        it(`${name}, zoom ${zoom}, ${mode} pills`, () => {
          const sim = settledCluster(specs, mode)
          const drawn = rects(sim, zoom, specs, mode)
          const touching: string[] = []
          for (const a of drawn) {
            if (a.kind === 'body') continue
            for (const b of drawn) {
              if (b.id === a.id) continue
              const gapPx = Math.max(a.x0 - b.x1, b.x0 - a.x1, a.y0 - b.y1, b.y0 - a.y1) * zoom
              if (gapPx < AIR_PX) touching.push(`${a.id} ${a.kind} / ${b.id} ${b.kind}: ${gapPx.toFixed(1)}px`)
            }
          }
          expect(touching).toEqual([])
        })
      }
    }
  }
})

// Selecting a planet moves nothing: the outline already keeps room for the
// label where it hangs under the reticle's brackets, selected or not.
describe('selection moves nothing', () => {
  it('measures the label where it hangs while selected, gauged or not, whether or not it is', () => {
    const spec: ClusterSpec = { id: 'p', status: 'working', title: LONG }
    for (const gauged of [false, true]) {
      const planet = { session: session(spec), scale: ACTIVE_SCALE, secondLine: 'OPUS', gauged }
      const plain = planetOutline({ ...planet, selected: false } as typeof planet, 1, FONT, 'label')
      const selected = planetOutline({ ...planet, selected: true } as typeof planet, 1, FONT, 'label')
      expect(selected).toEqual(plain)

      // The box reaches down past the dropped label's bottom edge.
      const e = bodyExtent(ACTIVE_SCALE, plain, square(0))
      const label = restingLabelSizePx(LONG, 'OPUS', FONT)
      const droppedBottom =
        labelRestY(gauged, true) * ACTIVE_SCALE * bodyZoomFactor(OUTLINE_ZOOM) - label.height / OUTLINE_ZOOM
      expect(e.bottom).toBeLessThanOrEqual(droppedBottom + 1e-12)
    }
  })

  it('selecting a planet in a settled cluster moves no neighbour', () => {
    const specs = CLUSTERS['three, two of them DONE']
    const sim = settledCluster(specs)
    const before = [...sim.bodies.values()].map((b) => ({ id: b.id, x: b.x, y: b.y }))

    // The map re-reconciles when the selection changes; nothing wakes.
    reconcileSimulation(sim, clusterInput(specs.map((s) => ({ ...s, selected: s.id === 'b' }))))
    expect([...sim.bodies.values()].every((b) => b.asleep)).toBe(true)
    step(sim, 120)
    for (const was of before) {
      const now = body(sim, was.id)
      expect(Math.hypot(now.x - was.x, now.y - was.y)).toBeLessThan(1e-6)
    }
  })
})

// A planet's box is much wider than it is tall, so pushed square off the
// face two boxes meet at, a clump was only ever pushed up and down; cohesion
// drew every x onto the barycentre and three planets settled as a column,
// one exactly under the next (ADR separation-rests-at-the-outline, the later
// 2026-09-23 amendment). A settled cluster keeps a clump's shape instead.
describe('settled clusters keep a clump’s shape, not a column', () => {
  /** Two centres closer in x than this fraction of the smaller body's radius stand one under the other. */
  const SAME_X = 0.25

  function sharesX(a: { x: number; r: number }, b: { x: number; r: number }): boolean {
    return Math.abs(a.x - b.x) < SAME_X * Math.min(a.r, b.r)
  }

  /**
   * How much of the clump's bounding box is empty: the box round every
   * planet's outline (`extent`) against the sum of the outlines, each
   * grown by half the air a neighbour keeps. Packed edge to edge the ratio
   * is 1; boxes of unequal size can never tile their bounding box, so a
   * tight clump sits a little above that; a clump that drifted apart
   * leaves most of its box empty.
   */
  function emptiness(bodies: Array<{ x: number; y: number; extent: Extent }>): number {
    const air = NEIGHBOUR_AIR_PX / OUTLINE_ZOOM / 2
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    let filled = 0
    for (const b of bodies) {
      const e = b.extent
      minX = Math.min(minX, b.x + e.left - air)
      maxX = Math.max(maxX, b.x + e.right + air)
      minY = Math.min(minY, b.y + e.bottom - air)
      maxY = Math.max(maxY, b.y + e.top + air)
      filled += (e.right - e.left + 2 * air) * (e.top - e.bottom + 2 * air)
    }
    return ((maxX - minX) * (maxY - minY)) / filled
  }

  /**
   * How much wider than tall the clump is, counted in its own boxes: the
   * bounding box round every outline, its width in average box widths over
   * its height in average box heights. A box is much wider than tall, so
   * in world units even a tight clump is wide; in boxes a round clump is
   * about 1, a column of three about 1/3 and a row of three about 3.
   */
  function boxAspect(bodies: Array<{ x: number; y: number; extent: Extent }>): number {
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    let w = 0
    let h = 0
    for (const b of bodies) {
      const e = b.extent
      minX = Math.min(minX, b.x + e.left)
      maxX = Math.max(maxX, b.x + e.right)
      minY = Math.min(minY, b.y + e.bottom)
      maxY = Math.max(maxY, b.y + e.top)
      w += (e.right - e.left) / bodies.length
      h += (e.top - e.bottom) / bodies.length
    }
    return (maxX - minX) / w / ((maxY - minY) / h)
  }

  /** Steps `sim` until every body sleeps; the number of ticks it took. */
  function ticksToSleep(sim: SimState): number {
    let ticks = 0
    while ([...sim.bodies.values()].some((b) => !b.asleep) && ticks < 10 * SETTLE_BUDGET_TICKS) {
      step(sim, 1)
      ticks++
    }
    return ticks
  }

  for (const [name, specs] of Object.entries(CLUSTERS)) {
    // At OUTLINE_ZOOM only: the layout no longer depends on the zoom.
    it(name, () => {
      const sim = createSimulation()
      reconcileSimulation(sim, clusterInput(specs))
      expect(ticksToSleep(sim)).toBeLessThan(SETTLE_BUDGET_TICKS)
      const bodies = [...sim.bodies.values()]

      const loose = emptiness(bodies)
      expect(loose).toBeGreaterThanOrEqual(1)
      expect(loose).toBeLessThan(MAX_EMPTINESS)

      const aspect = boxAspect(bodies)
      expect(aspect).toBeGreaterThan(0.5)
      expect(aspect).toBeLessThan(2)

      const stacked: string[] = []
      for (let i = 0; i < bodies.length; i++) {
        for (let j = i + 1; j < bodies.length; j++) {
          if (!sharesX(bodies[i], bodies[j])) continue
          // Three planets: no two of them one under the other. Larger
          // clumps pack in rows, and a planet can sit over one in the row
          // below; what they must not do is stand three high.
          if (bodies.length === 3) stacked.push(`${bodies[i].id}/${bodies[j].id}`)
          for (let k = j + 1; k < bodies.length; k++) {
            if (sharesX(bodies[i], bodies[k]) && sharesX(bodies[j], bodies[k])) {
              stacked.push(`${bodies[i].id}/${bodies[j].id}/${bodies[k].id}`)
            }
          }
        }
      }
      expect(stacked).toEqual([])
    })

    it(`${name}: shaken back onto the layout's spiral, it is home again within the budget`, () => {
      // Every body back on its spiral seed, where the boxes pile on one
      // another: the most a clump ever has to sort itself out.
      const input = clusterInput(specs)
      const sim = createSimulation()
      reconcileSimulation(sim, input)
      for (const spec of input.bodies) {
        const b = body(sim, spec.id)
        b.x = spec.x
        b.y = spec.y
        b.asleep = false
      }
      expect(ticksToSleep(sim)).toBeLessThan(SETTLE_BUDGET_TICKS)
    })
  }

  it('neighbours sit offset like bricks, not square on like a grid', () => {
    // Two neighbouring boxes facing each other across a gap (one above the
    // other, or side by side) share most of that face only when they line up.
    for (const [name, specs] of Object.entries(CLUSTERS)) {
      const bodies = [...settledCluster(specs).bodies.values()]
      for (let i = 0; i < bodies.length; i++) {
        for (let j = i + 1; j < bodies.length; j++) {
          const a = bodies[i]
          const b = bodies[j]
          const overX =
            Math.min(a.x + a.extent.right, b.x + b.extent.right) - Math.max(a.x + a.extent.left, b.x + b.extent.left)
          const overY =
            Math.min(a.y + a.extent.top, b.y + b.extent.top) - Math.max(a.y + a.extent.bottom, b.y + b.extent.bottom)
          const tallest = Math.max(a.extent.top - a.extent.bottom, b.extent.top - b.extent.bottom)
          const widest = Math.max(a.extent.right - a.extent.left, b.extent.right - b.extent.left)
          let share = 0
          if (overX > 0 && -overY < tallest) {
            share = overX / Math.min(a.extent.right - a.extent.left, b.extent.right - b.extent.left)
          } else if (overY > 0 && -overX < widest) {
            share = overY / Math.min(a.extent.top - a.extent.bottom, b.extent.top - b.extent.bottom)
          }
          expect(share, `${name}: ${a.id}/${b.id}`).toBeLessThan(0.9)
        }
      }
    }
  })

  it('two clumps homed too close for their boxes rest apart, however hard their homes pull', () => {
    // The layout spaces anchors for bare planets; clumps a label wide
    // overlap there, and must rest off their homes rather than in each other.
    const left = clusterInput(CLUSTERS['six mixed tiers with moons'])
    const right = clusterInput(CLUSTERS['four mixed tiers, one asking'])
    const sim = createSimulation()
    reconcileSimulation(sim, {
      bodies: [
        ...left.bodies,
        ...right.bodies.map((b) => ({ ...b, id: `r-${b.id}`, tagId: 2, x: b.x + 4 })),
      ],
      anchors: [
        { tagId: 1, x: 0, y: 0 },
        { tagId: 2, x: 4, y: 0 },
      ],
      hole: { x: 100, y: -100 },
    })
    settleSimulation(sim)
    const bodies = [...sim.bodies.values()]
    for (const a of bodies) {
      for (const b of bodies) {
        if (a.tagId === b.tagId) continue
        const d = Math.hypot(b.x - a.x, b.y - a.y)
        expect(d / minDistance(a.extent, b.extent, (b.x - a.x) / d, (b.y - a.y) / d, false)).toBeGreaterThan(0.95)
      }
    }
  })

  it('a planet joining a settled clump finds its place within the budget', () => {
    const specs = CLUSTERS['six mixed tiers with moons']
    const sim = createSimulation()
    reconcileSimulation(sim, clusterInput(specs.slice(0, 5)))
    settleSimulation(sim)
    reconcileSimulation(sim, clusterInput(specs))
    expect(ticksToSleep(sim)).toBeLessThan(SETTLE_BUDGET_TICKS)
  })
})

// The hole's label column reaches well left of its round repulsion halo
// when the map is zoomed out, and a planet used to settle right across
// "HISTORY · N sessions". Bonded bodies keep off the column as they keep
// off a neighbour's label.
describe('the hole keeps bodies off its label', () => {
  const HOLE = { x: 30, y: -30 }
  const COUNT = 499

  /** The label column as `Hole` draws it, in world coordinates, straight from its drawing constants. */
  function drawnLabel(zoom: number) {
    const size = holeLabelSizePx(COUNT)
    const right = HOLE.x - (HOLE_RADIUS + HOLE_LABEL_GAP) * bodyZoomFactor(zoom)
    return {
      x0: right - size.width / zoom,
      x1: right,
      y0: HOLE.y - size.height / 2 / zoom,
      y1: HOLE.y + size.height / 2 / zoom,
    }
  }

  function released(at: { x: number; y: number }): SimState {
    const spec: ClusterSpec = { id: 'p', status: 'working', title: LONG }
    const sim = createSimulation()
    reconcileSimulation(sim, {
      bodies: [
        {
          id: 'p',
          tagId: 1,
          x: at.x,
          y: at.y,
          r: ACTIVE_SCALE,
          outline: planetOutline(
            { session: session(spec), scale: ACTIVE_SCALE, secondLine: 'OPUS', gauged: false },
            1,
            FONT,
            'label'
          ),
          trash: 'confirm',
        },
      ],
      // Its home is where it was let go, on the label: the spring keeps
      // pressing it back in, so only the label's push keeps it out.
      anchors: [{ tagId: 1, x: at.x, y: at.y }],
      hole: { ...HOLE, label: holeLabelSizePx(COUNT) },
    })
    settleSimulation(sim)
    return sim
  }

  // Drawn at OUTLINE_ZOOM and closer; further out the drawn column
  // outgrows the box measured at OUTLINE_ZOOM, like every other label.
  for (const zoom of [REFERENCE_ZOOM, OUTLINE_ZOOM]) {
    for (const [where, along] of [
      ['near the hole', 0.8],
      ['at the far end', 0.15],
    ] as const) {
      it(`a body let go on the label ${where}, zoom ${zoom}, settles clear of it`, () => {
        // Let go on the column as drawn at OUTLINE_ZOOM, its widest here.
        const on = drawnLabel(OUTLINE_ZOOM)
        const sim = released({ x: on.x0 + along * (on.x1 - on.x0), y: HOLE.y + 0.1 })
        const p = body(sim, 'p')
        expect(p.asleep).toBe(true)
        const label = drawnLabel(zoom)
        const e = bodyExtent(p.r, p.outline, square(0))
        const gapPx =
          Math.max(label.x0 - (p.x + e.right), p.x + e.left - label.x1, label.y0 - (p.y + e.top), p.y + e.bottom - label.y1) *
          zoom
        expect(gapPx).toBeGreaterThan(0)
      })
    }
  }

  it('measures the column where Hole draws it at OUTLINE_ZOOM', () => {
    const hole = { ...HOLE, labelWidthPx: 200, labelHeightPx: 40 }
    const box = holeLabelBox(hole, square(0))!
    const drawn = { width: 200, height: 40 }
    expect(box.right).toBeCloseTo(HOLE.x - (HOLE_RADIUS + HOLE_LABEL_GAP) * bodyZoomFactor(OUTLINE_ZOOM), 12)
    expect(box.right - box.left).toBeCloseTo(drawn.width / OUTLINE_ZOOM, 12)
    expect(box.top - box.bottom).toBeCloseTo(drawn.height / OUTLINE_ZOOM, 12)
    expect((box.top + box.bottom) / 2).toBeCloseTo(HOLE.y, 12)
    expect(holeLabelBox({ ...hole, labelWidthPx: 0 }, square(0))).toBeNull()
  })
})

// --- Cluster fixtures ---------------------------------------------------------

interface ClusterSpec {
  id: string
  status: SessionStatus
  title: string
  /** A pending decision: NEEDS INPUT rather than DONE. */
  asks?: boolean
  /** Live moons, all still working — the planet waits on them. */
  moons?: number
  /** Selected: the label drops below the reticle's brackets. */
  selected?: boolean
}

const FONT = labelFontPx(1, false)
/** A clump seeded on the spiral is asleep within this many 60 Hz ticks: well under the 5 s a settle may take on screen. */
const SETTLE_BUDGET_TICKS = 4 * 60
/** How much of a settled clump's bounding box may be empty (`emptiness`): at most this many times what its outlines fill. */
const MAX_EMPTINESS = 2.25
const LONG = 'Refactor the session index for speed'

/** The shapes the map shows most: a handful of planets in a tag, mixed tiers, some parked, one with moons. */
const CLUSTERS: Record<string, ClusterSpec[]> = {
  'three, two of them DONE': [
    { id: 'a', status: 'working', title: LONG },
    { id: 'b', status: 'needs_input', title: LONG },
    { id: 'c', status: 'needs_input', title: LONG },
  ],
  'four mixed tiers, one asking': [
    { id: 'a', status: 'working', title: LONG },
    { id: 'b', status: 'needs_input', title: LONG, asks: true },
    { id: 'c', status: 'idle', title: 'Fix login' },
    { id: 'd', status: 'ended', title: LONG },
  ],
  'six mixed tiers with moons': [
    { id: 'a', status: 'working', title: LONG, moons: 3 },
    { id: 'b', status: 'needs_input', title: LONG, asks: true },
    { id: 'c', status: 'working', title: 'Docs pass', moons: 1 },
    { id: 'd', status: 'idle', title: LONG },
    { id: 'e', status: 'ended', title: LONG },
    { id: 'f', status: 'ended', title: 'Spike' },
  ],
  // The selected planet's label hangs lower than a resting one, so the
  // neighbour below it has to keep clear of the dropped label.
  'three, the working one selected': [
    { id: 'a', status: 'working', title: LONG, selected: true },
    { id: 'b', status: 'needs_input', title: LONG },
    { id: 'c', status: 'needs_input', title: LONG },
  ],
  'six with moons, a DONE one selected': [
    { id: 'a', status: 'working', title: LONG, moons: 3 },
    { id: 'b', status: 'needs_input', title: LONG, asks: true },
    { id: 'c', status: 'working', title: 'Docs pass', moons: 1 },
    { id: 'd', status: 'idle', title: LONG },
    { id: 'e', status: 'needs_input', title: LONG, selected: true },
    { id: 'f', status: 'ended', title: 'Spike' },
  ],
}

function scaleFor(status: SessionStatus): number {
  return status === 'ended' ? ENDED_SCALE : status === 'idle' ? IDLE_SCALE : ACTIVE_SCALE
}

function session(spec: ClusterSpec) {
  const moons = spec.moons ?? 0
  return {
    title: spec.title,
    status: spec.status,
    interruptedAt: null,
    pendingDecision: spec.asks ? ({ kind: 'permission' } as unknown as ApiSession['pendingDecision']) : null,
    awaitingSubagents: moons > 0,
    subagents: Array.from({ length: moons }, (_, i) => ({
      id: `${spec.id}-moon${i}`,
      name: 'moon',
      state: 'working' as const,
      startedAt: 0,
    })),
  } as unknown as ApiSession
}

/**
 * A same-tag cluster seeded on the layout's golden-angle spiral, as the
 * scene model seeds one, and settled. A planet with moons is
 * measured by its moon shell, as `buildSceneModel` measures it.
 */
function settledCluster(specs: ClusterSpec[], mode: MapStatePills = 'label'): SimState {
  const sim = createSimulation()
  reconcileSimulation(sim, clusterInput(specs, mode))
  settleSimulation(sim)
  return sim
}

/**
 * The sim input for a cluster, built the way `SpaceMap` builds it: the
 * outline from the scene planet as a whole, `selected` flag and all.
 */
function clusterInput(specs: ClusterSpec[], mode: MapStatePills = 'label'): SimInput {
  const k = 2 * ACTIVE_SCALE + MIN_GAP + SPIRAL_SAFETY_MARGIN
  return {
    bodies: specs.map((spec, i) => {
      const scale = scaleFor(spec.status)
      const moons = spec.moons ?? 0
      const planet = {
        session: session(spec),
        scale,
        secondLine: 'OPUS',
        gauged: false,
        selected: spec.selected ?? false,
      }
      return {
        id: spec.id,
        tagId: 1,
        x: k * Math.sqrt(i) * Math.cos(i * GOLDEN_ANGLE),
        y: k * Math.sqrt(i) * Math.sin(i * GOLDEN_ANGLE),
        r: moons > 0 ? moonOrbitRadius(scale, moons - 1, false) + moonVisuals('working').discRadius : scale,
        outline: planetOutline(planet, 1, FONT, mode),
        trash: 'end',
      }
    }),
    anchors: [{ tagId: 1, x: 0, y: 0 }],
    hole: { x: 100, y: -100 },
  }
}

function mixedCluster(): SimState {
  return settledCluster(CLUSTERS['six mixed tiers with moons'])
}

/** A bare body's box: `r` every way. */
function square(r: number): Extent {
  return { left: -r, right: r, bottom: -r, top: r }
}
