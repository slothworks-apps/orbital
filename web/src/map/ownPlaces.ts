/**
 * Experimental (`OWN_PLACES_KEY`): the map on which every planet has a place of
 * its own, kept over a restart (spec 2027-01-01-places-on-the-map-design). It
 * stands in for `simulation.ts` while the switch is on, function for function
 * (`SpaceMap`'s `physics`); one of the two goes once it is decided.
 *
 * What differs: a planet dragged moves alone and stays where it is put, the
 * others make room for it, its tag is moved by its name, and planets stand
 * closer, by their shape rather than a box round planet and label.
 *
 * The same determinism contract holds: nothing is read but the arguments.
 */

import type { SessionStateKey } from '../lib/types'
import { stateDot, type MapStatePills } from '../lib/stateStyle'
import { fnv1a } from '../lib/hash'
import { bodyZoomFactor } from './camera'
import { MAX_FRAME_DELTA_SEC } from './frameSchedule'
import {
  holeDropState,
  sameOutline,
  type Extent,
  type PlanetOutline,
  type SimBody,
  type SimHole,
  type SimInput,
  type SimInputBody,
  type SimState,
} from './simulation'
import {
  BRACKET_INSET,
  GROUP_LABEL_Y,
  GROUP_PILL_Y,
  HOLE_LABEL_GAP,
  HOLE_RADIUS,
  restingLabelSizePx,
  statePillSizePx,
} from './visuals'

// --- Constants, canvas 4a script -------------------------------------------
// The canvas map is pixel-based; its working planet body is r=34px while the
// world's working planet is r=1 unit, so distances convert at 34px = 1 unit.
// Spring constants (k · distance) are scale-invariant and port unchanged;
// fixed accelerations and radii are multiplied by PX.

/** World units per canvas-4a pixel. */
const PX = 1 / 34

/** Velocity damping per tick (canvas: `* 0.92`). */
const DAMPING = 0.92
/**
 * Spring from each body to its place — its clump's home plus its slot
 * (`placeSlots`) — per tick. Twice the critical stiffness for DAMPING
 * ((1 − DAMPING)² / 4 per tick²), so a damping ratio of about 0.7: the
 * fastest a spring settles to within a few percent.
 */
const SLOT_K = (1 - DAMPING) ** 2 / 2

/**
 * The canvas 4a footer's clearances between two bare bodies: "96 px same
 * tag, 190 px across tags".
 *
 * Only half their DIFFERENCE is used, the map being packed tighter than the
 * canvas: how much further off a different tag sits
 * than a tag-mate, which is what tells two clusters apart. The canvas planets
 * carry no labels; the map's do, so what two neighbours keep clear of is
 * their whole drawn outline (`bodyExtent`) plus NEIGHBOUR_AIR_PX.
 */
const CANVAS_SAME_TAG_GAP = 96 * PX
const CANVAS_CROSS_TAG_GAP = 190 * PX
/** How much further apart two bodies of different tags rest than two tag-mates (canvas 4a, the footer's two gaps apart). */
export const CROSS_TAG_EXTRA = (CANVAS_CROSS_TAG_GAP - CANVAS_SAME_TAG_GAP) / 2
/**
 * Empty room between two neighbours' drawn outlines, in CSS px — so the
 * closest two things on neighbouring planets (a label and a pill, say) are
 * never nearer than this on screen. NOT a canvas value: the canvas has no
 * labels to keep apart.
 */
export const NEIGHBOUR_AIR_PX = 14

/**
 * How deep into the trash's label a body is pushed back at full strength, as
 * a fraction of the overlap the two can have (`holeLabelPush`).
 */
const LABEL_RAMP = 0.03
/** Dashpot on a body's speed into the trash's label, per tick, so it comes to rest there instead of ringing. */
const LABEL_DAMPING = 0.3

/**
 * The trash's repulsion halo: resting bodies inside get pushed out. NOT the
 * canvas's 300: with planets this close to each other, that much empty map
 * round the trash made every fit smaller.
 */
export const HOLE_REPEL_RADIUS = 160 * PX
/** Repulsion acceleration at the hole's centre, linear falloff to the halo edge (canvas: `1.1` px). */
const HOLE_REPEL_STRENGTH = 1.1 * PX

/**
 * A sleeping body wakes when net acceleration exceeds this. This and the two
 * below are a tenth of the canvas's (`0.025`, `0.03`, `0.02` px): at those a
 * body fell asleep up to a fifth of a planet short of its place, more than
 * the air between two neighbours.
 */
const WAKE_ACCEL = 0.0025 * PX
/** A body sleeps below this speed… */
const SLEEP_SPEED = 0.003 * PX
/** …and this acceleration. */
const SLEEP_ACCEL = 0.002 * PX

/** Fixed timestep — the canvas script runs at 60Hz and the constants are per-tick. */
const TICK_SEC = 1 / 60
/**
 * Substep cap per stepSimulation call: enough to cover the longest frame the
 * map's frame budget hands out (MAX_FRAME_DELTA_SEC, so the lowest background
 * cap still runs the sim at full speed), and no more, so a hitch never runs a
 * long catch-up loop.
 */
const MAX_SUBSTEPS = Math.ceil(MAX_FRAME_DELTA_SEC / TICK_SEC)
/**
 * How far past a whole tick the accumulated time may be spent early. A 60Hz
 * display whose frames arrive a hair under TICK_SEC apart would otherwise
 * alternate zero ticks and two; with the slack every frame still gets one,
 * and the debt is paid back from the next.
 */
const TICK_SLACK = 0.25
/** settleSimulation's runaway guard, far above any real convergence (~60 s of sim time). */
const SETTLE_MAX_TICKS = 3600

// --- Types ------------------------------------------------------------------

/** A body of `simulation.ts`, and what this layout knows of it besides. */
export interface PlacedBody extends SimBody {
  /** Somebody put it here (`dropSimBody`): it gives way last, and never tidies itself. */
  placed: boolean
  /** `PlacedInputBody.room`. */
  room: number
  /** `bodyParts`: what the layout keeps clear of the others, by its shape rather than the box round it. */
  parts: Extent[]
}

export interface PlacedInputBody extends SimInputBody {
  /**
   * The radius kept free round it whether or not it is filled yet: the
   * first orbit of a planet that may start agents. Never less than `r`.
   */
  room?: number
}

export interface PlacedInput extends SimInput {
  bodies: PlacedInputBody[]
}

/** Where everything stood, in map coordinates: what survives a restart (`placesStore`). */
export interface SavedPlaces {
  /** `SimInput.sizing` they were laid out for. */
  sizing: string | null
  /** Each tag's home, and the stored anchor it came from, or null for an automatic one. */
  tags: Record<string, { x: number; y: number; anchor: { x: number; y: number } | null }>
  bodies: Record<string, { tagId: number; x: number; y: number; placed: boolean }>
}



export interface PlacedState extends SimState {
  bodies: Map<string, PlacedBody>
  /** The tag whose clump is in hand (`moveClump`): it goes where it is put, over the others. */
  heldTag: number | null
  /** What is known of where things stood, the ones not on the map now included. */
  saved: SavedPlaces
}


// --- API ---------------------------------------------------------------------

/** Nothing known yet. */
export const noPlaces = (): SavedPlaces => ({ sizing: null, tags: {}, bodies: {} })

