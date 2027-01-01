import { describe, expect, it } from 'vitest'
import type { ApiSession, Tag } from '../lib/types'
import { agentRoom, buildSceneModel, type SceneModel } from '../map/sceneModel'
import {
  createSimulation,
  dragSimBody,
  placeCorner,
  reconcileSimulation,
  dropSimBody,
  moveClump,
  HOLE_REPEL_RADIUS,
  NEIGHBOUR_AIR_PX,
  OUTLINE_ZOOM,
  settleSimulation,
  stepSimulation,
  type PlacedState,
} from '../map/ownPlaces'
import { HOLE_DROP_RADIUS, planetOutline, simulationAwake } from '../map/simulation'
import { parsePlaces } from '../map/placesStore'
import { labelFontPx } from '../map/visuals'
import { useOrbital } from '../store/store'
import { roomBetween } from './roomBetween'

/**
 * The map holds still: what happens to one session must not rearrange the
 * others. Driven through the real scene model, because what used to throw
 * the planets about was the layout being worked out anew from every model
 * (ADR `a-planet-keeps-its-place`).
 */

const NOW = 1_000_000
const FONT = labelFontPx(1, false)
const tags = [
  { id: 1, name: 'work', hue: 210, is_default: 1 },
  { id: 2, name: 'home', hue: 60, is_default: 0 },
  { id: 3, name: 'lab', hue: 120, is_default: 0 },
] as Tag[]

const TITLE = 'Refactor the session index for speed'
const moon = (id: string) => ({ id, name: 'moon', state: 'working', startedAt: 0 })
const asks = { status: 'needs_input', pendingDecision: { kind: 'permission' } } as unknown as Partial<ApiSession>
const done = { status: 'needs_input', pendingDecision: null } as Partial<ApiSession>
const working = { status: 'working', pendingDecision: null } as Partial<ApiSession>
const idle = { status: 'idle', pendingDecision: null } as Partial<ApiSession>

const moons = { subagents: [moon('m1'), moon('m2')] } as unknown as Partial<ApiSession>

const session = (id: string, over: Partial<ApiSession> = {}): ApiSession =>
  ({ id, title: TITLE, cwd: '/p', source: 'web', status: 'working', tagIds: [1], subagents: [], messageCount: 1, firstAt: 1, lastAt: 1, pendingDecision: null, ...over }) as ApiSession

function scene(list: ApiSession[], tags: Tag[]): SceneModel {
  const base = useOrbital.getState()
  return buildSceneModel(
    { ...base, sessions: Object.fromEntries(list.map((s) => [s.id, s])), order: list.map((s) => s.id), tags, sessionsTotal: list.length },
    NOW,
    [],
  )
}

class World {
  readonly sim: PlacedState
  corner: { x: number; y: number } | null = null
  tags = tags
  list: ApiSession[]
  constructor(list: ApiSession[], sim = createSimulation(), at = tags) {
    this.sim = sim
    this.tags = at
    this.list = list
    this.apply(list)
  }

  /** Brings the sim to `list`, lets it rest, and says how far each body that was there already ended from where it stood. */
  apply(list: ApiSession[]): Map<string, number> {
    this.list = list
    const before = new Map([...this.sim.bodies.values()].map((b) => [b.id, { x: b.x, y: b.y }]))
    const model = scene(list, this.tags)
    reconcileSimulation(this.sim, {
      bodies: model.planets.map((p) => ({
        id: p.session.id,
        tagId: p.tagId,
        x: p.x,
        y: p.y,
        r: p.footprint,
        room: agentRoom(p.session.status, 1),
        outline: planetOutline({ ...p, secondLine: p.outlineLine, gauged: false }, 1, FONT, 'label'),
        trash: 'end',
      })),
      anchors: model.anchors,
      hole: { x: model.hole.x, y: model.hole.y },
    })
    this.corner = placeCorner(this.sim, model.hole, this.corner)
    settleSimulation(this.sim)
    const moved = new Map<string, number>()
    for (const [id, at] of before) {
      const b = this.sim.bodies.get(id)
      if (b) moved.set(id, Math.hypot(b.x - at.x, b.y - at.y))
    }
    return moved
  }

  patch(id: string, over: Partial<ApiSession>): Map<string, number> {
    return this.apply(this.list.map((s) => (s.id === id ? { ...s, ...over } : s)))
  }

  /** The least room between any two bodies, as a share of what they keep. */
  tightest(): number {
    const bodies = [...this.sim.bodies.values()]
    const rooms = bodies.flatMap((a, i) => bodies.slice(i + 1).map((b) => roomBetween(a, b)))
    return Math.min(...rooms) / (NEIGHBOUR_AIR_PX / OUTLINE_ZOOM)
  }
}