export function createSimulation(saved: SavedPlaces = noPlaces()): PlacedState {
  return {
    bodies: new Map(),
    anchors: new Map(),
    homes: new Map(),
    homesBefore: new Map(),
    sizing: saved.sizing ?? undefined,
    hole: null,
    accumulator: 0,
    clumpStays: true,
    heldOver: null,
    heldTag: null,
    saved,
  }
}

/**
 * Brings the sim in line with a fresh scene model: bodies appear at their
 * deterministic seed, leave when the model drops them, and change tag or
 * radius in place (the springs then walk them — a retag is a walk, never a
 * cut, per the `retag-migration-motion` ADR).
 *
 * A body keeps its slot and a clump its home from one reconcile to the next
 * (ADR `a-planet-keeps-its-place`): a change moves what it touches and
 * nothing else. Any structural change wakes every body; one with nowhere to
 * go is asleep again a tick later.
 */
export function reconcileSimulation(sim: PlacedState, input: PlacedInput): void {
  let structuralChange = false
  const arrived: PlacedBody[] = []
  const grown = new Set<PlacedBody>()
  const left = new Set<number>()

  const seen = new Set<string>()
  for (const spec of input.bodies) {
    seen.add(spec.id)
    const existing = sim.bodies.get(spec.id)
    if (!existing) {
      const body: PlacedBody = {
        id: spec.id,
        tagId: spec.tagId,
        r: spec.r,
        outline: spec.outline ?? null,
        room: spec.room ?? spec.r,
        extent: { left: -spec.r, right: spec.r, bottom: -spec.r, top: spec.r },
        parts: [],
        slotX: 0,
        slotY: 0,
        slotted: false,
        placed: false,
        seedX: spec.x,
        seedY: spec.y,
        trash: spec.trash,
        x: spec.x,
        y: spec.y,
        vx: 0,
        vy: 0,
        ax: 0,
        ay: 0,
        asleep: false,
        drag: null,
      }
      sim.bodies.set(spec.id, body)
      arrived.push(body)
      structuralChange = true
      continue
    }
    if (existing.tagId !== spec.tagId) {
      left.add(existing.tagId)
      existing.tagId = spec.tagId
      existing.slotted = false
      existing.placed = false
      structuralChange = true
    }
    if (existing.r !== spec.r || existing.room !== (spec.room ?? spec.r)) {
      // A moon appearing widens the body: the neighbours it reaches have to
      // be awake for the springs to walk them out.
      existing.r = spec.r
      existing.room = spec.room ?? spec.r
      grown.add(existing)
      structuralChange = true
    }
    if (!sameOutline(existing.outline, spec.outline ?? null)) {
      // Same reason: a pill appearing or a title growing widens what the
      // neighbours have to keep clear of.
      existing.outline = spec.outline ?? null
      grown.add(existing)
      structuralChange = true
    }
    existing.trash = spec.trash
    existing.seedX = spec.x
    existing.seedY = spec.y
  }

  for (const [id, body] of [...sim.bodies]) {
    if (!seen.has(id)) {
      sim.bodies.delete(id)
      left.add(body.tagId)
      structuralChange = true
    }
  }

  const before = sim.anchors
  /** Clumps just put somewhere: the others make room for them. */
  const put = new Set<number>()
  sim.anchors = new Map(input.anchors.map(({ tagId, x, y, stored = false }) => [tagId, { x, y, stored }]))
  for (const tagId of [...sim.homes.keys()]) {
    const was = before.get(tagId)
    const now = sim.anchors.get(tagId)
    if (was && now && was.stored === now.stored && (!now.stored || (was.x === now.x && was.y === now.y))) continue
    const back = now?.stored ? undefined : sim.homesBefore.get(tagId)
    if (now?.stored && !was?.stored && !sim.homesBefore.has(tagId)) sim.homesBefore.set(tagId, sim.homes.get(tagId)!)
    if (!now?.stored) sim.homesBefore.delete(tagId)
    if (now) {
      const { x, y } = back ?? now
      sim.homes.set(tagId, { x, y })
      put.add(tagId)
    } else sim.homes.delete(tagId)
  }
  for (const [tagId, { x, y, stored }] of sim.anchors) {
    const was = sim.saved.tags[tagId]
    if (sim.homes.has(tagId) || !was) continue
    const same = stored ? was.anchor !== null && was.anchor.x === x && was.anchor.y === y : was.anchor === null
    sim.homes.set(tagId, same ? { x: was.x, y: was.y } : { x, y })
    // Put elsewhere since: what stood round the old home stands round the new.
    if (!same) shiftSaved(sim, tagId, x - was.x, y - was.y)
  }
  for (const body of arrived) {
    const was = sim.saved.bodies[body.id]
    const home = sim.homes.get(body.tagId)
    if (!was || !home || was.tagId !== body.tagId) continue
    body.slotX = was.x - home.x
    body.slotY = was.y - home.y
    body.slotted = true
    body.placed = was.placed
  }
  if (sim.sizing !== input.sizing) {
    sim.sizing = input.sizing
    for (const body of sim.bodies.values()) body.slotted = body.placed
    structuralChange = true
  }
  // The trash appearing or going pushes bodies out of the corner or frees
  // it — either way everyone has to be awake to notice.
  if ((sim.hole === null) !== (input.hole === null)) structuralChange = true
  sim.hole = input.hole && {
    x: input.hole.x,
    y: input.hole.y,
    labelWidthPx: input.hole.label?.width ?? 0,
    labelHeightPx: input.hole.label?.height ?? 0,
  }

  if (structuralChange || put.size > 0) {
    for (const body of sim.bodies.values()) {
      bodyExtent(Math.max(body.r, body.room), body.outline, body.extent)
      body.parts = bodyParts(Math.max(body.r, body.room), body.outline)
      body.asleep = false
    }
    placeSlots(sim, grown, left, put)
  }
  wakeMoved(sim)
  for (const body of arrived) {
    const home = sim.homes.get(body.tagId)
    body.x = (home?.x ?? body.seedX) + body.slotX
    body.y = (home?.y ?? body.seedY) + body.slotY
  }
  rememberPlaces(sim)
}

/** The most bodies `SavedPlaces` keeps, oldest out first: ended sessions whose place nobody asked for in a long while. */
const SAVED_MAX = 500

/** Writes where everything belongs now into `sim.saved`. */
function rememberPlaces(sim: PlacedState): void {
  const { saved } = sim
  saved.sizing = sim.sizing ?? null
  for (const [tagId, { x, y }] of sim.homes) {
    const anchor = sim.anchors.get(tagId)
    saved.tags[tagId] = { x, y, anchor: anchor?.stored ? { x: anchor.x, y: anchor.y } : null }
  }
  for (const { id, tagId, slotX, slotY, placed } of sim.bodies.values()) {
    const home = sim.homes.get(tagId)
    if (!home) continue
    // Taken out and put back in, so the order is by when each was last there.
    delete saved.bodies[id]
    saved.bodies[id] = { tagId, x: home.x + slotX, y: home.y + slotY, placed }
  }
  const ids = Object.keys(saved.bodies)
  for (const id of ids.slice(0, Math.max(0, ids.length - SAVED_MAX))) delete saved.bodies[id]
}

/** Takes the places of a tag's absent bodies along when its home moves. */
function shiftSaved(sim: PlacedState, tagId: number, dx: number, dy: number): void {
  for (const [id, body] of Object.entries(sim.saved.bodies)) {
    if (body.tagId !== tagId || sim.bodies.get(id)?.slotted) continue
    body.x += dx
    body.y += dy
  }
}

/**
 * How far from `anchor` along (`ux`, `uy`) a clump whose boxes (relative to
 * its home) are `boxes` first clears every box in `placed`, by
 * CROSS_GAP: the stretches of the ray where one of its boxes would overlap
 * one placed, and the nearest free point past them.
 */
function clumpClearAlong(
  boxes: Extent[],
  placed: Extent[],
  anchor: { x: number; y: number },
  ux: number,
  uy: number
): number {
  const blocked: Array<[number, number]> = []
  for (const b of boxes) {
    for (const p of placed) {
      const [enter, leave] = throughBox(b, p, CROSS_GAP, anchor.x, anchor.y, ux, uy)
      if (enter < leave && leave > 0) blocked.push([enter, leave])
    }
  }
  blocked.sort((a, b) => a[0] - b[0])
  let t = 0
  for (const [enter, leave] of blocked) if (enter <= t && t < leave) t = leave
  return t
}

function boxAt({ extent: e }: PlacedBody, x: number, y: number): Extent {
  return { left: x + e.left, right: x + e.right, bottom: y + e.bottom, top: y + e.top }
}

/** The body's `parts` when it stands at (`x`, `y`). */
function partsAt(body: PlacedBody, x: number, y: number): Extent[] {
  return body.parts.map((e) => ({ left: x + e.left, right: x + e.right, bottom: y + e.bottom, top: y + e.top }))
}

/**
 * Finds a home for each of the clumps in `fresh`, packed but not standing
 * anywhere yet: its anchor, or as little off it as clears everything on the
 * map by CROSS_GAP. The layout spaces anchors for bare planets
 * (`clusterAnchors`), and a clump a label wide is several times that.
 *
 * Clumps already standing are not its business: they stay, and only single
 * planets give way (`makeRoom`). Following the anchors, which the layout works
 * out anew from all the tags, sent the whole map round its circle whenever a
 * tag appeared or one clump grew.
 */
function placeHomes(sim: PlacedState, fresh: ReadonlySet<number>): void {
  if (fresh.size === 0) return
  let midX = 0
  let midY = 0
  for (const anchor of sim.anchors.values()) {
    midX += anchor.x / sim.anchors.size
    midY += anchor.y / sim.anchors.size
  }
  const placed: Extent[] = []
  const boxes = (tagId: number, at: { x: number; y: number }) =>
    [...sim.bodies.values()].filter((b) => b.tagId === tagId).flatMap((b) => partsAt(b, at.x + b.slotX, at.y + b.slotY))
  for (const [tagId, home] of sim.homes) if (!fresh.has(tagId) && tagId !== sim.heldTag) placed.push(...boxes(tagId, home))
  for (const [tagId, anchor] of sim.anchors) {
    if (!fresh.has(tagId)) continue
    const from = sim.homes.get(tagId) ?? anchor
    const own = boxes(tagId, { x: 0, y: 0 })
    // Out from the middle first; of SLOT_DIRECTIONS directions, the one
    // that clears in the shortest move keeps the clump nearest its anchor.
    const out = Math.atan2(from.y - midY, from.x - midX)
    let best = Infinity
    const home = { x: from.x, y: from.y }
    for (let k = 0; k < SLOT_DIRECTIONS && best > 0; k++) {
      const angle = out + (k * 2 * Math.PI) / SLOT_DIRECTIONS
      const t = clumpClearAlong(own, placed, from, Math.cos(angle), Math.sin(angle))
      if (t < best - 1e-9) {
        best = t
        home.x = from.x + t * Math.cos(angle)
        home.y = from.y + t * Math.sin(angle)
      }
    }
    sim.homes.set(tagId, home)
    placed.push(...boxes(tagId, home))
  }
}

/**
 * Where the trash sits (and the suns' row, which is placed against it): where
 * it already is, for as long as nothing comes to rest within its reach.
 * `wanted`, the layout's corner, follows the size of the whole field, so the
 * trash used to jump with every session that came or changed size.
 *
 * It moves to `wanted` — further out along its diagonal where a clump rests
 * there — when it is in the way, or when the field has shrunk so much that
 * it is left CORNER_SLACK times too far out. Written into `sim.hole` while
 * the trash is shown. Call after `reconcileSimulation`.
 */
export function placeCorner(
  sim: PlacedState,
  wanted: { x: number; y: number },
  previous: { x: number; y: number } | null
): { x: number; y: number } {
  const label: Extent = { left: 0, right: 0, bottom: 0, top: 0 }
  const clear = (at: { x: number; y: number }) => {
    const column = sim.hole && holeLabelBox({ ...sim.hole, x: at.x, y: at.y }, label)
    for (const body of sim.bodies.values()) {
      const home = sim.homes.get(body.tagId)
      if (!home) continue
      const box = boxAt(body, home.x + body.slotX, home.y + body.slotY)
      if (Math.hypot(home.x + body.slotX - at.x, home.y + body.slotY - at.y) < HOLE_REPEL_RADIUS) return false
      if (column && overlaps(box, column, SAME_GAP)) return false
    }
    return true
  }
  const distance = Math.hypot(wanted.x, wanted.y) || 1
  const inward = Math.max(0, distance - CORNER_NEARER)
  let out = inward
  let corner = { x: (wanted.x / distance) * out, y: (wanted.y / distance) * out }
  while (!clear(corner) && out < distance + CORNER_MAX_PUSH) {
    out += 1
    corner = { x: (wanted.x / distance) * out, y: (wanted.y / distance) * out }
  }
  if (previous && clear(previous) && Math.hypot(previous.x, previous.y) <= CORNER_SLACK * out) {
    corner = { x: previous.x, y: previous.y }
  }
  if (sim.hole) {
    sim.hole.x = corner.x
    sim.hole.y = corner.y
  }
  return corner
}

/** How much nearer than the layout's corner the trash sits: its reach is that much smaller here (`HOLE_REPEL_RADIUS`). */
export const CORNER_NEARER = 4
/** How many times further out than needed the trash may be left by a field that shrank, before it comes in. */
const CORNER_SLACK = 1.5
/** `placeCorner`'s runaway guard, world units: far past any field. */
const CORNER_MAX_PUSH = 1000

/**
 * Lets go of a dragged body where it is. It stays exactly there, for it was
 * put there; whoever it is too close to — of its tag or another — moves aside
 * as far as their outlines and the room kept for agents need (`makeRoom`).
 *
 * False when it goes back where it was: let go on the trash or within its
 * reach, where nothing may rest. What the trash does with it is
 * `holeDropState`'s to say, read before this.
 */
export function dropSimBody(sim: PlacedState, id: string, zoomFactor: number): boolean {
  const body = sim.bodies.get(id)
  if (!body?.drag) return false
  const { x, y } = body.drag
  const drop = holeDropState(sim, id, zoomFactor)
  dragSimBody(sim, id, null)
  if (drop === 'armed' || drop === 'refused') return false
  if (sim.hole && Math.hypot(x - sim.hole.x, y - sim.hole.y) < HOLE_REPEL_RADIUS) return false
  return placeSimBody(sim, id, { x, y })
}