const far = (moved: Map<string, number>) => Math.max(...moved.values())
// As random as the ids sessions really have, so a new one lands anywhere in the order.
const IDS = ['8c', '1f', 'd2', '4a', 'b7', '63', 'e9', '05', '9d', '2e']
/** A nudge: a planet is 2 across, its box with the label about 10. Re-packing moved them by 10 to 30. */
const NUDGE = 2
/** A body falls asleep this close to its slot (the sleep threshold over the slot spring), a fortieth of a planet. */
const STILL = 0.05
const clump = (n: number) => IDS.slice(0, n).map((id) => session(id))


/** mulberry32: a run of events that is the same every time. */
function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe('planets with places of their own', () => {
  const others = [session('x1', { tagIds: [2] }), session('x2', { tagIds: [2] })]

  for (const n of [2, 3, 5, 8]) {
    it(`${n} in a tag: a session changing state nudges the others once, and going back and forth moves nothing`, () => {
      const w = new World([...clump(n), ...others])
      const round = [asks, done, working, idle, working]
      for (const over of round) expect(far(w.patch(IDS[1], over))).toBeLessThan(NUDGE)
      for (const over of round) expect(far(w.patch(IDS[1], over))).toBeLessThan(STILL)
    })

    it(`${n} in a tag: a session joining it, or a new tag appearing, moves nobody`, () => {
      const w = new World([...clump(n), ...others])
      expect(far(w.apply([...w.list, session(IDS[n])]))).toBeLessThan(STILL)
      expect(far(w.apply([...w.list, session('y', { tagIds: [3] })]))).toBeLessThan(STILL)
      expect(w.tightest()).toBeGreaterThan(0.5)
    })
  }

  it('the trash stays where it is while nothing comes near it', () => {
    const w = new World([...clump(4), ...others])
    const at = w.corner
    w.apply([...w.list, session(IDS[4])])
    expect(w.corner).toEqual(at)
  })

  it('a planet put elsewhere stays there, alone, whatever happens to the others', () => {
    const w = new World([...clump(4), ...others])
    dragSimBody(w.sim, IDS[2], { x: -40, y: 30 })
    dropSimBody(w.sim, IDS[2], 1)
    const moved = w.apply([...w.list, session(IDS[4])])
    for (const [id, by] of moved) if (id !== IDS[2]) expect(by).toBeLessThan(STILL)
    w.patch(IDS[2], asks)
    w.patch(IDS[1], moons)
    const b = w.sim.bodies.get(IDS[2])!
    expect(Math.hypot(b.x + 40, b.y - 30)).toBeLessThan(STILL)
  })

  it('a planet let go close to others stays exactly there, and they make room', () => {
    for (const target of [IDS[0], IDS[3], 'x1']) {
      const w = new World([...clump(6), ...others])
      const on = w.sim.bodies.get(target)!
      const at = { x: on.x + 1, y: on.y }
      dragSimBody(w.sim, IDS[2], at)
      dropSimBody(w.sim, IDS[2], 1)
      settleSimulation(w.sim)
      const put = w.sim.bodies.get(IDS[2])!
      expect(Math.hypot(put.x - at.x, put.y - at.y)).toBeLessThan(STILL)
      expect(w.tightest()).toBeGreaterThan(0.5)
      // …and it is still so after the next change.
      w.patch(IDS[1], asks)
      expect(Math.hypot(put.x - at.x, put.y - at.y)).toBeLessThan(STILL)
    }
  })

  it('a tag put down on another stays there, and the other makes room', () => {
    const w = new World([...clump(4), ...others])
    const to = { ...w.sim.homes.get(1)! }
    const shape = new Map([...w.sim.bodies.values()].filter((b) => b.tagId === 2).map((b) => [b.id, { x: b.slotX, y: b.slotY }]))
    moveClump(w.sim, 2, to)
    moveClump(w.sim, 2, null)
    w.tags = tags.map((t) => (t.id === 2 ? { ...t, anchor_x: to.x, anchor_y: to.y } : t))
    w.apply(w.list)
    for (const [id, slot] of shape) {
      const b = w.sim.bodies.get(id)!
      expect(Math.hypot(b.x - to.x - slot.x, b.y - to.y - slot.y)).toBeLessThan(STILL)
    }
    expect(w.tightest()).toBeGreaterThan(0.5)
  })

  it('a planet starting its first agent moves nobody: the room was kept', () => {
    const w = new World([...clump(5), ...others])
    const agent = { subagents: [moon('m1')] } as unknown as Partial<ApiSession>
    expect(far(w.patch(IDS[1], agent))).toBeLessThan(STILL)
  })

  it('a tag taken by its name keeps its shape and leaves the others alone', () => {
    const w = new World([...clump(4), ...others])
    const home = { ...w.sim.homes.get(1)! }
    const before = new Map([...w.sim.bodies.values()].map((b) => [b.id, { x: b.x, y: b.y }]))
    const to = { x: home.x - 50, y: home.y + 20 }
    moveClump(w.sim, 1, to)
    moveClump(w.sim, 1, null)
    w.tags = tags.map((t) => (t.id === 1 ? { ...t, anchor_x: to.x, anchor_y: to.y } : t))
    w.apply(w.list)
    for (const [id, was] of before) {
      const b = w.sim.bodies.get(id)!
      const by = b.tagId === 1 ? { x: -50, y: 20 } : { x: 0, y: 0 }
      expect(Math.hypot(b.x - was.x - by.x, b.y - was.y - by.y)).toBeLessThan(STILL)
    }
  })

  it('a planet held over another tag rests there with its clump, and moves nobody under it', () => {
    const w = new World([...clump(4), ...others])
    const x1 = w.sim.bodies.get('x1')!
    const at = { x: x1.x, y: x1.y }
    dragSimBody(w.sim, IDS[2], at)
    for (let i = 0; i < 600; i++) stepSimulation(w.sim, 1 / 60)
    expect([...w.sim.bodies.values()].filter((b) => !b.asleep).map((b) => b.id)).toEqual([IDS[2]])
    expect(Math.hypot(x1.x - at.x, x1.y - at.y)).toBeLessThan(STILL)
    dragSimBody(w.sim, IDS[2], null)
    settleSimulation(w.sim)
    expect(simulationAwake(w.sim)).toBe(false)
  })

  it('a tag whose planets have mostly left is stored by its middle, where the next launch centres it', () => {
    const w = new World([...clump(8), ...others])
    w.apply(w.list.filter((s) => s.id === IDS[7] || s.tagIds[0] === 2))
    const home = w.sim.homes.get(1)!
    const b = w.sim.bodies.get(IDS[7])!
    expect(Math.hypot(home.x - b.x, home.y - b.y)).toBeLessThan(STILL)
  })

  it('a clump whose drop could not be saved goes back to where it stood', () => {
    const w = new World([...clump(4), ...others])
    // The automatic circle has moved on since: a new tag spaces it anew.
    w.apply([...w.list, session('y', { tagIds: [3] })])
    const there = new Map([...w.sim.bodies.values()].map((b) => [b.id, { x: b.x, y: b.y }]))
    moveClump(w.sim, 1, { x: -40, y: 30 })
    moveClump(w.sim, 1, null)
    w.tags = tags.map((t) => (t.id === 1 ? { ...t, anchor_x: -40, anchor_y: 30 } : t))
    w.apply(w.list)
    w.tags = tags
    w.apply(w.list)
    for (const [id, was] of there) {
      const b = w.sim.bodies.get(id)!
      expect(Math.hypot(b.x - was.x, b.y - was.y)).toBeLessThan(STILL)
    }
  })

  it('the trash gives way to a clump put beside it, and comes in when the field shrinks', () => {
    const w = new World([...clump(4), ...others])
    const corner = w.corner!
    w.tags = tags.map((t) => (t.id === 1 ? { ...t, anchor_x: corner.x, anchor_y: corner.y } : t))
    w.apply(w.list)
    for (const b of w.sim.bodies.values()) {
      expect(Math.hypot(b.x - w.corner!.x, b.y - w.corner!.y)).toBeGreaterThan(HOLE_REPEL_RADIUS - STILL)
    }
    const pushed = Math.hypot(w.corner!.x, w.corner!.y)
    w.tags = tags.map((t) => (t.id === 1 ? { ...t, anchor_x: 0, anchor_y: 0 } : t))
    w.apply([w.list[0]])
    expect(Math.hypot(w.corner!.x, w.corner!.y)).toBeLessThan(pushed)
  })

  it('takes a planet back from the trash and from its reach', () => {
    for (const off of [HOLE_DROP_RADIUS / 2, HOLE_REPEL_RADIUS * 0.8]) {
      const w = new World([...clump(4), ...others])
      const b = w.sim.bodies.get(IDS[1])!
      const was = { x: b.x, y: b.y }
      dragSimBody(w.sim, IDS[1], { x: w.sim.hole!.x - off, y: w.sim.hole!.y })
      expect(dropSimBody(w.sim, IDS[1], 1)).toBe(false)
      settleSimulation(w.sim)
      expect(Math.hypot(b.x - was.x, b.y - was.y)).toBeLessThan(STILL)
    }
  })

  describe('over a restart', () => {
    /** A map that has been lived with: one planet put far off, one that left, a tag moved by its name. */
    function lived(): World {
      const w = new World([...clump(6), ...others])
      dragSimBody(w.sim, IDS[2], { x: -40, y: 30 })
      dropSimBody(w.sim, IDS[2], 1)
      w.apply(w.list.filter((s) => s.id !== IDS[4]))
      w.patch(IDS[1], moons)
      const to = { x: 25, y: 25 }
      moveClump(w.sim, 2, to)
      moveClump(w.sim, 2, null)
      w.tags = tags.map((t) => (t.id === 2 ? { ...t, anchor_x: to.x, anchor_y: to.y } : t))
      w.apply(w.list)
      return w
    }
    const restarted = (w: World, list = w.list, at = w.tags) =>
      new World(list, createSimulation(parsePlaces(JSON.stringify(w.sim.saved))), at)

    it('everything stands where it stood', () => {
      const w = lived()
      const again = restarted(w)
      for (const was of w.sim.bodies.values()) {
        const b = again.sim.bodies.get(was.id)!
        expect(Math.hypot(b.x - was.x, b.y - was.y)).toBeLessThan(STILL)
      }
    })

    it('so it does when the sessions come in one by one', () => {
      const w = lived()
      const again = restarted(w, [])
      for (let n = 1; n <= w.list.length; n++) again.apply(w.list.slice(0, n))
      for (const was of w.sim.bodies.values()) {
        const b = again.sim.bodies.get(was.id)!
        expect(Math.hypot(b.x - was.x, b.y - was.y)).toBeLessThan(STILL)
      }
    })

    it('a tag moved meanwhile, on another device say, comes with its planets in place around it', () => {
      const w = lived()
      const moved = w.tags.map((t) => (t.id === 2 ? { ...t, anchor_x: 125, anchor_y: 25 } : t))
      const again = restarted(w, w.list, moved)
      for (const id of ['x1', 'x2']) {
        const was = w.sim.bodies.get(id)!
        const b = again.sim.bodies.get(id)!
        expect(Math.hypot(b.x - was.x - 100, b.y - was.y)).toBeLessThan(STILL)
      }
    })

    it('what does not read is as if nothing were stored', () => {
      for (const text of [null, '', 'nonsense', '[]', '{"tags":{"1":{"x":"a"}},"bodies":{"q":{"x":1}}}']) {
        expect(parsePlaces(text)).toEqual({ sizing: null, tags: {}, bodies: {} })
      }
    })
  })

  // Places are kept rather than worked out anew, so errors could pile up.
  it('hundreds of changes later nothing overlaps and the clumps have not drifted apart', () => {
    const states = [asks, done, working, idle, moons, { subagents: [] }]
    const area = ({ bodies }: PlacedState) => {
      const all = [...bodies.values()]
      const width = Math.max(...all.map((b) => b.x + b.extent.right)) - Math.min(...all.map((b) => b.x + b.extent.left))
      const height = Math.max(...all.map((b) => b.y + b.extent.top)) - Math.min(...all.map((b) => b.y + b.extent.bottom))
      return width * height
    }
    for (const seed of [1, 2, 3]) {
      const next = random(seed)
      const pick = <T,>(list: T[]) => list[Math.floor(next() * list.length)]
      const fresh = (n: number) =>
        session(`${Math.floor(next() * 1e9).toString(16)}-${n}`, { tagIds: [pick([1, 1, 2, 3])], title: pick([TITLE, 'Fix login', 'Docs pass']) })
      const w = new World(Array.from({ length: 8 }, (_, i) => fresh(i)))
      const looser: number[] = []
      for (let i = 0; i < 200; i++) {
        const roll = next()
        if (roll < 0.12 && w.list.length < 14) w.apply([...w.list, fresh(i)])
        else if (roll < 0.24 && w.list.length > 4) {
          const gone = pick(w.list)
          w.apply(w.list.filter((s) => s !== gone))
        } else w.patch(pick(w.list).id, pick(states))
        expect(w.tightest()).toBeGreaterThan(0.5)
        looser.push(area(w.sim) / area(new World(w.list).sim))
      }
      looser.sort((a, b) => a - b)
      expect(looser[looser.length / 2]).toBeLessThan(2)
    }
  })
})