/** Puts a body at `at`, for good (`placed`); the others make room for it. */
export function placeSimBody(sim: PlacedState, id: string, at: { x: number; y: number }): boolean {
  const body = sim.bodies.get(id)
  const home = body && sim.homes.get(body.tagId)
  if (!body || !home) return false
  body.slotX = at.x - home.x
  body.slotY = at.y - home.y
  body.slotted = true
  body.placed = true
  makeRoom(sim, new Set(), new Set([body]))
  wakeMoved(sim)
  rememberPlaces(sim)
  return true
}

/** Wakes whoever is not where it belongs: `settleSimulation` looks only at who is awake. */
function wakeMoved(sim: PlacedState): void {
  for (const body of sim.bodies.values()) {
    const home = sim.homes.get(body.tagId)
    if (home && Math.hypot(home.x + body.slotX - body.x, home.y + body.slotY - body.y) * SLOT_K > WAKE_ACCEL) body.asleep = false
  }
}

/**
 * Takes a tag's whole clump along, its home to `home`, every planet keeping
 * its place in it. It stays over the others while it is in hand; storing the
 * home as the tag's anchor is what makes them give it room.
 * `null` lets go of it.
 */
export function moveClump(sim: PlacedState, tagId: number, home: { x: number; y: number } | null): void {
  sim.heldTag = home ? tagId : null
  const at = sim.homes.get(tagId)
  if (!home || !at) return
  // Where a drop that could not be saved returns it.
  if (!sim.anchors.get(tagId)?.stored && !sim.homesBefore.has(tagId)) sim.homesBefore.set(tagId, { ...at })
  const dx = home.x - at.x
  const dy = home.y - at.y
  sim.homes.set(tagId, { x: home.x, y: home.y })
  shiftSaved(sim, tagId, dx, dy)
  for (const body of sim.bodies.values()) {
    if (body.tagId !== tagId) continue
    body.x += dx
    body.y += dy
    body.asleep = false
  }
}

/**
 * Pins a body to the pointer (world coordinates) or releases it (`null`), to
 * go back to its place. `dropSimBody` lets go of it where it is.
 */
export function dragSimBody(
  sim: PlacedState,
  id: string,
  position: { x: number; y: number } | null
): void {
  const body = sim.bodies.get(id)
  if (!body) return
  body.drag = position ? { x: position.x, y: position.y } : null
  if (position) {
    body.x = position.x
    body.y = position.y
  }
  body.asleep = false
}

/**
 * Advances the simulation by `dtSeconds`, in fixed 60Hz ticks. Time
 * accumulates across calls, so a 120Hz display runs one tick every other
 * frame rather than one every frame (which ran the sim at double speed), and
 * a 30 fps cap runs two a frame. Capped at MAX_SUBSTEPS per call, so a
 * hitched frame catches up smoothly instead of exploding the springs.
 * Deterministic: same state + same dt sequence = bit-identical results. The
 * camera does not enter: everything is measured at OUTLINE_ZOOM.
 */
export function stepSimulation(sim: PlacedState, dtSeconds: number): void {
  sim.accumulator += Math.min(Math.max(0, dtSeconds), MAX_SUBSTEPS * TICK_SEC)
  const substeps = Math.min(MAX_SUBSTEPS, Math.floor(sim.accumulator / TICK_SEC + TICK_SLACK))
  sim.accumulator -= substeps * TICK_SEC
  for (let i = 0; i < substeps; i++) tick(sim)
}

/**
 * Runs the sim to rest synchronously — the reduced-motion path: the springs
 * converge before anything is drawn. Bounded by SETTLE_MAX_TICKS as a
 * runaway guard.
 */
export function settleSimulation(sim: PlacedState): void {
  for (let i = 0; i < SETTLE_MAX_TICKS; i++) {
    let anyAwake = false
    for (const body of sim.bodies.values()) {
      if (!body.asleep) anyAwake = true
    }
    if (!anyAwake) break
    tick(sim)
  }
}

/**
 * Where the simulation will come to rest, worked out on a copy — `sim`
 * itself is not touched. Every copied body's `extent` is filled in, so the
 * result says both where each body stops and what its drawing covers.
 *
 * For fit (`fitViewTo`), which runs on the first frame, before the live
 * clumps have walked out of their spiral seeds. The layout does not depend
 * on the camera, so one settled copy frames every zoom fit tries. An
 * allocation per call, which is fine for a keystroke and never runs in a
 * frame loop.
 */
export function settledCopy(sim: PlacedState): PlacedState {
  const copy = createSimulation(noPlaces())
  for (const [id, body] of sim.bodies) {
    // Undragged, since the copy has no pointer to follow.
    copy.bodies.set(id, { ...body, extent: { ...body.extent }, drag: null, asleep: false })
  }
  for (const [tagId, anchor] of sim.anchors) copy.anchors.set(tagId, { ...anchor })
  for (const [tagId, home] of sim.homes) copy.homes.set(tagId, { x: home.x, y: home.y })
  copy.hole = sim.hole && { ...sim.hole }
  settleSimulation(copy)
  for (const body of copy.bodies.values()) bodyExtent(Math.max(body.r, body.room), body.outline, body.extent)
  return copy
}

/**
 * The one zoom every outline is measured at: labels and pills at their
 * size in world units there, bodies and moon systems at their counter-zoom
 * (`bodyZoomFactor`) there. The layout never follows the camera.
 *
 * It used to (ADR `separation-rests-at-the-outline`): the labels are fixed
 * CSS px, so measured at the live zoom every box grew as the camera zoomed
 * out, the clumps spread, fit zoomed out further to hold them, and on a map
 * with the detail panel open it never stopped. Measured at one zoom, the
 * layout is a fixed picture and fit frames it in one go.
 *
 * The trade: labels keep their size on screen, so the further in from here,
 * the more air between planets; the further out, the sooner labels touch. It
 * is the zoom the map is read at. Lower values (20, once) kept labels apart
 * zoomed far out, at the price of planets several times their own size apart
 * everywhere else. It costs little: a tighter map is fitted closer, and
 * `bodyParts` nests labels between planets, so eighteen sessions fitted into
 * a laptop's window at about half this zoom still have none touching.
 */
export const OUTLINE_ZOOM = 60

/** World units per CSS px of a label or pill at OUTLINE_ZOOM. */
const OUTLINE_PER_PX = 1 / OUTLINE_ZOOM
/** The counter-zoom bodies are measured with, at OUTLINE_ZOOM. */
const OUTLINE_BODY_FACTOR = bodyZoomFactor(OUTLINE_ZOOM)

/**
 * What a group's body draws around itself, for `bodyExtent`: its name under
 * the ellipse and its pill centred over it (canvas `Feature - Galaxy` 85b).
 */
export function groupOutline(
  name: string,
  pill: { label: string; key: SessionStateKey } | null,
  planetScale: number,
  labelFont: { title: number; family: number },
  pillMode: MapStatePills,
  secondLine: string | null = null,
): PlanetOutline {
  const label = restingLabelSizePx(name, secondLine, labelFont)
  const size = pill ? statePillSizePx(pill.label, stateDot(pill.key, pillMode).shape, pillMode) : { width: 0, height: 0 }
  return {
    scale: planetScale,
    labelTop: -GROUP_LABEL_Y,
    labelWidthPx: label.width,
    labelHeightPx: label.height,
    pillX: 0,
    pillY: GROUP_PILL_Y + (size.height * OUTLINE_PER_PX) / (planetScale * OUTLINE_BODY_FACTOR),
    pillWidthPx: size.width / 2,
    pillHeightPx: size.height,
  }
}

/**
 * The box a body's drawing covers at OUTLINE_ZOOM, written into `out`
 * (and returned): the union of
 *
 * - the body, as a square — its moon system (`r`) or the selection
 *   reticle's corner brackets, whichever is wider. The brackets count
 *   whether or not the planet is selected, so the reticle itself never
 *   shoves the neighbours;
 * - the label below it, measured where it hangs while the planet is
 *   selected (`planetOutline`), so the room for the dropped label is
 *   already there and selecting never moves a neighbour;
 * - the state pill to its right, when it wears one.
 *
 * Body parts are measured at their counter-zoomed size there
 * (`bodyZoomFactor`), the label and pill at their CSS px there. A box and not a circle round the centre, because
 * the label is wide and flat: a circle holding it would also claim the
 * empty space above it, and a clump of such circles packed half again as
 * loosely as its labels needed — too loosely for a fit of several clusters
 * to find any zoom that holds them. Pure; `out` keeps the frame loop free
 * of allocations.
 */
export function bodyExtent(r: number, outline: PlanetOutline | null, out: Extent): Extent {
  let half = r * OUTLINE_BODY_FACTOR
  if (!outline) {
    out.left = -half
    out.right = half
    out.bottom = -half
    out.top = half
    return out
  }
  const perPx = OUTLINE_PER_PX
  const s = outline.scale * OUTLINE_BODY_FACTOR
  half = Math.max(half, BRACKET_INSET * s)
  const labelHalf = (outline.labelWidthPx / 2) * perPx
  out.left = -Math.max(half, labelHalf)
  out.right = Math.max(half, labelHalf)
  out.bottom = -Math.max(half, outline.labelTop * s + outline.labelHeightPx * perPx)
  out.top = half
  if (outline.pillWidthPx > 0) {
    out.right = Math.max(out.right, outline.pillX * s + outline.pillWidthPx * perPx)
    out.top = Math.max(out.top, outline.pillY * s)
  }
  return out
}

/**
 * The shape a body keeps clear of the others, at OUTLINE_ZOOM: itself with its
 * moons (`r`) or brackets, its label, and its pill, each a box of its own.
 * `bodyExtent` is the one box round them all, and it is mostly empty: a label
 * is several times as wide as the planet over it, so laid out by that box
 * every planet kept a label's width of nothing on both sides.
 */
export function bodyParts(r: number, outline: PlanetOutline | null): Extent[] {
  const s = (outline?.scale ?? 0) * OUTLINE_BODY_FACTOR
  const half = Math.max(r * OUTLINE_BODY_FACTOR, BRACKET_INSET * s)
  const parts = [{ left: -half, right: half, bottom: -half, top: half }]
  if (!outline) return parts
  const labelHalf = (outline.labelWidthPx / 2) * OUTLINE_PER_PX
  const labelTop = -outline.labelTop * s
  parts.push({ left: -labelHalf, right: labelHalf, bottom: labelTop - outline.labelHeightPx * OUTLINE_PER_PX, top: labelTop })
  if (outline.pillWidthPx > 0) {
    const x = outline.pillX * s
    const y = outline.pillY * s
    parts.push({ left: x, right: x + outline.pillWidthPx * OUTLINE_PER_PX, bottom: y - outline.pillHeightPx * OUTLINE_PER_PX, top: y })
  }
  return parts
}

/** `bodyTopAt`'s box, reused so the frame loop never allocates. */
const DRAWN_SCRATCH: Extent = { left: 0, right: 0, bottom: 0, top: 0 }

/**
 * How far above its centre `body`'s drawing reaches at the live `zoom`: the
 * top of what it draws now, not of the room it keeps (`room`), measured at OUTLINE_ZOOM, carried to that zoom's
 * counter-zoom. Everything above the centre (the moon system, the reticle's
 * brackets, the pill's anchor) is a body part scaled by `bodyZoomFactor`;
 * the label hangs below and plays no part.
 *
 * For what sits on top of a clump (the cluster label), which has to clear
 * the body as drawn, not as the layout measured it: zoomed out past
 * OUTLINE_ZOOM, bodies are drawn bigger than their extents.
 */
export function bodyTopAt(body: PlacedBody, zoom: number): number {
  return (bodyExtent(body.r, body.outline, DRAWN_SCRATCH).top / OUTLINE_BODY_FACTOR) * bodyZoomFactor(zoom)
}

/** The empty room the layout keeps between two boxes: NEIGHBOUR_AIR_PX at OUTLINE_ZOOM, plus CROSS_TAG_EXTRA across tags. */
const SAME_GAP = NEIGHBOUR_AIR_PX * OUTLINE_PER_PX
const CROSS_GAP = SAME_GAP + CROSS_TAG_EXTRA

/**
 * Gives every body its slot (`slotX`/`slotY`), an offset from its clump's home.
 *
 * A body keeps the slot it has. Packing every clump from nothing on each
 * change, as this used to, sent planets across the clump and back whenever
 * one of them asked something: the packing picks the best of many spots, and
 * a pill a few px wider tips the choice for everyone after it (ADR
 * `a-planet-keeps-its-place`). So only these move:
 *
 * - bodies that now overlap, of one tag or two, by as little as parts them
 *   (`makeRoom`);
 * - a body new to the clump, into a free place (`findSlots`);
 * - when one leaves, a body left standing far out on its own (`closeIn`).
 *
 * Getting smaller moves nothing, so a session going back and forth between
 * two states makes room once and then the map holds still.
 *
 * Runs on reconcile, never in the frame loop. Deterministic: the same
 * changes in the same order always end in the same slots.
 */
function placeSlots(
  sim: PlacedState,
  grown: ReadonlySet<PlacedBody>,
  left: ReadonlySet<number>,
  put: ReadonlySet<number>
): void {
  makeRoom(sim, grown, new Set([...sim.bodies.values()].filter((b) => b.slotted && put.has(b.tagId))))
  const unplaced = new Set<number>()
  const byTag = new Map<number, PlacedBody[]>()
  for (const body of sim.bodies.values()) {
    let members = byTag.get(body.tagId)
    if (!members) {
      members = []
      byTag.set(body.tagId, members)
    }
    members.push(body)
  }
  for (const [tagId, members] of byTag) {
    const anchor = sim.anchors.get(tagId) ?? { x: members[0].seedX, y: members[0].seedY }
    const kept = members.filter((b) => b.slotted)
    const fresh = members.filter((b) => !b.slotted)
    const others = kept.length > 0 ? neighbourBoxes(sim, tagId) : []
    if (kept.length === 0) unplaced.add(tagId)
    else if (left.has(tagId)) closeIn(kept, others)
    findSlots(kept, fresh, anchor, others)
    for (const body of fresh) body.slotted = true
    centreSlots(members, sim.homes.get(tagId))
  }
  placeHomes(sim, unplaced)
}

/**
 * Measures the slots from the clump's own middle again and moves its home
 * there, so no planet moves. Comings and goings leave the middle off the
 * home, and a home stored on a drop (`rehomeTarget`) has to be the middle:
 * that is where the next launch centres the clump.
 */
function centreSlots(members: PlacedBody[], home: { x: number; y: number } | undefined): void {
  let x = 0
  let y = 0
  let weight = 0
  for (const body of core(members)) {
    x += body.slotX * body.r
    y += body.slotY * body.r
    weight += body.r
  }
  for (const body of members) {
    body.slotX -= x / weight
    body.slotY -= y / weight
  }
  if (!home) return
  home.x += x / weight
  home.y += y / weight
}

/** The boxes of the other clumps, as seen from `tagId`'s home: a newcomer looks for a place outside them. */
function neighbourBoxes(sim: PlacedState, tagId: number): Extent[] {
  const home = sim.homes.get(tagId)
  if (!home) return []
  const boxes: Extent[] = []
  for (const body of sim.bodies.values()) {
    const at = sim.homes.get(body.tagId)
    if (body.tagId === tagId || !body.slotted || !at) continue
    boxes.push(...partsAt(body, at.x - home.x + body.slotX, at.y - home.y + body.slotY))
  }
  return boxes
}

/** Whether two boxes come closer than `gap`; touching at exactly `gap` is clear. */
function overlaps(a: Extent, b: Extent, gap: number): boolean {
  const g = gap - 1e-9
  return a.left - b.right < g && b.left - a.right < g && a.bottom - b.top < g && b.bottom - a.top < g
}

/** The bodies that make up the clump's middle: one put far off by hand does not pull it along, unless all were. */
function core(bodies: PlacedBody[]): PlacedBody[] {
  const own = bodies.filter((b) => !b.placed)
  return own.length > 0 ? own : bodies
}

/** The middle of the bodies' slots. */
function middle(bodies: PlacedBody[]): { x: number; y: number } {
  let x = 0
  let y = 0
  for (const body of bodies) {
    x += body.slotX / bodies.length
    y += body.slotY / bodies.length
  }
  return { x, y }
}

/** The spot nearest to (`ox`, `oy`), of SLOT_DIRECTIONS directions, where a body is clear of all `walls`; `t` is how far off it is. */
function nearestClear(
  parts: Extent[],
  walls: Array<{ box: Extent; gap: number }>,
  ox: number,
  oy: number
): { x: number; y: number; t: number } {
  let best = { x: ox, y: oy, t: Infinity }
  for (let k = 0; k < SLOT_DIRECTIONS && best.t > 0; k++) {
    const angle = (k * 2 * Math.PI) / SLOT_DIRECTIONS
    const ux = Math.cos(angle)
    const uy = Math.sin(angle)
    const t = clearAlong(parts, walls, ox, oy, ux, uy)
    if (t < best.t - 1e-9) best = { x: ox + t * ux, y: oy + t * uy, t }
  }
  return best
}

/**
 * Parts the bodies whose boxes have come to overlap, of whatever tags, each by
 * the shortest way out from where it stands. Bodies are settled one after
 * another, and the later one gives way, so the order decides who moves.
 *
 * `put` are the ones somebody has just put down: they stay, and the rest
 * gives way outwards from them. With none, it is a body that grew: the ones
 * that changed may step aside, or the rest make room for them, or the clumps
 * open middle out — whichever moves the map least in all. Ones put in their
 * place earlier are settled before the rest in each.
 */
function makeRoom(sim: PlacedState, grown: ReadonlySet<PlacedBody>, put: ReadonlySet<PlacedBody>): void {
  const bodies: PlacedBody[] = []
  const at = new Map<PlacedBody, { x: number; y: number }>()
  for (const body of sim.bodies.values()) {
    const home = sim.homes.get(body.tagId)
    // A clump in hand is over the others, not among them.
    if (!body.slotted || !home || body.tagId === sim.heldTag) continue
    bodies.push(body)
    at.set(body, { x: home.x + body.slotX, y: home.y + body.slotY })
  }
  const by = (key: (b: PlacedBody) => number) => (a: PlacedBody, b: PlacedBody) =>
    Number(put.has(b)) - Number(put.has(a)) || Number(b.placed) - Number(a.placed) || key(a) - key(b) || (a.id < b.id ? -1 : 1)
  const orders: PlacedBody[][] = []
  if (put.size > 0) {
    const held = [...put].map((b) => at.get(b)).filter((spot) => spot !== undefined)
    const away = (b: PlacedBody) => Math.min(...held.map((h) => Math.hypot(at.get(b)!.x - h.x, at.get(b)!.y - h.y)))
    orders.push([...bodies].sort(by(away)))
  } else {
    const inClump = (b: PlacedBody) => Math.hypot(b.slotX, b.slotY)
    const changed = (b: PlacedBody) => Number(grown.has(b))
    orders.push(
      [...bodies].sort(by((b) => changed(b) * 1e6 + inClump(b))),
      [...bodies].sort(by((b) => -changed(b) * 1e6 + inClump(b))),
      [...bodies].sort(by(inClump))
    )
  }
  let least = Infinity
  let best: Array<{ body: PlacedBody; x: number; y: number }> = []
  for (const order of orders) {
    const spots: typeof best = []
    const settled: Array<{ box: Extent; gap: number }> = []
    let moved = 0
    for (const body of order) {
      const from = at.get(body)!
      const spot = put.has(body) ? { ...from, t: 0 } : nearestClear(body.parts, settled, from.x, from.y)
      moved += spot.t
      spots.push({ body, x: spot.x, y: spot.y })
      for (const box of partsAt(body, spot.x, spot.y)) settled.push({ box, gap: SAME_GAP })
    }
    if (moved < least - 1e-9) {
      least = moved
      best = spots
    }
    if (least === 0) break
  }
  for (const { body, x, y } of best) {
    const from = at.get(body)!
    body.slotX += x - from.x
    body.slotY += y - from.y
  }
}

/**
 * Brings in the bodies that somebody's leaving left far out on their own:
 * straight towards the middle, as far as the way is free, so nothing passes
 * through anything. Only a slide longer than a whole box is worth the motion;
 * a smaller gap is left for the next newcomer.
 */
function closeIn(bodies: PlacedBody[], others: Extent[]): void {
  const mid = middle(core(bodies))
  const fromMiddle = (b: PlacedBody) => Math.hypot(b.slotX - mid.x, b.slotY - mid.y)
  for (const body of [...bodies].sort((a, b) => fromMiddle(a) - fromMiddle(b) || (a.id < b.id ? -1 : 1))) {
    const distance = fromMiddle(body)
    if (distance === 0 || body.placed) continue
    const ux = (mid.x - body.slotX) / distance
    const uy = (mid.y - body.slotY) / distance
    const e = body.extent
    let free = distance
    for (const wall of [...others, ...bodies.filter((b) => b !== body).flatMap((b) => partsAt(b, b.slotX, b.slotY))]) {
      for (const part of body.parts) {
        const [enter, leave] = throughBox(part, wall, SAME_GAP, body.slotX, body.slotY, ux, uy)
        if (enter < leave && leave > 1e-9) free = Math.min(free, Math.max(0, enter))
      }
    }
    // The box's own length along the way.
    const length = Math.min((e.right - e.left) / Math.abs(ux || 1e-9), (e.top - e.bottom) / Math.abs(uy || 1e-9))
    if (free <= length) continue
    body.slotX += free * ux
    body.slotY += free * uy
  }
}

/**
 * Finds a slot for each of `fresh`, round the bodies already `kept`; a clump
 * with none is packed whole, and then centred on its home.
 *
 * Each body starts from its place on the layout's golden-angle spiral
 * (`seedX`/`seedY`, `layoutClusters`), which is spaced for bare planets
 * and far too tight for boxes a label wide. Bodies are taken in the scene
 * spiral's order, middle out. Each looks from its spiral place in
 * SLOT_DIRECTIONS directions, goes along each only as far as it takes for
 * its box to clear every box already placed by SAME_GAP, and of those
 * spots keeps the one closest to the barycentre of the bodies placed so
 * far — measured in box widths and box heights, so a place beside the
 * clump counts the same as one above it. So each box fills in round the
 * middle, against its neighbours: the clump is as tight as its labels
 * allow, and it does not stack up into a column.
 *
 * Packed only that tightly, the boxes met face to face and the clump read as
 * a grid — rows and columns of planets, too orderly for a sky. Two things
 * loosen it: each pair keeps a little more air than SAME_GAP, by an amount
 * fixed by the two ids (`organicAir`), and a spot in line with a neighbour,
 * over it or level with it, costs more
 * (`alignmentCost`), so neighbours settle offset like bricks rather than
 * square on.
 *
 * `others` are the neighbouring clumps' boxes, kept CROSS_GAP away from, so
 * a clump grows into open map before it pushes a neighbour off.
 */
function findSlots(
  kept: PlacedBody[],
  fresh: PlacedBody[],
  anchor: { x: number; y: number },
  others: Extent[]
): void {
  if (fresh.length === 0) return
  // Middle out, as the spiral numbers them: the spiral's centre is the
  // tag's anchor (`layoutClusters`), and a body's distance from it is
  // its place in the spiral. Ties (never in practice) by id.
  const fromAnchor = (b: PlacedBody) => Math.hypot(b.seedX - anchor.x, b.seedY - anchor.y)
  fresh.sort((a, b) => fromAnchor(a) - fromAnchor(b) || (a.id < b.id ? -1 : 1))

  // The clump's typical box, to measure a move in box units: a box is
  // much wider than tall, and measured in world units the shortest way
  // out of an overlap is nearly always straight up or down.
  let boxW = 0
  let boxH = 0
  for (const body of [...kept, ...fresh]) {
    boxW += body.extent.right - body.extent.left + SAME_GAP
    boxH += body.extent.top - body.extent.bottom + SAME_GAP
  }
  boxW /= kept.length + fresh.length
  boxH /= kept.length + fresh.length

  const placed = [...kept]
  let sumX = 0
  let sumY = 0
  let weight = 0
  for (const body of core(kept)) {
    sumX += body.slotX * body.r
    sumY += body.slotY * body.r
    weight += body.r
  }
  for (const body of fresh) {
    const ox = body.seedX - anchor.x
    const oy = body.seedY - anchor.y
    body.slotX = ox
    body.slotY = oy
    if (placed.length > 0) {
      const cx = sumX / weight
      const cy = sumY / weight
      const air = organicAir(body.id)
      const walls = [
        ...placed.flatMap((o) =>
          partsAt(o, o.slotX, o.slotY).map((box) => ({ box, gap: SAME_GAP + (air + organicAir(o.id)) / 2 }))
        ),
        ...others.map((box) => ({ box, gap: CROSS_GAP })),
      ]
      // Out from the middle first: a tie keeps the outward direction.
      const out = Math.atan2(oy, ox)
      let best = Infinity
      for (let k = 0; k < SLOT_DIRECTIONS; k++) {
        const angle = out + (k * 2 * Math.PI) / SLOT_DIRECTIONS
        const ux = Math.cos(angle)
        const uy = Math.sin(angle)
        const t = clearAlong(body.parts, walls, ox, oy, ux, uy)
        const x = ox + t * ux
        const y = oy + t * uy
        const spread = ((x - cx) / boxW) ** 2 + ((y - cy) / boxH) ** 2 + alignmentCost(placed, x, y, boxW, boxH)
        if (spread < best - 1e-12) {
          best = spread
          body.slotX = x
          body.slotY = y
        }
      }
    }
    sumX += body.slotX * body.r
    sumY += body.slotY * body.r
    weight += body.r
    placed.push(body)
  }
  if (kept.length > 0) return
  for (const body of fresh) {
    body.slotX -= sumX / weight
    body.slotY -= sumY / weight
  }
}

/** How many directions `findSlots` and `makeRoom` try for each body: enough that one of them lands close to any gap. */
const SLOT_DIRECTIONS = 24

/**
 * Extra air a body keeps from its tag-mates in `findSlots`, on top of
 * SAME_GAP: up to ORGANIC_AIR_PX at OUTLINE_ZOOM, fixed by its id (FNV-1a),
 * so a clump's spacing varies from pair to pair yet never between two
 * packings of it. A pair keeps the mean of its two.
 */
function organicAir(id: string): number {
  return (fnv1a(id) / 0x100000000) * ORGANIC_AIR_PX * OUTLINE_PER_PX
}

/** The most extra air `organicAir` gives a body, CSS px at OUTLINE_ZOOM. */
const ORGANIC_AIR_PX = 10

/** How near to one line two neighbours' centres may come before `alignmentCost` charges for it, as a share of a box. */
const ALIGNED_WITHIN = 0.25

/** What a neighbour exactly in line costs `findSlots`, against a spot one box further out. */
const ALIGNMENT_WEIGHT = 2

/**
 * What `findSlots` charges for placing `body` at (`x`, `y`) in line with a
 * neighbour already placed — straight over it, or level with it. Measured
 * between the centres, which is what the eye lines up. Zero for a staggered
 * spot, so those are the cheapest.
 */
function alignmentCost(placed: PlacedBody[], x: number, y: number, boxW: number, boxH: number): number {
  let cost = 0
  for (const o of placed) {
    const dx = Math.abs(x - o.slotX) / boxW
    const dy = Math.abs(y - o.slotY) / boxH
    if (dx > 1.5 || dy > 1.5) continue
    const inLine = Math.max(0, 1 - Math.min(dx, dy) / ALIGNED_WITHIN)
    cost += ALIGNMENT_WEIGHT * inLine ** 2
  }
  return cost
}

/**
 * How far from (`ox`, `oy`) along (`ux`, `uy`) a body first clears all of
 * `walls`, each by its own gap. Each wall rules out one stretch of the ray
 * (`throughBox`); the answer is the nearest point outside all of them.
 */
function clearAlong(
  parts: Extent[],
  walls: Array<{ box: Extent; gap: number }>,
  ox: number,
  oy: number,
  ux: number,
  uy: number
): number {
  const blocked: Array<[number, number]> = []
  for (const { box, gap } of walls) {
    for (const part of parts) {
      const [enter, leave] = throughBox(part, box, gap, ox, oy, ux, uy)
      // Resting against the wall, to within rounding, is clear of it.
      if (enter < leave && leave > 1e-9) blocked.push([enter, leave])
    }
  }
  blocked.sort((a, b) => a[0] - b[0])
  let t = 0
  for (const [enter, leave] of blocked) if (enter <= t && t < leave - 1e-9) t = leave
  return t
}

/** The stretch of the ray from (`ox`, `oy`) where a body's box `e` comes within `gap` of `wall`; empty when it ends before it starts. */
function throughBox(
  e: Extent,
  wall: Extent,
  gap: number,
  ox: number,
  oy: number,
  ux: number,
  uy: number
): [number, number] {
  const [inX, outX] = slab(wall.left - e.right - gap - ox, wall.right - e.left + gap - ox, ux)
  const [inY, outY] = slab(wall.bottom - e.top - gap - oy, wall.top - e.bottom + gap - oy, uy)
  return [Math.max(inX, inY), Math.min(outX, outY)]
}

/** The stretch of the ray `t · u` (one axis of it) that lies between `lo` and `hi`. */
function slab(lo: number, hi: number, u: number): [number, number] {
  if (u === 0) return lo < 0 && 0 < hi ? [-Infinity, Infinity] : [Infinity, -Infinity]
  const a = lo / u
  const b = hi / u
  return a < b ? [a, b] : [b, a]
}

/**
 * The box the hole's label column covers at OUTLINE_ZOOM, in world
 * coordinates (not offsets: `left` is the box's left edge on the map),
 * written into `out` and returned. Null when the hole has no label.
 *
 * `Hole` draws the column right-aligned HOLE_RADIUS + HOLE_LABEL_GAP left
 * of its centre, scaled by the counter-zoom like the rest of the hole, and
 * centred on it vertically; the text is fixed CSS px, measured at
 * OUTLINE_ZOOM like a planet's label.
 *
 * A box, not a wider round halo: the column is a long flat strip reaching
 * well to the left of the disc. A circle round the hole big enough to cover
 * it would claim a wide ring of empty map above and below the hole as well.
 *
 * Pure and exported for unit tests.
 */
export function holeLabelBox(hole: SimHole, out: Extent): Extent | null {
  if (hole.labelWidthPx <= 0 || hole.labelHeightPx <= 0) return null
  out.right = hole.x - (HOLE_RADIUS + HOLE_LABEL_GAP) * OUTLINE_BODY_FACTOR
  out.left = out.right - hole.labelWidthPx * OUTLINE_PER_PX
  out.top = hole.y + (hole.labelHeightPx / 2) * OUTLINE_PER_PX
  out.bottom = hole.y - (hole.labelHeightPx / 2) * OUTLINE_PER_PX
  return out
}

/** The hole label's box for the tick in progress, reused so the tick never allocates. */
const HOLE_LABEL_SCRATCH: Extent = { left: 0, right: 0, bottom: 0, top: 0 }

// --- The tick ----------------------------------------------------------------

/**
 * One 60Hz step: every body to its place, and nothing into the trash.
 *
 * Bodies do not push each other. The layout already gives every one a place
 * clear of the rest, so they only meet on the way there or under a clump in
 * hand, and pushing there is what made planets scatter and jostle (ADR
 * `a-planet-keeps-its-place`). They pass over one another instead.
 */
function tick(sim: PlacedState): void {
  const hole = sim.hole
  const holeLabel = hole && holeLabelBox(hole, HOLE_LABEL_SCRATCH)

  // Drags first: they are placed, not pushed.
  for (const body of sim.bodies.values()) {
    if (body.drag) {
      body.x = body.drag.x
      body.y = body.drag.y
      body.vx = 0
      body.vy = 0
      body.asleep = false
    }
  }

  for (const body of sim.bodies.values()) {
    body.ax = 0
    body.ay = 0
    if (body.drag) continue
    const home = sim.homes.get(body.tagId)
    let ax = 0
    let ay = 0
    if (home) {
      ax += (home.x + body.slotX - body.x) * SLOT_K
      ay += (home.y + body.slotY - body.y) * SLOT_K
    }

    // Nothing ends up in the trash by drifting: resting bodies inside the
    // halo are pushed back out, whatever their status — only a drop ends one.
    if (hole) {
      const hdx = body.x - hole.x
      const hdy = body.y - hole.y
      const hd = Math.hypot(hdx, hdy) || 1
      if (hd < HOLE_REPEL_RADIUS) {
        const f = ((HOLE_REPEL_RADIUS - hd) / HOLE_REPEL_RADIUS) * HOLE_REPEL_STRENGTH
        ax += (hdx / hd) * f
        ay += (hdy / hd) * f
      }
    }
    if (holeLabel) {
      const f = holeLabelPush(body, holeLabel, SAME_GAP)
      ax += HOLE_LABEL_PUSH.x * f
      ay += HOLE_LABEL_PUSH.y * f
    }
    body.ax = ax
    body.ay = ay
  }

  // Integrate only once every force is in, all read from the same positions.
  for (const body of sim.bodies.values()) {
    if (body.drag) continue
    const accel = Math.hypot(body.ax, body.ay)
    if (body.asleep) {
      if (accel < WAKE_ACCEL) continue
      body.asleep = false
    }
    body.vx = (body.vx + body.ax) * DAMPING
    body.vy = (body.vy + body.ay) * DAMPING
    body.x += body.vx
    body.y += body.vy
    if (Math.hypot(body.vx, body.vy) < SLEEP_SPEED && accel < SLEEP_ACCEL) {
      body.vx = 0
      body.vy = 0
      body.asleep = true
    }
  }
}


/** `holeLabelPush`'s direction, written in place so the tick never allocates. */
const HOLE_LABEL_PUSH = { x: 0, y: 0 }

/**
 * How hard the hole's label column pushes `body` out, with the direction
 * written into HOLE_LABEL_PUSH; 0 while the body's box, grown by `air`,
 * stays clear of it.
 *
 * The column does not move, so it pushes square off whichever of its sides
 * the body is least far past — the shortest way out. The push is stiff: full HOLE_REPEL_STRENGTH LABEL_RAMP of the way into
 * the overlap the two boxes can have along that axis, with the
 * LABEL_DAMPING dashpot on the body's speed along it.
 */
function holeLabelPush(body: PlacedBody, label: Extent, air: number): number {
  const e = body.extent
  const pastLeft = body.x + e.right + air - label.left
  const pastRight = label.right - (body.x + e.left - air)
  const pastBottom = body.y + e.top + air - label.bottom
  const pastTop = label.top - (body.y + e.bottom - air)
  if (pastLeft <= 0 || pastRight <= 0 || pastBottom <= 0 || pastTop <= 0) return 0
  let depth = pastLeft
  let span = label.right - label.left + e.right - e.left + 2 * air
  HOLE_LABEL_PUSH.x = -1
  HOLE_LABEL_PUSH.y = 0
  if (pastRight < depth) {
    depth = pastRight
    HOLE_LABEL_PUSH.x = 1
  }
  if (pastBottom < depth || pastTop < depth) {
    span = label.top - label.bottom + e.top - e.bottom + 2 * air
    HOLE_LABEL_PUSH.x = 0
    HOLE_LABEL_PUSH.y = pastBottom < pastTop ? -1 : 1
    depth = Math.min(pastBottom, pastTop)
  }
  const vn = body.vx * HOLE_LABEL_PUSH.x + body.vy * HOLE_LABEL_PUSH.y
  return Math.min(1, depth / (LABEL_RAMP * span)) * HOLE_REPEL_STRENGTH - vn * LABEL_DAMPING
}

