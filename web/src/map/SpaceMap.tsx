import { Fragment, useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import type { RefObject } from 'react'
import type { PointerEvent as ReactPointerEvent, WheelEvent as ReactWheelEvent } from 'react'
import { Canvas, useThree, type ThreeEvent } from '@react-three/fiber'
import { MapHtml } from './MapHtml'
import type { Group, OrthographicCamera } from 'three'
import {
  useOrbital,
  parsePlanetScale,
  mapStatePills,
  parseDetailPanelWidth,
  parseSidebarWidth,
  parseContextThresholds,
  resolvePanelPairWidths,
  showCompactBadge,
  showContext,
  showTrash,
  trashDropFor,
  PANEL_GUTTER_PX,
} from '../store/store'
import { closeAgent, usePanelOpen } from '../store/standing'
import { isReadOnly } from '../lib/types'
import { readoutPlanets, readoutSegments } from './readout'
import { stateColor, stateDot } from '../lib/stateStyle'
import { StateDot } from '../ui/StateDot'
import { reportError } from '../lib/errors'
import { isMemberOffline } from '../lib/devices'
import { useViewportWidth } from '../lib/useViewportWidth'
import { EndDialog, type EndOptions } from '../panels/EndDialog'
import { useSessionMenu, useSessionMenuSubject } from '../panels/SessionContextMenu'
import { useSessionActions } from '../store/sessionActions'
import { mapTopInset, useWindowChromeEnv } from '../lib/windowChrome'
import type { Subagent } from '../lib/types'
import { BODY_RADIUS, GROUP_HALF_WIDTH, GROUP_RING_RADIUS, holeLabelSizePx, labelFontPx } from './visuals'
import { Button } from '../ui/Button'
import { shortcutLabel } from '../lib/keymap'
import { useCommand } from '../lib/commands'
import { COMPACT_COMMAND, Planet } from './Planet'
import { sendCompactAware, useCompactionUi } from '../store/compaction'
import { Moon } from './Moon'
import { Sloth } from './Sloth'
import { Hole } from './Hole'
import { LimitSunCard, LimitSuns, SUN_REACH, endSunDrag, startSunDrag, useSunState, type SunPress } from './LimitSun'
import { DRAG_THRESHOLD_PX, sunPressMoved, type MapSun } from './sunModel'
import { limitSunsEnabled, ownPlacesEnabled, LIMIT_SUN_POSITIONS_KEY } from '../lib/experimental'
import { sunPositions, withSunMoveUndone, withSunPosition } from '../lib/limitSuns'
import { limitsPathFor } from '../limits/route'
import { api } from '../lib/api'
import { useSceneModel } from './useSceneModel'
import { FrameBudget, useMapFrame } from './FrameBudget'
import { FrameScheduler, frameCap, parseMapFps } from './frameSchedule'
import { useDocumentHidden, useWindowFocused } from '../lib/useWindowFocused'
import { agentRoom, groupBodyId, type SceneLabel, type SceneModel } from './sceneModel'
import { CrewLines } from './CrewLines'
import { CREW_LINE, GalaxyBody, GalaxyHaze, GatherMarks, JoinEdge, groupPill } from './GalaxyBody'
import { JumpLight, crewOfPlace, crewPlace, useGroupJump } from './useGroupJump'
import { leadOfMember } from '../lib/crew'
import { useCrewScene } from './useCrewScene'
import { canGroup, galaxiesEnabled } from '../lib/galaxies'
import { ReleaseChip } from '../panels/GroupLayer'
import { atMapEdge } from './takeOut'
import { addToGroup, clickPicks, clicksPick, makeGroup, openCrewInside, openGroup, takeOutOfGroup, useGalaxyUi } from '../store/galaxies'
import {
  HOLE_DROP_RADIUS,
  bodyUnderDrag,
  holeDropState,
  planetOutline,
  rehomeTarget,
  startFrom,
  type SimState,
} from './simulation'
import * as simulation from './simulation'
import * as ownPlaces from './ownPlaces'
import type { PlacedInput, PlacedState } from './ownPlaces'
import { loadPlaces, savePlaces } from './placesStore'
import {
  BODY_MOVE_MS,
  DEVICE_FADE_MS,
  advancePointTween,
  advanceTween,
  createPointTween,
  createTween,
  easeMotion,
  prefersReducedMotion,
  retargetPointTween,
  retargetTween,
} from './transition'
import {
  FOLLOW_MIN_DISTANCE,
  applyPan,
  bodyZoomFactor,
  centerOn,
  clampZoom,
  fitViewTo,
  screenToWorld,
  zoomAt,
  zoomFromWheel,
  type CameraState,
  type FitBody,
  type Position,
} from './camera'
import { useDockClearancePx, useSideSlotWidth } from '../terminal/useTerminalHost'
import { MAP_OVERLAY_BOTTOM_PX } from './shell/MapShell'
import { useReturning } from './shell/useReturning'
import { TipsButton, columnButtonClass, columnDimClass, useColumnDim } from '../tips/TipsButton'

/**
 * Top-down space map scene: a `Canvas` (WebGL, untestable in jsdom) driven
 * entirely by `useSceneModel`/`buildSceneModel` (pure, unit-tested in
 * `test/spacemap.test.tsx`) plus custom pan/zoom camera math (`camera.ts`,
 * also unit-tested there). This file just wires those two testable pieces
 * to React Three Fiber components and a plain-DOM HUD overlay.
 */

const INITIAL_CAMERA: CameraState = { x: 0, y: 0, zoom: 60 }
const ZOOM_STEP = 20
/**
 * How long one press of the +/- buttons takes to arrive. Not a canvas value
 * (the export draws no zoom animation): it is the duration the map's own
 * chrome already moves on — the overlay transition beside the zoom stack —
 * whose curve is `easeMotion`. Deliberately shorter than `BODY_MOVE_MS`:
 * this is a button pressed four times in a row, not a body walking to a new
 * home.
 */
const ZOOM_STEP_MS = 420
/**
 * How long the fit flight takes. Longer than one zoom step and matched to
 * `BODY_MOVE_MS` instead, for the same reason that constant is what it is:
 * this move crosses the whole map, and the eye has to be able to follow
 * where the view went. Unlike a zoom step it is not a button anyone presses
 * four times in a row — pressing fit again lands on the same frame.
 */
const FIT_FLIGHT_MS = BODY_MOVE_MS

/**
 * Map width the panels sit on, in CSS pixels — what `centerOn` and `fitView`
 * keep the sessions clear of. Both panels are live now (drag handles,
 * `detail_panel_width` / `sidebar_width`): the detail panel adds its
 * `PANEL_GUTTER_PX` edge inset (1b), and the sidebar its own 16px inset plus
 * a 24px gutter, which is where the collapsed rail's 96px (16 + 56 + 24)
 * comes from too (1a).
 *
 * With the subagent panel open too, `PANEL_GUTTER_PX` does double duty as
 * the gutter BETWEEN the two right-hand panels — "the 16px gutter is the
 * same as every other gutter" (Feature - Subagent panel 11b/11d) — so the
 * right inset below adds it a second time. Imported from `store.ts` (fix
 * round 1) rather than re-declared locally: `resolvePanelPairWidths` now
 * folds this same 16px into its own 75% ceiling check, and a private copy
 * here that ever drifted from that one would make the ceiling a statement
 * about a number the screen does not actually draw.
 */
const SIDEBAR_GUTTER_PX = 40
const SIDEBAR_COLLAPSED_PX = 96

/** Imperatively syncs a plain `CameraState` onto the live three.js orthographic camera every frame. */
function CameraRig({ camera: camState }: { camera: CameraState }) {
  const { camera } = useThree()

  // Never moving by itself: every camera change is a `setCamera`, and the
  // render that brings it here asks for a frame (`FrameBudget`).
  useMapFrame(() => {
    camera.position.x = camState.x
    camera.position.y = camState.y
    const ortho = camera as unknown as OrthographicCamera
    if (ortho.zoom !== camState.zoom) {
      ortho.zoom = camState.zoom
      ortho.updateProjectionMatrix()
    }
    return false
  })

  return null
}

/** Air between a cluster label's bottom edge and the top of its clump, CSS px. */
const CLUSTER_LABEL_GAP_PX = 14

/** The middle of a tag's outlines, and the top of its highest, where they are now; null without a body of it. */
function overBodies(sim: SimState, tagId: number, leaving: ReadonlySet<string>, zoom: number): Position | null {
  let top = -Infinity
  let left = Infinity
  let right = -Infinity
  for (const body of sim.bodies.values()) {
    if (body.tagId !== tagId || leaving.has(body.id)) continue
    top = Math.max(top, body.y + simulation.bodyTopAt(body, zoom))
    left = Math.min(left, body.x + body.extent.left)
    right = Math.max(right, body.x + body.extent.right)
  }
  return top > -Infinity ? { x: (left + right) / 2, y: top } : null
}

/**
 * A cluster's label, tracking the clump per frame: centred over the span of
 * the bodies of its tag that stay (not ones fading off the map, `leaving`)
 * and anchored above the topmost of them,
 * read straight off the simulation the same way the planets read their own
 * positions. Measured from the edges of each body's drawn box (`extent`), so
 * the label clears a reticle, a pill or a moon system rather than the bare
 * planet. The top is taken at the live zoom (`bodyTopAt`): zoomed out past
 * the zoom the extents are measured at, bodies are drawn bigger than them,
 * and a label placed off the extent alone sat on the topmost planet. The
 * label's bottom edge then rests CLUSTER_LABEL_GAP_PX above it. Falls
 * back to the scene model's anchor when the sim has no bodies for the tag
 * yet (first frame).
 *
 * `Html` reprojects from its parent's world matrix every frame, so writing
 * the wrapping group's position is all it takes.
 *
 * A click on the name frames the tag's planets the way fit frames the
 * whole map, and dragging it takes the tag along where planets have places of
 * their own; hovered, the name brightens to say it can be clicked. A map pan
 * cannot start on the name, which costs nothing at its size.
 */
function ClusterLabel({
  label,
  simRef,
  leaving,
  onFit,
  onMove,
}: {
  label: SceneLabel
  simRef: RefObject<SimState>
  leaving: ReadonlySet<string>
  /** Frames this tag's planets — what a click on the name does. */
  onFit: (tagId: number) => void
  /**
   * Takes the tag along by this much, in screen px since the press; `done` lets
   * go of it, or puts it back. Null unless planets have places of their own.
   */
  onMove: ((tagId: number, by: { x: number; y: number }, done: 'drop' | 'cancel' | null) => void) | null
}) {
  const press = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  /** The click that ends a drag frames nothing. */
  const dragged = useRef(false)
  const [held, setHeld] = useState(false)
  const release = (event: ReactPointerEvent, done: 'drop' | 'cancel') => {
    event.stopPropagation()
    const from = press.current
    press.current = null
    if (!from?.moved) return
    setHeld(false)
    onMove?.(label.tagId, { x: event.clientX - from.x, y: event.clientY - from.y }, done)
  }
  const groupRef = useRef<Group>(null)
  // Presses on the label stay with it: bubbling on, they would reach the
  // canvas's raycaster with offsets measured against the label (`StatePill`).
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation()

  /** Where the name is now; null until the simulation has the tag's bodies. */
  const shown = useRef<Position | null>(null)

  // Centred over all of the tag's planets, where they belong rather than where
  // they are on their way, so a planet in hand does not drag the name about.
  // It slides to a new spot, and keeps up with the tag while that is in hand.
  useMapFrame((state, delta) => {
    if (!groupRef.current) return false
    const zoom = state.camera.zoom
    if (!onMove) {
      // Moves only with the bodies, whose motion `SimStepper` already reports.
      const at = overBodies(simRef.current, label.tagId, leaving, zoom)
      groupRef.current.position.set(at?.x ?? label.x, at ? at.y + CLUSTER_LABEL_GAP_PX / zoom : label.y, 0)
      return false
    }
    const sim = simRef.current as PlacedState
    const home = sim.homes.get(label.tagId)
    let top = -Infinity
    let left = Infinity
    let right = -Infinity
    for (const body of sim.bodies.values()) {
      if (!home || body.tagId !== label.tagId || leaving.has(body.id)) continue
      top = Math.max(top, home.y + body.slotY + ownPlaces.bodyTopAt(body, zoom))
      // Centres, not outlines: a pill coming and going must not shift the name.
      left = Math.min(left, home.x + body.slotX)
      right = Math.max(right, home.x + body.slotX)
    }
    if (top === -Infinity) {
      groupRef.current.position.set(label.x, label.y, 0)
      return false
    }
    const to = { x: (left + right) / 2, y: top }
    const from = shown.current
    const snap = !from || sim.heldTag === label.tagId || prefersReducedMotion()
    const k = snap ? 1 : 1 - Math.exp(-delta / LABEL_SLIDE_SEC)
    const at = snap ? to : { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k }
    const moving = Math.hypot(to.x - at.x, to.y - at.y) * zoom > 0.5
    shown.current = moving ? at : to
    groupRef.current.position.set(shown.current.x, shown.current.y + CLUSTER_LABEL_GAP_PX / zoom, 0)
    return moving
  })

  return (
    <group ref={groupRef} position={[label.x, label.y, 0]}>
      {/* zIndexRange keeps map text under the z-10 side panels and z-50 dialogs (drei's default range is in the millions). */}
      <MapHtml center zIndexRange={[5, 0]} style={{ pointerEvents: 'none' }}>
        <button
          type="button"
          title={`Fit ${label.name}`}
          onClick={(event) => {
            event.stopPropagation()
            if (!dragged.current) onFit(label.tagId)
          }}
          onPointerDown={(event) => {
            stop(event)
            if (event.button !== 0 || !onMove) return
            event.currentTarget.setPointerCapture(event.pointerId)
            press.current = { x: event.clientX, y: event.clientY, moved: false }
            dragged.current = false
          }}
          onPointerMove={(event) => {
            stop(event)
            const from = press.current
            if (!from || !onMove) return
            const by = { x: event.clientX - from.x, y: event.clientY - from.y }
            if (!from.moved && Math.abs(by.x) < DRAG_THRESHOLD_PX && Math.abs(by.y) < DRAG_THRESHOLD_PX) return
            from.moved = true
            dragged.current = true
            setHeld(true)
            onMove(label.tagId, by, null)
          }}
          onPointerUp={(event) => release(event, 'drop')}
          onPointerCancel={(event) => release(event, 'cancel')}
          // Brightens while hovered: the one hint that the name is a control.
          className="[--label-alpha:.8] hover:[--label-alpha:1]"
          style={{
            appearance: 'none',
            margin: 0,
            border: 0,
            padding: 0,
            background: 'none',
            cursor: held ? 'grabbing' : 'pointer',
            // Bottom edge on the anchor rather than centred on it, so the gap
            // is measured from the text, whatever its line height.
            display: 'inline-block',
            transform: 'translateY(-50%)',
            fontFamily: "'JetBrains Mono', ui-monospace, monospace",
            fontSize: 10,
            letterSpacing: '0.2em',
            textTransform: 'uppercase',
            color: `oklch(var(--tt-l) var(--tt-c) ${label.hue} / var(--label-alpha))`,
            whiteSpace: 'nowrap',
            // A cluster left with only bodies whose device chip is off fades
            // with them (canvas 50e `transition:opacity .5s ease`).
            opacity: label.empty ? 0 : 1,
            transition: `opacity ${DEVICE_FADE_MS}ms ease, color .18s ease`,
            pointerEvents: label.empty ? 'none' : 'auto',
          }}
        >
          {label.text}
        </button>
      </MapHtml>
    </group>
  )
}

/** Time constant of a tag's name sliding to a new spot: about the pace its planets walk at. */
const LABEL_SLIDE_SEC = 0.15

/** The trash's ring flash when a drop ends a session (canvas 4a script: `this.flash = 0.45`). */
const TRASH_FLASH_SEC = 0.45

/**
 * The layout and its springs: `simulation.ts`, or `ownPlaces.ts` while that
 * experiment is on. The two have the same functions; the second's take its own
 * state, which is the only one it is ever given (`SpaceMap` starts afresh when
 * the switch changes).
 */
type Physics = Pick<
  typeof simulation,
  | 'bodyTopAt' | 'createSimulation' | 'dragSimBody' | 'groupOutline' | 'placeCorner'
  | 'reconcileSimulation' | 'settledCopy' | 'settleSimulation' | 'stepSimulation'
>
const placedPhysics = ownPlaces as unknown as Physics

/**
 * Steps the spring simulation once per frame, ahead of every planet's own
 * frame callback (negative priority). Under reduced motion the sim was
 * already settled synchronously at reconcile time, so there is nothing to
 * animate here.
 *
 * Steps even when every body sleeps, so a reconcile that changed a home
 * without waking anyone still wakes the bodies it pulls on; reports motion
 * only while something is awake.
 */
function SimStepper({ simRef, reduced, physics }: { simRef: RefObject<SimState>; reduced: boolean; physics: Physics }) {
  useMapFrame((_, delta) => {
    if (reduced) return false
    // No camera zoom: the springs measure every outline at OUTLINE_ZOOM,
    // so zooming never moves anything.
    physics.stepSimulation(simRef.current, delta)
    return simulation.simulationAwake(simRef.current)
  }, -1)
  return null
}

/**
 * Eases the camera to a world position over `BODY_MOVE_MS` — the same
 * duration and curve the planets walk on, so the map and the view arrive
 * together.
 *
 * Driven by `requestAnimationFrame` into `setCamera` rather than by a tween
 * inside `CameraRig`: the camera state is what the HUD readout and every
 * subsequent gesture are computed from, so it has to actually BE at the new
 * place when the pan ends, not merely look like it. A per-frame `setCamera`
 * is exactly what dragging the map already does.
 *
 * `cancel` is the other half of the contract: any pointer or wheel gesture
 * abandons the pan where it stands. A camera that keeps sliding under a hand
 * already on the map is a fight, not a feature.
 */
function usePanTo(setCamera: (next: (cam: CameraState) => CameraState) => void) {
  const tween = useRef(createPointTween(0, 0, BODY_MOVE_MS))
  const frame = useRef(0)
  const lastMs = useRef(0)

  const cancel = useCallback(() => {
    if (frame.current !== 0) cancelAnimationFrame(frame.current)
    frame.current = 0
    tween.current.x.active = false
    tween.current.y.active = false
  }, [])

  useEffect(() => cancel, [cancel])

  const panTo = useCallback(
    (from: Position, to: Position) => {
      cancel()
      const pt = tween.current
      // Seed both ends: `retargetPointTween` interpolates from wherever the
      // tween currently is, which for a fresh pan must be the live camera.
      pt.x.value = from.x
      pt.y.value = from.y
      retargetPointTween(pt, to.x, to.y, prefersReducedMotion())

      const step = (nowMs: number) => {
        const delta = (nowMs - lastMs.current) / 1000
        lastMs.current = nowMs
        advancePointTween(pt, delta)
        // Functional update, so a zoom that lands mid-pan keeps its zoom.
        setCamera((cam) => ({ ...cam, x: pt.x.value, y: pt.y.value }))
        frame.current = pt.x.active || pt.y.active ? requestAnimationFrame(step) : 0
      }

      lastMs.current = performance.now()
      frame.current = requestAnimationFrame(step)
    },
    [cancel, setCamera]
  )

  return { panTo, cancel }
}

/**
 * Eases camera zoom by a step, for the +/- buttons — the same
 * `requestAnimationFrame` into `setCamera` shape as `usePanTo`, and for the
 * same reason: the zoom is what the HUD readout and every following gesture
 * are computed from, so it has to actually BE there when the run ends, not
 * merely look like it.
 *
 * Interpolated in LOG space, because zoom is multiplicative — `zoomFromWheel`
 * already treats it that way. A linear ramp from 20 to 40 doubles the map in
 * the first half of the run and adds a third in the second; a log ramp covers
 * the same proportion of the change in every frame, which is what reads as
 * one smooth move.
 *
 * `cancel` is the same contract as `usePanTo`'s: any pointer or wheel gesture
 * abandons the run where it stands rather than fighting the hand on the map.
 */
function useZoomTo(setCamera: (next: (cam: CameraState) => CameraState) => void) {
  const tween = useRef(createTween(Math.log(INITIAL_CAMERA.zoom), ZOOM_STEP_MS))
  /** Where the run in flight is HEADED — what a second press builds on. */
  const target = useRef(INITIAL_CAMERA.zoom)
  const frame = useRef(0)
  const lastMs = useRef(0)

  const cancel = useCallback(() => {
    if (frame.current !== 0) cancelAnimationFrame(frame.current)
    frame.current = 0
    tween.current.active = false
  }, [])

  useEffect(() => cancel, [cancel])

  const zoomBy = useCallback(
    (delta: number, from: number) => {
      // A second press while the first is still running extends it instead of
      // restarting from where the animation currently stands — otherwise
      // tapping + repeatedly would crawl, each press re-aiming at a target
      // only one step past the middle of the last run.
      const running = frame.current !== 0
      if (!running) {
        tween.current.value = Math.log(from)
        tween.current.to = tween.current.value
        target.current = from
      }
      const to = clampZoom(target.current + delta)
      if (to === target.current) return
      target.current = to
      retargetTween(tween.current, Math.log(to), ZOOM_STEP_MS, prefersReducedMotion())
      if (running) return

      const step = (nowMs: number) => {
        const delta = (nowMs - lastMs.current) / 1000
        lastMs.current = nowMs
        advanceTween(tween.current, delta)
        // Exactly the target once the run is over: exp(log(x)) is only
        // x to within a rounding error, and the HUD reads this number.
        const zoom = tween.current.active ? Math.exp(tween.current.value) : target.current
        // Functional update, so a pan that lands mid-zoom keeps its position.
        setCamera((cam) => ({ ...cam, zoom }))
        frame.current = tween.current.active ? requestAnimationFrame(step) : 0
      }

      lastMs.current = performance.now()
      frame.current = requestAnimationFrame(step)
    },
    [setCamera]
  )

  return { zoomBy, cancel }
}

/**
 * Flies the camera to a complete state — position AND zoom together — for
 * fit, which is the only control that sets all three at once.
 *
 * It used to just `setCamera` the fitted state, and the jump was the problem:
 * fit reframes the whole map, so the cut gives no clue whether the view moved
 * left or zoomed out, and the planets you were looking at have to be found
 * again from scratch. Flown, the same reframe shows its own direction.
 *
 * Same `requestAnimationFrame` into `setCamera` shape as `usePanTo` and
 * `useZoomTo`, for the same reason (the HUD readout and every following
 * gesture read this state, so the camera must actually BE there when the run
 * ends), and zoom is interpolated in LOG space for the same reason too: it is
 * multiplicative, and a linear ramp spends most of the run barely moving.
 * Both axes and the zoom share one duration and curve, so the flight reads as
 * a single move rather than a pan racing a zoom.
 *
 * `cancel` is the same contract as the other two: a hand on the map abandons
 * the flight where it stands.
 */
function useFlyTo(setCamera: (next: CameraState) => void) {
  const pos = useRef(createPointTween(0, 0, FIT_FLIGHT_MS))
  const zoom = useRef(createTween(Math.log(INITIAL_CAMERA.zoom), FIT_FLIGHT_MS))
  /** Where the flight is headed — the exact state it has to land on. */
  const target = useRef<CameraState>(INITIAL_CAMERA)
  const frame = useRef(0)
  const lastMs = useRef(0)

  const cancel = useCallback(() => {
    if (frame.current !== 0) cancelAnimationFrame(frame.current)
    frame.current = 0
    pos.current.x.active = false
    pos.current.y.active = false
    zoom.current.active = false
  }, [])

  useEffect(() => cancel, [cancel])

  const flyTo = useCallback(
    (from: CameraState, to: CameraState) => {
      cancel()
      target.current = to
      const pt = pos.current
      const zt = zoom.current
      // Seed every tween at the live camera, both ends: `retarget*` reads
      // `to` to decide whether there is anything to do, so a flight back to
      // a state this hook flew to before would otherwise be a no-op.
      pt.x.value = from.x
      pt.x.to = from.x
      pt.y.value = from.y
      pt.y.to = from.y
      zt.value = Math.log(from.zoom)
      zt.to = zt.value
      const reduced = prefersReducedMotion()
      retargetPointTween(pt, to.x, to.y, reduced)
      retargetTween(zt, Math.log(to.zoom), FIT_FLIGHT_MS, reduced)
      // Already there on every axis — nothing to animate, but the camera
      // still has to be exactly the fitted state.
      if (!pt.x.active && !pt.y.active && !zt.active) {
        setCamera(to)
        return
      }

      const step = (nowMs: number) => {
        // Seeded from the first FRAME's own timestamp, not from
        // `performance.now()` at launch: the two share an origin in a browser
        // but are not required to, and where they don't (jsdom) a launch-time
        // seed makes the first delta wildly negative and the flight stalls.
        const delta = lastMs.current === 0 ? 0 : (nowMs - lastMs.current) / 1000
        lastMs.current = nowMs
        advancePointTween(pt, delta)
        advanceTween(zt, delta)
        const running = pt.x.active || pt.y.active || zt.active
        // Exactly the target once the run is over: exp(log(x)) is only x to
        // within a rounding error, and the HUD reads this number.
        setCamera(
          running
            ? { x: pt.x.value, y: pt.y.value, zoom: Math.exp(zt.value) }
            : target.current
        )
        frame.current = running ? requestAnimationFrame(step) : 0
      }

      lastMs.current = 0
      frame.current = requestAnimationFrame(step)
    },
    [cancel, setCamera]
  )

  return { flyTo, cancel }
}

/** How long a planet is held over another before letting go would group them (canvas `Feature - Galaxy` 85d). */
const JOIN_HOLD_MS = 500
/** How long picked planets drift to their middle (85d MAKE 2). */
const GATHER_MS = 900

/** The body in hand has been held over this one long enough. */
interface Join {
  draggedId: string
  overId: string
  /** The group under it, or null for a planet. */
  group: { id: string; name: string } | null
}

/**
 * Where bodies that just appeared come from (`startFrom`), read off the
 * simulation before it is told: a group's body from the middle of the planets
 * that made it, a session taken out of a group from the group, and inside a
 * group a session from the one that started it.
 */
function birthplaces(sim: SimState, model: SceneModel, before: SceneModel | null, inside: boolean): Map<string, Position> {
  const starts = new Map<string, Position>()
  if (sim.bodies.size === 0) return starts
  for (const { bodyId, members } of model.groups) {
    if (sim.bodies.has(bodyId)) continue
    const from = members.flatMap(({ session }) => sim.bodies.get(session.id) ?? [])
    if (from.length === 0) continue
    const sum = from.reduce((a, b) => ({ x: a.x + b.x, y: a.y + b.y }), { x: 0, y: 0 })
    starts.set(bodyId, { x: sum.x / from.length, y: sum.y / from.length })
  }
  let nudge = 0
  for (const { session } of model.planets) {
    if (sim.bodies.has(session.id)) continue
    const left = before?.groups.find((g) => g.members.some((m) => m.session.id === session.id))
    const from = sim.bodies.get(left?.bodyId ?? (inside ? session.spawnedBy : null) ?? '')
    if (!from) continue
    // Never on the very spot of another: two bodies there have no way to part.
    nudge += 1
    starts.set(session.id, { x: from.x + 0.1 * Math.cos(nudge * 2.4), y: from.y + 0.1 * Math.sin(nudge * 2.4) })
  }
  return starts
}

/**
 * Space backdrop, verbatim from artboard 1a: nebula wash + two star layers
 * as plain DOM behind the transparent WebGL canvas (the design builds them
 * from CSS gradients, so we reuse those exact declarations in theme.css).
 */
function SpaceBackdrop() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0">
      <div className="orbital-nebula absolute inset-0" />
      <div className="orbital-stars-far absolute inset-0" />
      <div className="orbital-stars-near absolute inset-0" />
    </div>
  )
}

/**
 * `showTips` and `showErrorLog` false leave the tips and error-log buttons out
 * of the zoom column: the website's demo draws this map without the server,
 * All tips or the error log behind it.
 */
export function SpaceMap(props: { showTips?: boolean; showErrorLog?: boolean } = {}) {
  const own = useOrbital((s) => ownPlacesEnabled(s.settings))
  // Keyed: the two layouts keep different states, so a switch starts the map anew.
  return <PhysicsMap key={String(own)} own={own} physics={own ? placedPhysics : simulation} {...props} />
}

function PhysicsMap({
  own,
  physics,
  showTips = true,
  showErrorLog = true,
}: { own: boolean; physics: Physics; showTips?: boolean; showErrorLog?: boolean }) {
  // A crew's inside is one level under the map or under the group it is in.
  const openId = useGalaxyUi((s) => (s.crewId === null ? s.openId : crewPlace(s.crewId)))
  /** What the jump moves: the canvas and the suns under it, never the panels' chrome. */
  const stageRef = useRef<HTMLDivElement>(null)
  const jumpFrom = useRef<(groupId: string) => Position | null>(() => null)
  const onSwap = useRef<(shownId: string | null) => void>(() => {})
  const { shownId, rays } = useGroupJump(
    openId,
    stageRef,
    useCallback((id: string) => jumpFrom.current(id), []),
    useCallback((id: string | null) => onSwap.current(id), []),
  )
  const inside = shownId !== null
  const crewId = crewOfPlace(shownId)
  const crewScene = useCrewScene(shownId)
  const crew = crewScene?.crew
  const model = useSceneModel('map', shownId, crewScene)
  const picked = useGalaxyUi((s) => s.picked)
  const picking = useGalaxyUi((s) => s.picked.length > 0 || clicksPick(s))
  const modelRef = useRef(model)
  modelRef.current = model
  const namingId = useGalaxyUi((s) => s.namingId)
  const gathering = useGalaxyUi((s) => s.gathering)
  const groupMenuId = useGalaxyUi((s) => (s.menu && !(s.menu.at instanceof Element) ? s.menu.id : null))
  const select = useOrbital((s) => s.select)
  const setDialog = useOrbital((s) => s.setDialog)
  const openSubagent = useOrbital((s) => s.openSubagent)
  // A primitive, not the `subagentPanel` object itself: that object grows a
  // new `messages` array on every live WS append, and subscribing to it
  // directly here would re-render the whole map (every planet AND moon) on
  // every subagent transcript line. `activePanelKey` only changes when
  // WHICH agent is open changes, which is the one thing a moon's `active`
  // treatment (canvas 11e) actually needs to know.
  const activePanelKey = useOrbital((s) =>
    s.subagentPanel ? `${s.subagentPanel.sessionId}:${s.subagentPanel.subagent.id}` : null
  )
  // Appearance → default planet size (canvas 5a). Premultiplied into each
  // planet's `scale` prop at the call site below, so `sceneModel`/`layout`
  // never see it — orbit radii and cluster spacing stay put by design.
  const planetScale = useOrbital((s) => parsePlanetScale(s.settings))
  const scaleLabels = useOrbital((s) => s.settings.map_scale_labels === 'true')
  const labelFont = labelFontPx(planetScale, scaleLabels)
  // Appearance → MAP → state on the map (ADR state-labels-are-dots-first-on-the-map).
  // Read by the pills AND by the outlines below, so switching it respaces
  // the map live around the pills it now draws.
  const pillMode = useOrbital((s) => mapStatePills(s.settings))
  // Context arc settings (spec `context-fill-arc`). The fill itself is
  // already settings-gated in the scene model; these two are what only the
  // drawing needs — where the threshold marks sit, and whether the
  // `/compact` pill may show at all.
  //
  // Selected as the whole `settings` object and parsed in a `useMemo`, NOT
  // as `useOrbital((s) => parseContextThresholds(s.settings))`: that
  // selector would allocate a fresh object on every call and never settle —
  // the same trap `useSceneModel` documents at length.
  const settings = useOrbital((s) => s.settings)
  const isReturning = useReturning()
  const contextThresholds = useMemo(() => parseContextThresholds(settings), [settings])
  const compactBadgeAllowed = showContext(settings) && showCompactBadge(settings)

  // Frame budget (spec 2026-09-24-map-frame-budget-design): the canvas draws
  // only while something moves, capped by the focused or background rate,
  // and not at all while the window is hidden. Created once; the settings
  // and the window state only move its cap.
  const [scheduler] = useState(
    () =>
      new FrameScheduler({
        now: () => performance.now(),
        requestFrame: (tick) => requestAnimationFrame(tick),
        cancelFrame: (handle) => cancelAnimationFrame(handle),
      })
  )
  useEffect(() => () => scheduler.dispose(), [scheduler])
  const windowFocused = useWindowFocused(true)
  const documentHidden = useDocumentHidden()
  const mapFps = useMemo(() => parseMapFps(settings), [settings])
  const cap = frameCap(mapFps, { focused: windowFocused, hidden: documentHidden })
  useEffect(() => scheduler.setCap(cap), [scheduler, cap])
  // Coming back to the window gets a frame even when the cap did not change
  // (both rates equal): whatever changed while nobody looked is drawn now.
  useEffect(() => {
    if (windowFocused && !documentHidden) scheduler.request()
  }, [scheduler, windowFocused, documentHidden])
  // Live panel width for the follow inset and the right-anchored overlays —
  // the drag handle moves it, and while it is held (`resizingPanel`) the
  // overlays drop their transition so they track the pointer with the panel.
  //
  // `rawDetailPanelWidth` is the single-panel-clamped nominal width, exactly
  // as it always was. With the subagent panel open, `resolvePanelPairWidths`
  // (task 8: spec § 8 "Layout") resolves what each panel is ACTUALLY drawn
  // at once the 75% pair ceiling has had its say — `detailPanelWidth` below
  // is that resolved value, unchanged from `rawDetailPanelWidth` whenever
  // the subagent panel is closed (requirement 1: the single-panel case does
  // not regress).
  const viewportWidth = useViewportWidth()
  const rawDetailPanelWidth = useOrbital((s) => parseDetailPanelWidth(s.settings, viewportWidth))
  // Whatever holds the side slot — an agent's panel or the terminal's (48b).
  const slotWidthPx = useSideSlotWidth()
  const subagentPanelOpen = slotWidthPx > 0
  const pairWidths = useMemo(
    () =>
      subagentPanelOpen
        ? resolvePanelPairWidths(rawDetailPanelWidth, slotWidthPx, viewportWidth)
        : { detailWidthPx: rawDetailPanelWidth, subagentWidthPx: 0 },
    [subagentPanelOpen, slotWidthPx, rawDetailPanelWidth, viewportWidth]
  )
  const detailPanelWidth = pairWidths.detailWidthPx
  const sidebarWidth = useOrbital((s) => parseSidebarWidth(s.settings, viewportWidth))
  const resizingPanel = useOrbital((s) => s.ui.resizingPanel ?? false)
  const panelOpen = usePanelOpen()
  // Replaced wholesale by every push from main, so the reference is stable
  // between pushes and needs no shallow compare.
  const detachedIds = useOrbital((s) => s.detachedIds)
  const sidebarCollapsed = useOrbital((s) => s.ui.sidebarCollapsed)
  const errorsUnseen = useOrbital((s) => s.errorsUnseen)
  const errorLogOpen = useOrbital((s) => s.ui.dialog === 'errors')
  const columnDim = useColumnDim()
  // How much of the right edge the docked panel(s) occupy, detail panel
  // width plus its 16px gutter — and, with the subagent panel open, ITS
  // width plus a second 16px gutter on top of that (the same constant
  // reused as the inter-panel gutter, per the canvas note above). Zero when
  // the subagent panel is closed, so this is a no-op in the regression
  // case.
  const rightPanelsChromePx =
    detailPanelWidth +
    PANEL_GUTTER_PX +
    (subagentPanelOpen ? pairWidths.subagentWidthPx + PANEL_GUTTER_PX : 0)
  // 24px clear of the open panel(s) and their edge inset; the export's own
  // edge inset (right:24px) when nothing is selected. No transition while
  // the drag handle is held — the overlays track the pointer with the
  // panel.
  const overlayRightPx = panelOpen ? rightPanelsChromePx + 24 : 24
  // The export's bottom inset (`bottom-6`), raised above the terminal's dock
  // while it is shown, so the dock never covers these (48a).
  const overlayBottomPx = MAP_OVERLAY_BOTTOM_PX + useDockClearancePx()
  // Screen-space chrome the camera helpers keep the sessions clear of. Both
  // sides are live, and the right side only counts when a panel is actually
  // open — nothing is selected, nothing is covering that edge. The top is the
  // desktop window's drag band, which takes clicks meant for the map (canvas
  // `Feature - Main window chrome` 24a); gone in full screen and the browser.
  const windowChrome = useWindowChromeEnv()
  const topInset = mapTopInset(windowChrome)
  const mapInsets = useMemo(
    () => ({
      left: sidebarCollapsed ? SIDEBAR_COLLAPSED_PX : sidebarWidth + SIDEBAR_GUTTER_PX,
      right: panelOpen ? rightPanelsChromePx : 0,
      top: topInset,
    }),
    [sidebarCollapsed, sidebarWidth, panelOpen, rightPanelsChromePx, topInset]
  )
  const overlayTransition = resizingPanel
    ? ''
    : 'transition-[right] duration-[420ms] ease-[cubic-bezier(.2,.8,.2,1)]'
  const overlayLeftTransition = resizingPanel
    ? ''
    : 'transition-[left] duration-[420ms] ease-[cubic-bezier(.2,.8,.2,1)]'
  const trashSession = useOrbital((s) => s.trashSession)
  const setTagAnchor = useOrbital((s) => s.setTagAnchor)
  const revealHistory = useOrbital((s) => s.revealHistory)
  // Appearance → Show trash (spec 2026-09-24-sessions-end-only-by-hand-design
  // § 3). Off: no trash drawn, no halo in the physics, no drop-to-end.
  // Nor inside a group: the corner is the map's.
  const trashShown = showTrash(settings) && !inside
  const groupsOn = galaxiesEnabled(settings)
  /** A planet in hand can be held over another only where groups are made. */
  const canJoin = groupsOn && shownId === null
  // Appearance → Limit suns (spec 2026-10-20-limit-suns-design § 4). Off: no sun,
  // no `limits` subscription, nothing else changes.
  const sunsOn = limitSunsEnabled(settings) && !inside
  /** The DOM layer under the canvas the suns are drawn into, so the planets draw over them. */
  const sunLayerRef = useRef<HTMLDivElement>(null)
  /** The session a drop on the trash wants to end mid-turn — its End dialog is open. */
  const [confirmEndId, setConfirmEndId] = useState<string | null>(null)
  const closeConfirmEnd = useCallback(() => setConfirmEndId(null), [])
  const endFromConfirm = useCallback(
    (id: string, opts: EndOptions) => trashSession(id, { undo: false, ...opts }),
    [trashSession]
  )
  // The bodies on their way off the map: leaving it, or faded out with their
  // device chip (which keeps them in the simulation, so nothing reflows).
  // Neither anchors a cluster label nor is framed by a fit.
  const leavingIds = useMemo(
    () =>
      new Set([
        ...model.planets.filter((p) => p.leaving || p.deviceOff).map((p) => p.session.id),
        ...model.groups.filter((g) => g.leaving || g.deviceOff).map((g) => g.bodyId),
      ]),
    [model]
  )

  // --- Spring simulation (spec 2026-09-18-tag-clusters-design § 1-2) --------
  // The sim state lives in a ref and is reconciled against every fresh scene
  // model DURING render (deliberately — bodies must exist before the planets
  // that read them render; the reconcile is idempotent, so StrictMode's
  // double-render is harmless). Motion happens in <SimStepper>'s frame loop;
  // under reduced motion the sim is settled synchronously instead and
  // renders statically.
  const [camera, setCamera] = useState<CameraState>(INITIAL_CAMERA)
  /** Read by the follow effect, which needs where the camera IS without re-running whenever it moves. */
  const cameraRef = useRef(camera)
  cameraRef.current = camera
  const simRef = useRef<SimState>(null as unknown as SimState)
  if (simRef.current === null) simRef.current = own ? ownPlaces.createSimulation(loadPlaces()) : physics.createSimulation()
  /** The map's own simulation, kept while the inside of a group has one of its own. */
  const mapSimRef = useRef(simRef.current)
  const simFor = useRef(shownId)
  const lastModel = useRef<SceneModel | null>(null)
  const holeFlashRef = useRef(0)
  /** Where the trash sits on the map (`placeCorner`); the scene model only says where it would. */
  const cornerRef = useRef<Position | null>(null)
  /** Renders the trash where a drop has just sent it. */
  const [, cornerMoved] = useReducer((n: number) => n + 1, 0)
  const reduced = prefersReducedMotion()
  // The reconciled simulation IS the memo's value — it lives in a ref so the
  // frame loop can mutate it without a render, and returning it here is what
  // keeps this a memo rather than a side effect hiding in one.
  const sim = useMemo(() => {
    const swapped = simFor.current !== shownId
    if (swapped) {
      simRef.current = shownId === null ? mapSimRef.current : physics.createSimulation()
      simFor.current = shownId
    }
    const font = labelFontPx(planetScale, scaleLabels)
    const planets = model.planets.map(
      (p): PlacedInput['bodies'][number] => ({
        id: p.session.id,
        tagId: p.tagId,
        x: p.x,
        y: p.y,
        r: p.footprint,
        // A crew's inside has its own ring, spaced for what it draws.
        room: crewId === null ? Math.max(p.footprint, agentRoom(p.session.status, planetScale)) : p.footprint,
        // What the planet draws around itself, sized by the same Appearance
        // settings `Planet` is drawn with below, so the springs keep
        // neighbours clear of the actual label and pill.
        // Measured with the device name whenever the chip row shows, so names
        // coming and going as chips toggle move no body (`outlineLine`).
        outline: planetOutline(
          { ...p, secondLine: p.outlineLine, gauged: p.contextFill !== null },
          planetScale,
          font,
          pillMode,
        ),
        // Inside a crew the lead stands for all of it, and a member is ended by nobody alone.
        trash: crewId === null
          ? trashDropFor(p.session.source, p.session.status, p.session.provider)
          : p.session.id === crewId ? 'confirm' : 'refuse',
      }),
    )
    const groups = model.groups.map(
      (g): PlacedInput['bodies'][number] => ({
        id: g.bodyId,
        tagId: g.tagId,
        x: g.x,
        y: g.y,
        r: GROUP_HALF_WIDTH * planetScale,
        outline: physics.groupOutline(g.group.name, groupPill(g), planetScale, font, pillMode, g.crew && CREW_LINE),
        // A group always asks (85j); one held in terminals alone is not Orbital's to end.
        trash: g.group.sessions.some((s) => s.source !== 'terminal') ? 'confirm' : 'refuse',
      }),
    )
    const input: PlacedInput = {
      bodies: [...planets, ...groups],
      anchors: model.anchors,
      sizing: JSON.stringify([planetScale, font, pillMode]),
      // The label column too, so resting bodies are kept off it as well as
      // out of the round halo. None at all while the trash is hidden.
      hole: trashShown
        ? { x: model.hole.x, y: model.hole.y, label: holeLabelSizePx(model.hole.count) }
        : null,
    }
    const starts = birthplaces(simRef.current, model, lastModel.current, shownId !== null)
    lastModel.current = model
    physics.reconcileSimulation(simRef.current, input)
    startFrom(simRef.current, starts)
    if (shownId === null) cornerRef.current = physics.placeCorner(simRef.current, model.hole, cornerRef.current)
    simRef.current.clumpStays = shownId !== null
    if (own && shownId === null) {
      const placed = simRef.current as PlacedState
      // A group stands where it was made, not wherever its tag has room.
      for (const { bodyId } of model.groups) {
        const at = starts.get(bodyId)
        if (at) ownPlaces.placeSimBody(placed, bodyId, at)
      }
      savePlaces(placed.saved)
    }
    // Behind a jump everything already stands where it belongs.
    if (reduced || swapped) physics.settleSimulation(simRef.current)
    return simRef.current
  }, [model, crewId, shownId, own, physics, reduced, planetScale, scaleLabels, pillMode, trashShown])

  const { x: cornerX, y: cornerY } = cornerRef.current ?? model.hole
  const hole = useMemo(() => ({ x: cornerX, y: cornerY, count: model.hole.count }), [cornerX, cornerY, model.hole.count])

  // The suns read the size of the field off the layout's corner, which the trash sits nearer than.
  const sunCorner = useMemo(() => {
    const d = Math.hypot(cornerX, cornerY)
    const k = own && d > 0 ? (d + ownPlaces.CORNER_NEARER) / d : 1
    return { x: cornerX * k, y: cornerY * k }
  }, [cornerX, cornerY, own])

  const { panTo, cancel: cancelPan } = usePanTo(setCamera)
  const { zoomBy, cancel: cancelZoom } = useZoomTo(setCamera)
  const { flyTo, cancel: cancelFly } = useFlyTo(setCamera)
  /** A hand on the map — or any camera move of its own — outranks every run in flight. */
  const cancelCameraMotion = useCallback(() => {
    cancelPan()
    cancelZoom()
    cancelFly()
  }, [cancelPan, cancelZoom, cancelFly])
  const containerRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ pointerId: number; lastX: number; lastY: number; captured: boolean } | null>(null)
  /** Set true once a drag crosses `DRAG_THRESHOLD_PX`; the click handler below checks this to ignore the trailing click a drag-release produces. Reset on the next pointerdown, not on pointerup — the native `click` event fires AFTER pointerup, so it must still see this drag's `true`. */
  const draggedRef = useRef(false)
  /** ⇧ was down when the press began: the click that follows picks (canvas `Feature - Galaxy` 85d). */
  const shiftRef = useRef(false)

  /**
   * A pending/engaged BODY drag (canvas 4a): pointer-down landed on a planet,
   * so the pointer belongs to that body, not to the pan. Below the movement
   * threshold the gesture stays a click (select); past it the body pins to
   * the pointer, over the others. Its tag is moved by its name (`ClusterLabel`).
   */
  const bodyDragRef = useRef<{
    id: string
    pointerId: number
    startX: number
    startY: number
    engaged: boolean
  } | null>(null)

  /**
   * A press on a limit sun: a click (it opens Limits at the account) until it
   * moves `DRAG_THRESHOLD_PX`, then a drag that moves the sun and never
   * the camera. The sun's own pointer-down runs first, as a planet's does.
   */
  const sunPressRef = useRef<SunPress | null>(null)
  const handleSunPress = useCallback((sun: MapSun, e: ThreeEvent<PointerEvent>) => {
    sunPressRef.current = {
      key: sun.key,
      pointerId: e.nativeEvent.pointerId,
      startX: e.nativeEvent.clientX,
      startY: e.nativeEvent.clientY,
      origin: sun.position,
      grab: { x: e.point.x, y: e.point.y },
      engaged: false,
      x: sun.position.x,
      y: sun.position.y,
    }
  }, [])

  // A planet click is also the way back from a subagent's (or background
  // task's) panel to its parent session. Selecting another planet already
  // closes that panel (the store's selection subscription); clicking the
  // parent itself changes no selection, so it is closed here.
  const selectPlanet = useCallback(
    (id: string) => {
      const { subagentPanel, taskOutput, closeSubagent, closeTaskOutput } = useOrbital.getState()
      if (subagentPanel) closeSubagent()
      if (taskOutput) closeTaskOutput()
      void select(id)
    },
    [select]
  )
  const handleSelect = useCallback(
    (id: string) => {
      if (draggedRef.current) return
      if (clickPicks(id, shiftRef.current)) return
      selectPlanet(id)
    },
    [selectPlanet]
  )
  const openBody = useCallback((bodyId: string) => {
    const body = modelRef.current.groups.find((g) => g.bodyId === bodyId)
    if (body) (body.crew ? openCrewInside : openGroup)(body.group.id)
  }, [])
  const handleOpenGroup = useCallback((bodyId: string) => {
    if (draggedRef.current) return
    // A crew goes into a group as any session does.
    if (modelRef.current.groups.some((g) => g.bodyId === bodyId && g.crew) && clickPicks(bodyId, shiftRef.current)) return
    if (!shiftRef.current && !clicksPick()) openBody(bodyId)
  }, [openBody])
  const handleOpenGroupNow = useCallback((bodyId: string) => {
    if (!clicksPick()) openBody(bodyId)
  }, [openBody])
  // Right-click on a planet: its context menu, whose Open is the click
  // above (spec 2026-10-24-session-context-menu-design). Null without a
  // host — the website's demos — so the planets take no right-click there.
  const openMenu = useSessionMenu('map', selectPlanet)
  const handleContextMenu = useMemo(
    () =>
      openMenu
        ? (id: string, e: MouseEvent) => {
            // A ctrl+click on a Mac arrives as a left press first, which armed
            // a body drag (and a pan): with the button still down, a move
            // would carry the planet off — onto the trash, even — under its
            // own menu.
            bodyDragRef.current = null
            dragRef.current = null
            // What can be done with a member is in its lead's panel.
            if (!leadOfMember(id)) openMenu(id, e)
          }
        : null,
    [openMenu],
  )
  const openCrewMenu = useSessionMenu('map', openCrewInside)
  const handleGroupMenu = useCallback((bodyId: string, e: MouseEvent) => {
    const body = modelRef.current.groups.find((g) => g.bodyId === bodyId)
    if (!body || (body.crew && !openCrewMenu)) return
    e.preventDefault()
    bodyDragRef.current = null
    dragRef.current = null
    if (body.crew) openCrewMenu?.(body.group.id, e)
    else useGalaxyUi.setState({ menu: { id: body.group.id, at: { x: e.clientX, y: e.clientY } } })
  }, [openCrewMenu])
  const menuSubjectId = useSessionMenuSubject('map')
  // The dot-mode pill's click. No drag guard: the disc keeps its presses from
  // the map, so no pan can have started on it, and `draggedRef` would only
  // hold whatever the previous gesture left there.
  const handlePillSelect = selectPlanet

  // The moon's own click (task 9, spec § 5 "The moon"). `Moon` never imports
  // the store — this is the same "plain callback prop" shape as `onClick`
  // above, just handed `openSubagent` instead of `select`. It does NOT also
  // call `select` here: `openSubagent` selects the parent session itself, so
  // the two ways in (a moon and the parent transcript's `OPEN →` row) cannot
  // drift apart on which of them remembered to.
  const handleOpenSubagent = useCallback(
    (sessionId: string, subagent: Subagent) => {
      // A member's subagents are read with it.
      if (leadOfMember(sessionId)) void select(sessionId)
      else void openSubagent(sessionId, subagent)
    },
    [openSubagent, select]
  )

  /**
   * Click on empty space deselects. R3F's `onPointerMissed` fires only for a
   * click that intersected no object, so a planet click never reaches it — a
   * DOM `click` handler on the container would, because `Planet`'s
   * `stopPropagation` stops propagation among R3F objects while the native
   * event still bubbles, and it would deselect the planet it had just
   * selected. The `draggedRef` guard keeps a pan released over empty space
   * from clearing the selection.
   */
  const handlePointerMissed = useCallback((e: MouseEvent) => {
    if (e.button !== 0) return
    if (draggedRef.current) return
    useOrbital.setState((s) => (s.ui.selectedId ? { ui: { ...s.ui, selectedId: null } } : s))
    closeAgent()
  }, [])

  /**
   * The `/compact` pill's click: the same path the composer sends a message
   * on (`sendPrompt`), under the same availability rules — a session live in
   * a terminal is read-only here (the server's 409 is the real backstop),
   * and a session sitting on an open question would have the text swallowed
   * as the ANSWER to it, which is not what a click on this pill means. In
   * either case the click does nothing rather than throwing; `sendPrompt`
   * itself reports any failure past that point as a toast.
   */
  const handleCompact = useCallback(
    (id: string) => {
      const state = useOrbital.getState()
      const session = state.sessions[id]
      if (!session || isReadOnly(session)) return
      if (state.pendingDecisions[id]) return
      // A compaction already running: the badge has nothing to add (spec
      // 2026-09-28-context-compaction-design § Transcript while it runs).
      if (session.compacting) return
      // Past running subagents it asks first, like the composer.
      sendCompactAware(id, COMPACT_COMMAND)
    },
    []
  )

  // COMPACT FAILED opens the session at the failure's mark.
  const handleCompactFailed = useCallback(
    (id: string) => {
      useCompactionUi.getState().setReveal(id)
      handleSelect(id)
    },
    [handleSelect]
  )

  /**
   * Stores where a sun was dropped, optimistically like the other settings
   * the map writes: the sun stays where it was put while the save runs, and
   * goes back if the save fails — unless it has been moved again since.
   */
  const placeSun = useCallback(async (key: string, position: Position) => {
    const before = sunPositions(useOrbital.getState().settings).get(key)
    const value = withSunPosition(useOrbital.getState().settings, key, position)
    useOrbital.setState((s) => ({ settings: { ...s.settings, [LIMIT_SUN_POSITIONS_KEY]: value } }))
    try {
      await api.patchSettings({ [LIMIT_SUN_POSITIONS_KEY]: value })
    } catch (err) {
      useOrbital.setState((s) => {
        const undone = withSunMoveUndone(s.settings, key, position, before)
        return undone === null ? s : { settings: { ...s.settings, [LIMIT_SUN_POSITIONS_KEY]: undone } }
      })
      reportError(err, 'Failed to save where the sun was put')
    }
  }, [])

  // --- Making a group by dragging (canvas `Feature - Galaxy` 85d) -----------
  const [join, setJoin] = useState<Join | null>(null)
  const joinRef = useRef<Join | null>(null)
  joinRef.current = join
  const hold = useRef<{ overId: string; timer: ReturnType<typeof setTimeout> } | null>(null)
  const [takingOut, setTakingOut] = useState(false)
  const [dragging, setDragging] = useState(false)

  const letGoOfHold = useCallback(() => {
    if (hold.current) clearTimeout(hold.current.timer)
    hold.current = null
    simRef.current.heldOver = null
    setJoin(null)
  }, [])
  useEffect(() => () => clearTimeout(hold.current?.timer), [])

  /** What the session in hand is over, and for how long: half a second there, and letting go groups. */
  const trackHold = useCallback(
    (draggedId: string) => {
      const sim = simRef.current
      if (!canJoin) return
      const { planets, groups } = modelRef.current
      const session = (id: string) =>
        planets.find((p) => p.session.id === id)?.session ?? groups.find((g) => g.bodyId === id)?.crew ?? undefined
      const inHand = session(draggedId)
      if (!inHand || !canGroup(inHand)) return
      const scale = planetScale * bodyZoomFactor(cameraRef.current.zoom)
      const overId = bodyUnderDrag(sim, draggedId, (id) => {
        const target = session(id)
        if (target && !canGroup(target)) return 0
        return (planets.some((p) => p.session.id === id) ? 2 * BODY_RADIUS : GROUP_RING_RADIUS) * scale
      })
      if (overId === (hold.current?.overId ?? null)) return
      letGoOfHold()
      if (overId === null) return
      sim.heldOver = overId
      const group = groups.find((g) => g.bodyId === overId && !g.crew)?.group ?? null
      const timer = setTimeout(() => setJoin({ draggedId, overId, group }), JOIN_HOLD_MS)
      hold.current = { overId, timer }
    },
    [planetScale, letGoOfHold, canJoin],
  )

  /** Inside a group: whether the pointer is at the edge of the open map, where letting go takes the planet out. */
  const atEdge = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => atMapEdge(e, e.currentTarget, mapInsets),
    [mapInsets],
  )

  /**
   * Picked planets drift to their middle before the group is made (85d MAKE
   * 2), so it is seen what went into it. They stay there, in hand, until the
   * answer; a failure lets them go back.
   */
  const [gather, setGather] = useState<{ from: Position[]; to: Position; hue: number } | null>(null)
  useEffect(() => {
    if (gathering.length === 0 || useGalaxyUi.getState().gathering !== gathering) return
    const sim = simRef.current
    const bodies = gathering.flatMap((id) => sim.bodies.get(id) ?? [])
    const from = bodies.map(({ x, y }) => ({ x, y }))
    let frame = 0
    const done = () => {
      setGather(null)
      for (const { id } of bodies) physics.dragSimBody(sim, id, null)
      if (useGalaxyUi.getState().gathering === gathering) useGalaxyUi.setState({ gathering: [] })
      scheduler.request()
    }
    const make = () => void makeGroup(gathering).finally(done)
    // Not all of them have a planet here (one is in another group): nothing to gather.
    if (bodies.length < gathering.length || simFor.current !== null || prefersReducedMotion()) {
      useGalaxyUi.setState({ gathering: [] })
      void makeGroup(gathering)
    }
    else {
      const to = {
        x: from.reduce((n, p) => n + p.x, 0) / from.length,
        y: from.reduce((n, p) => n + p.y, 0) / from.length,
      }
      setGather({ from, to, hue: modelRef.current.planets.find((p) => p.session.id === gathering[0])?.hue ?? 0 })
      let start = 0
      const step = (now: number) => {
        start ||= now
        const k = Math.min(1, (now - start) / GATHER_MS)
        const eased = easeMotion(k)
        bodies.forEach((body, i) =>
          physics.dragSimBody(sim, body.id, { x: from[i].x + (to.x - from[i].x) * eased, y: from[i].y + (to.y - from[i].y) * eased }),
        )
        scheduler.request()
        if (k < 1) frame = requestAnimationFrame(step)
        else make()
      }
      frame = requestAnimationFrame(step)
    }
    return () => cancelAnimationFrame(frame)
  }, [gathering, scheduler, physics])

  const handleBodyPointerDown = useCallback((id: string, e: ThreeEvent<PointerEvent>) => {
    if (e.nativeEvent.button !== 0) return
    bodyDragRef.current = {
      id,
      pointerId: e.nativeEvent.pointerId,
      startX: e.nativeEvent.clientX,
      startY: e.nativeEvent.clientY,
      engaged: false,
    }
  }, [])

  /** The dragged pointer's world position, for pinning the sim body under it. */
  const pointerToWorld = useCallback((e: ReactPointerEvent<HTMLDivElement>): Position => {
    const rect = e.currentTarget.getBoundingClientRect()
    return screenToWorld(
      cameraRef.current,
      { x: e.clientX - rect.left, y: e.clientY - rect.top },
      { width: rect.width, height: rect.height }
    )
  }, [])

  const handlePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return
      cancelCameraMotion()
      draggedRef.current = false
      shiftRef.current = e.shiftKey
      // The three.js pointer-down on a planet ran first (the canvas is a
      // child of this container): that pointer is dragging a BODY, so the
      // map must not also pan under it.
      if (bodyDragRef.current?.pointerId === e.pointerId) return
      // …and one on a sun moves the sun, never the camera.
      if (sunPressRef.current?.pointerId === e.pointerId) return
      dragRef.current = { pointerId: e.pointerId, lastX: e.clientX, lastY: e.clientY, captured: false }
    },
    [cancelCameraMotion]
  )

  const handlePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const sunPress = sunPressRef.current
      if (sunPress && sunPress.pointerId === e.pointerId) {
        if (!sunPress.engaged) {
          if (!sunPressMoved(e.clientX - sunPress.startX, e.clientY - sunPress.startY)) return
          sunPress.engaged = true
          draggedRef.current = true
          e.currentTarget.setPointerCapture(e.pointerId)
          startSunDrag(sunPress.key)
        }
        const at = pointerToWorld(e)
        sunPress.x = sunPress.origin.x + at.x - sunPress.grab.x
        sunPress.y = sunPress.origin.y + at.y - sunPress.grab.y
        // The sun moves under the pointer without a render to ask for it.
        scheduler.request()
        return
      }

      const bodyDrag = bodyDragRef.current
      if (bodyDrag && bodyDrag.pointerId === e.pointerId) {
        if (!bodyDrag.engaged) {
          // Same click-jitter threshold as the pan: below it the gesture is
          // still a click on the planet.
          if (
            Math.abs(e.clientX - bodyDrag.startX) < DRAG_THRESHOLD_PX &&
            Math.abs(e.clientY - bodyDrag.startY) < DRAG_THRESHOLD_PX
          ) {
            return
          }
          bodyDrag.engaged = true
          draggedRef.current = true
          setDragging(true)
          e.currentTarget.setPointerCapture(e.pointerId)
        }
        physics.dragSimBody(simRef.current, bodyDrag.id, pointerToWorld(e))
        trackHold(bodyDrag.id)
        if (simFor.current !== null && crewOfPlace(simFor.current) === null) setTakingOut(atEdge(e))
        // Reduced motion renders the sim statically, so a drag converges the
        // field synchronously instead of animating toward it. Where it can be
        // held over another, only the release does: the clump would jump away
        // from under it.
        if (reduced && !canJoin) physics.settleSimulation(simRef.current)
        // The sim moves under the pointer without a render to ask for it.
        scheduler.request()
        return
      }

      const drag = dragRef.current
      if (!drag || drag.pointerId !== e.pointerId) return
      const dx = e.clientX - drag.lastX
      const dy = e.clientY - drag.lastY

      if (!drag.captured) {
        // Don't capture the pointer (or count this as a drag) until it's
        // actually moved past the click-jitter threshold — capturing
        // eagerly on pointerdown steals the native click that would
        // otherwise fire on a Planet mesh for a plain click, breaking
        // click-to-select.
        if (Math.abs(dx) < DRAG_THRESHOLD_PX && Math.abs(dy) < DRAG_THRESHOLD_PX) return
        drag.captured = true
        draggedRef.current = true
        e.currentTarget.setPointerCapture(e.pointerId)
      }

      drag.lastX = e.clientX
      drag.lastY = e.clientY
      setCamera((cam) => applyPan(cam, dx, dy))
    },
    [pointerToWorld, reduced, scheduler, trackHold, atEdge, canJoin, physics]
  )

  /** The tag in hand by its name, and where its home was when it was taken. */
  const tagDragRef = useRef<{ tagId: number; home: Position } | null>(null)
  const handleMoveTag = useCallback(
    (tagId: number, by: { x: number; y: number }, done: 'drop' | 'cancel' | null) => {
      const sim = simRef.current as PlacedState
      const at = sim.homes.get(tagId)
      if (!tagDragRef.current) {
        if (!at) return
        cancelCameraMotion()
        tagDragRef.current = { tagId, home: { x: at.x, y: at.y } }
      }
      const { home } = tagDragRef.current
      const { zoom } = cameraRef.current
      const to = { x: home.x + by.x / zoom, y: home.y - by.y / zoom }
      // A tag ends nothing: let go over the trash, it goes back.
      const { hole } = sim
      const onTrash = hole !== null && Math.hypot(to.x - hole.x, to.y - hole.y) < HOLE_DROP_RADIUS * bodyZoomFactor(zoom)
      const back = done === 'cancel' || (done === 'drop' && onTrash)
      ownPlaces.moveClump(sim, tagId, back ? home : to)
      if (done) {
        tagDragRef.current = null
        ownPlaces.moveClump(sim, tagId, null)
        if (!back) void setTagAnchor(tagId, to)
      }
      scheduler.request()
    },
    [cancelCameraMotion, scheduler, setTagAnchor],
  )

  const handlePointerUp = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const sunPress = sunPressRef.current
      if (sunPress && sunPress.pointerId === e.pointerId) {
        sunPressRef.current = null
        if (!sunPress.engaged) {
          // A cancelled press is neither a click nor a drag.
          if (e.type === 'pointerup') window.location.assign(limitsPathFor(sunPress.key))
          return
        }
        e.currentTarget.releasePointerCapture(e.pointerId)
        endSunDrag()
        void placeSun(sunPress.key, { x: sunPress.x, y: sunPress.y })
        scheduler.request()
        return
      }

      const bodyDrag = bodyDragRef.current
      if (bodyDrag && bodyDrag.pointerId === e.pointerId) {
        bodyDragRef.current = null
        if (bodyDrag.engaged) {
          e.currentTarget.releasePointerCapture(e.pointerId)
          setDragging(false)
          const sim = simRef.current
          const joined = joinRef.current
          letGoOfHold()
          setTakingOut(false)
          if (joined && e.type === 'pointerup') {
            // Both stay where they are until the server has answered, or the
            // planet would start back and be fetched again.
            sim.heldOver = joined.overId
            void (joined.group ? addToGroup(joined.group.id, [joined.draggedId]) : makeGroup([joined.overId, joined.draggedId])).finally(() => {
              physics.dragSimBody(sim, joined.draggedId, null)
              sim.heldOver = null
              scheduler.request()
            })
            return
          }
          if (simFor.current !== null) {
            // Inside a group nothing is stored of where its planets stand.
            if (e.type === 'pointerup' && crewOfPlace(simFor.current) === null && atEdge(e)) void takeOutOfGroup(bodyDrag.id)
            physics.dragSimBody(sim, bodyDrag.id, null)
            if (reduced) physics.settleSimulation(sim)
            scheduler.request()
            return
          }
          // Letting go inside the trash's halo (`armed`) does what
          // `trashDropFor` says: an Orbital session with nothing in flight
          // ends at once, with the undo toast; one mid-turn opens the End
          // dialog first and springs back meanwhile. A terminal session's
          // body (`refused`) just springs back. The same predicate drives the
          // trash's drop-target signal, so what it promises on release is
          // exactly what happens. Any other drop re-homes the clump: the
          // tag's anchor moves to the release point (persisted), so the
          // dragged body stays put and its mates fly to it — except near the
          // trash, where `rehomeTarget` declines and the clump drifts back to
          // its old home. With places of their own, the planet alone stays
          // where it was let go (`dropSimBody`). All read BEFORE the drag
          // ends: they require an active one.
          const factor = bodyZoomFactor(cameraRef.current.zoom)
          const drop = holeDropState(sim, bodyDrag.id, factor)
          const trash = sim.bodies.get(bodyDrag.id)?.trash
          const rehome = own ? null : rehomeTarget(sim, bodyDrag.id, factor)
          if (!own) physics.dragSimBody(sim, bodyDrag.id, null)
          else if (ownPlaces.dropSimBody(sim as PlacedState, bodyDrag.id, factor)) {
            savePlaces((sim as PlacedState).saved)
            cornerRef.current = physics.placeCorner(sim, modelRef.current.hole, cornerRef.current)
            cornerMoved()
          }
          if (drop === 'armed' && trash === 'end') {
            holeFlashRef.current = TRASH_FLASH_SEC
            trashSession(bodyDrag.id, { undo: true }).catch((err: unknown) => {
              // An offline device's session stays put, and says nothing more.
              if (!isMemberOffline(err)) reportError(err, 'Failed to end the session')
            })
          } else if (drop === 'armed' && trash === 'confirm') {
            const group = modelRef.current.groups.find((g) => g.bodyId === bodyDrag.id && !g.crew)?.group
            if (group) useGalaxyUi.setState({ endingId: group.id })
            else setConfirmEndId(bodyDrag.id)
          }
          else if (rehome) void setTagAnchor(rehome.tagId, { x: rehome.x, y: rehome.y })
          if (reduced) physics.settleSimulation(simRef.current)
          scheduler.request()
        }
        return
      }

      const drag = dragRef.current
      if (!drag || drag.pointerId !== e.pointerId) return
      if (drag.captured) e.currentTarget.releasePointerCapture(e.pointerId)
      dragRef.current = null
    },
    [reduced, trashSession, setTagAnchor, scheduler, placeSun, letGoOfHold, atEdge, own, physics]
  )

  const handleWheel = useCallback(
    (e: ReactWheelEvent<HTMLDivElement>) => {
      // The map holds still under an open context menu: the menu is about
      // a planet, and zooming would carry it away from under the menu.
      if (useSessionActions.getState().menu || useGalaxyUi.getState().menu) return
      cancelCameraMotion()
      // Read the geometry out here, not inside the updater: React may run the
      // updater after the event has been handed back, when `currentTarget` is
      // already null.
      const rect = e.currentTarget.getBoundingClientRect()
      const pointer = { x: e.clientX - rect.left, y: e.clientY - rect.top }
      const viewport = { width: rect.width, height: rect.height }
      setCamera((cam) => zoomAt(cam, zoomFromWheel(cam.zoom, e.deltaY, e.deltaMode), pointer, viewport))
    },
    [cancelCameraMotion]
  )

  // Only the pan is cancelled here: the zoom run is the one being extended.
  const zoomIn = useCallback(() => {
    cancelPan()
    zoomBy(ZOOM_STEP, cameraRef.current.zoom)
  }, [cancelPan, zoomBy])
  const zoomOut = useCallback(() => {
    cancelPan()
    zoomBy(-ZOOM_STEP, cameraRef.current.zoom)
  }, [cancelPan, zoomBy])

  /**
   * The camera that frames the whole map right now.
   *
   * Frames what each body DRAWS, not just its centre (a planet's
   * `bodyExtent` — moons, label and pill — and the hole's halo): a fit that
   * frames centres leaves whatever is drawn around the outermost ones
   * hanging over the edge, which on the hole is most of it.
   */
  const fitCamera = useCallback((tagId?: number) => {
    // Planets are framed where the simulation will rest them (`settledCopy`):
    // fit runs on the first frame, before the clumps have walked out of
    // their spiral seeds. The layout does not follow the camera (outlines
    // are measured at OUTLINE_ZOOM), so one settled copy serves every zoom
    // the solve tries; only the trash's counter-zoomed halo changes with it.
    // The trash is part of the map when it is shown — fit frames it with the
    // planets, so the history landmark is never fitted out of view.
    const planets: FitBody[] = []
    for (const body of physics.settledCopy(sim).bodies.values()) {
      if (leavingIds.has(body.id)) continue
      if (tagId !== undefined && body.tagId !== tagId) continue
      // A planet's box enters as its two opposite corners.
      const { left, right, bottom, top } = body.extent
      planets.push({ x: body.x + left, y: body.y + bottom }, { x: body.x + right, y: body.y + top })
    }
    // The suns are part of the map too, while they are on.
    // A tag's fit frames its planets alone.
    const whole = tagId === undefined
    const suns = sunsOn && whole ? useSunState.getState().suns : []
    const bodiesAt = (zoom: number): FitBody[] => [
      ...(trashShown && whole ? [{ x: hole.x, y: hole.y, r: HOLE_DROP_RADIUS * bodyZoomFactor(zoom) }] : []),
      ...suns.map((sun) => ({ ...sun.position, r: SUN_REACH * bodyZoomFactor(zoom) * planetScale })),
      ...planets,
    ]
    const rect = containerRef.current?.getBoundingClientRect()
    const viewport = {
      width: rect?.width ?? window.innerWidth,
      height: rect?.height ?? window.innerHeight,
    }
    // Fit into the strip the panels leave, not the raw viewport: "show me
    // everything" that parks half the sessions under the sidebar or the
    // detail panel has not shown them.
    return fitViewTo(bodiesAt, viewport, mapInsets)
  }, [sim, hole.x, hole.y, mapInsets, leavingIds, trashShown, sunsOn, planetScale, physics])

  const handleFitTag = useCallback(
    (tagId?: number) => {
      cancelCameraMotion()
      flyTo(cameraRef.current, fitCamera(tagId))
    },
    [cancelCameraMotion, flyTo, fitCamera]
  )
  // Not `handleFitTag` itself: a click would hand it the event as a tag.
  const handleFit = useCallback(() => handleFitTag(), [handleFitTag])

  /**
   * Fit once per page load, on the first frame that has both sessions to
   * frame and a settled `?session=` restore. A reload used to land on the
   * fixed default camera (origin, zoom 60), which on a map that has grown
   * past that frame means opening to empty space and hunting for your own
   * sessions.
   *
   * Waiting on `urlRestored` is what makes the insets right: the deep link's
   * detail panel opens an effect or two after the sessions land, so fitting
   * the moment planets exist would frame the full viewport and then let that
   * panel open over the result — the very thing fit insets exist to prevent.
   *
   * Deliberately once, not on every layout change: the camera is the user's
   * after they have touched it, and a map that re-fits itself under a moving
   * hand is worse than one that does nothing.
   *
   * Set, not flown (unlike the control): a flight shows where a view MOVED
   * from, and on load there is no view to have moved from — the default
   * camera is an implementation detail nobody has looked at yet, and flying
   * out of it would only advertise it.
   */
  const urlRestored = useOrbital((s) => s.ui.urlRestored ?? false)
  const fittedOnLoad = useRef(false)
  useEffect(() => {
    if (fittedOnLoad.current || !urlRestored || model.planets.length + model.groups.length === 0) return
    fittedOnLoad.current = true
    setCamera(fitCamera())
  }, [urlRestored, model.planets.length, model.groups.length, fitCamera])

  // The jump: where it starts from, and the camera on the other side of it.
  // Inside, everything is framed; the map comes back as it was left.
  const mapCamera = useRef<CameraState | null>(null)
  jumpFrom.current = (id) => {
    // The level drawn now: the one being left on the way in, the one arrived at on the way back.
    const body = simRef.current.bodies.get(crewOfPlace(id) ?? groupBodyId(id))
    const rect = containerRef.current?.getBoundingClientRect()
    if (!body || !rect) return null
    const cam = cameraRef.current
    return { x: rect.width / 2 + (body.x - cam.x) * cam.zoom, y: rect.height / 2 - (body.y - cam.y) * cam.zoom }
  }
  onSwap.current = (id) => {
    cancelCameraMotion()
    if (id !== null) mapCamera.current ??= cameraRef.current
    // None is held where the map was opened on the inside.
    const next = (id === null ? mapCamera.current : null) ?? fitCamera()
    if (id === null) mapCamera.current = null
    cameraRef.current = next
    setCamera(next)
  }

  useCommand('map.fit', handleFit)

  const handleHoleOpen = useCallback(() => {
    // The click a drag-release produces must not also open the sidebar.
    if (draggedRef.current) return
    revealHistory()
  }, [revealHistory])

  /**
   * Follows the selected planet when the LAYOUT moves it — which in practice
   * means retagging, the one action that sends a session to the far side of
   * the map. Without this the planet you are reading about walks off-screen
   * and you have to go find it.
   *
   * Only a planet that was ALREADY selected is followed: selecting a
   * different session is the user pointing at something they can evidently
   * see, and hauling the camera there would take the rest of the map away
   * from them for no reason.
   */
  const followed = model.planets.find((p) => p.selected && !p.leaving && !p.deviceOff)
  const followedId = followed?.session.id
  const followedX = followed?.x
  const followedY = followed?.y
  const lastFollowed = useRef<{ id: string; x: number; y: number } | null>(null)

  useEffect(() => {
    if (followedId === undefined || followedX === undefined || followedY === undefined) {
      lastFollowed.current = null
      return
    }
    const previous = lastFollowed.current
    lastFollowed.current = { id: followedId, x: followedX, y: followedY }
    if (!previous || previous.id !== followedId) return
    if (Math.hypot(followedX - previous.x, followedY - previous.y) < FOLLOW_MIN_DISTANCE) return

    // A fit still in flight is abandoned rather than raced: both runs write
    // the whole camera every frame, and the newer intent wins.
    cancelFly()
    const cam = cameraRef.current
    // Both panel widths are live — a dragged-wider panel must keep the
    // followed planet clear of it.
    const target = centerOn(cam, { x: followedX, y: followedY }, mapInsets)
    panTo({ x: cam.x, y: cam.y }, { x: target.x, y: target.y })
  }, [followedId, followedX, followedY, panTo, cancelFly, mapInsets])

  const zoomPercent = Math.round(camera.zoom)
  const camX = Math.round(camera.x)
  const camY = Math.round(camera.y)

  /**
   * The aggregate readout. ENDED is plain text again: the 2a/2b suppression
   * toggle is gone — an ended session leaves the map on its own, pinned or
   * not (spec 2026-09-24-sessions-end-only-by-hand-design § 3), so the ENDED
   * count is the ones still fading out.
   *
   * Each `N WORD` segment wears its state colour, count and word as one token
   * (canvas 24b); NEEDS INPUT carries its breathing dot here too. The words
   * and their order are `readoutSegments`'.
   */
  const aggregateSegments = useMemo(() => readoutSegments(model.counts, readoutPlanets(model)), [model])

  return (
    <div
      ref={containerRef}
      data-testid="map-surface"
      className="relative h-full w-full overflow-hidden bg-space"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onWheel={handleWheel}
    >
      <SpaceBackdrop />
      {/* The limit suns' layer: under the canvas, so the planets draw over
          the suns (canvas 60f SIZE & LAYER). Its own stacking context keeps
          the suns' `Html` under the canvas whatever z-index drei gives it. */}
      <div ref={stageRef} className="absolute inset-0">
      <div ref={sunLayerRef} aria-hidden className="pointer-events-none absolute inset-0 z-0 overflow-hidden" />
      {/* `flat` is R3F's name for `NoToneMapping`. Without it R3F defaults the
          renderer to ACES Filmic, whose signature — saturated bright colours
          desaturating near the top of the range — greyed out every hue the
          canvas specifies (the export is plain CSS in a browser, tone-mapped
          by nothing). See `docs/fixes/aces-tone-mapping-desaturates-the-map.md`.
          Do NOT add `linear` alongside it: that switches the output colour
          space, and the oklch → linear-sRGB path is already correct.
          `demand`: the canvas draws only when `FrameBudget` or a prop change
          asks for a frame. */}
      <Canvas
        flat
        orthographic
        frameloop="demand"
        camera={{ zoom: INITIAL_CAMERA.zoom, position: [0, 0, 100] }}
        onPointerMissed={handlePointerMissed}
      >
        <FrameBudget scheduler={scheduler}>
          <CameraRig camera={camera} />
          <SimStepper simRef={simRef} reduced={reduced} physics={physics} />
          <ambientLight intensity={0.6} />

          {model.planets.map((planet) => (
            <Planet
              key={planet.session.id}
              session={planet.session}
              hue={planet.hue}
              x={planet.x}
              y={planet.y}
              // Split, not premultiplied: the tier half tweens on a state
              // change, the slider half must track a drag 1:1 (see PlanetProps).
              scale={planet.scale}
              scaleMultiplier={planetScale}
              selected={planet.selected}
              hidden={planet.leaving}
              fadesIn={isReturning(planet.session.id)}
              muted={planet.muted}
              secondLine={planet.secondLine}
              providerMark={planet.providerMark}
              dated={planet.dated}
              loginPill={planet.loginPill}
              progressFigure={planet.progressFigure}
              offline={planet.offline}
              deviceOff={planet.deviceOff}
              labelTitlePx={labelFont.title}
              labelFamilyPx={labelFont.family}
              contextFill={planet.contextFill}
              contextThresholds={contextThresholds}
              showCompactBadge={compactBadgeAllowed}
              onCompact={handleCompact}
              compactingSince={planet.compactingSince}
              onCompactFailedClick={handleCompactFailed}
              onClick={handleSelect}
              onContextMenu={handleContextMenu ?? undefined}
              menuSubject={menuSubjectId === planet.session.id}
              statePills={pillMode}
              onPillClick={handlePillSelect}
              detached={detachedIds.includes(planet.session.id)}
              simBody={sim.bodies.get(planet.session.id)}
              onBodyPointerDown={handleBodyPointerDown}
              picked={picked.includes(planet.session.id)}
            />
          ))}

          {model.groups.map((group) => (
            <GalaxyBody
              key={group.bodyId}
              group={group}
              scaleMultiplier={planetScale}
              simBody={sim.bodies.get(group.bodyId)}
              labelTitlePx={labelFont.title}
              labelFamilyPx={labelFont.family}
              statePills={pillMode}
              naming={namingId === group.group.id}
              menuSubject={group.crew ? menuSubjectId === group.bodyId : groupMenuId === group.group.id}
              picked={picked.includes(group.bodyId)}
              quiet={dragging || picking}
              onOpen={handleOpenGroup}
              onOpenNow={handleOpenGroupNow}
              onContextMenu={handleGroupMenu}
              onBodyPointerDown={handleBodyPointerDown}
            />
          ))}
          {inside && model.planets.length + model.groups.length > 0 && (
            <GalaxyHaze hue={(model.planets[0] ?? model.groups[0]).hue} />
          )}
          {crew && crewId !== null && (
            <CrewLines crew={crew} planets={model.planets} simRef={simRef} scaleMultiplier={planetScale} />
          )}
          {gather && <GatherMarks {...gather} />}
          {join && (
            <JoinEdge
              simRef={simRef}
              draggedId={join.draggedId}
              overId={join.overId}
              overGroup={join.group !== null}
              scaleMultiplier={planetScale}
            />
          )}

          {model.moons.map((moon) => (
            <Moon
              key={`${moon.sessionId}:${moon.subagent.id}`}
              subagent={moon.subagent}
              hue={moon.hue}
              parentX={moon.parentX}
              parentY={moon.parentY}
              orbitRadius={moon.orbitRadius}
              phase={moon.phase}
              orbit={moon.orbit}
              drawTrail={moon.drawTrail}
              bodyScale={planetScale}
              parentBody={sim.bodies.get(moon.sessionId)}
              sessionId={moon.sessionId}
              active={`${moon.sessionId}:${moon.subagent.id}` === activePanelKey}
              onOpen={handleOpenSubagent}
              muted={moon.muted}
              offline={moon.offline}
              deviceOff={moon.deviceOff}
            />
          ))}

          {model.labels.map((label) => (
            <ClusterLabel key={label.tagId} label={label} simRef={simRef} leaving={leavingIds} onFit={handleFitTag} onMove={own ? handleMoveTag : null} />
          ))}

          {sunsOn && (
            <LimitSuns
              hole={sunCorner}
              planetScale={planetScale}
              layerRef={sunLayerRef}
              pressRef={sunPressRef}
              onPress={handleSunPress}
            />
          )}

          {trashShown && (
            <Hole
              hole={hole}
              flashRef={holeFlashRef}
              simRef={simRef}
              dragRef={bodyDragRef}
              onOpen={handleHoleOpen}
            />
          )}
        </FrameBudget>
      </Canvas>
      </div>
      <JumpLight rays={rays} />

      {/* A drop on the trash of a session mid-turn asks first (spec
          2026-09-24-sessions-end-only-by-hand-design § 3): the header's own
          End dialog, aimed at the dropped session rather than the selected
          one, and ending it the trash's way — its pin goes with it. */}
      <EndDialog
        open={confirmEndId !== null}
        sessionId={confirmEndId}
        onClose={closeConfirmEnd}
        onEnd={endFromConfirm}
      />

      {/* Plain-DOM HUD overlay, outside the Canvas. `z-6` is load-bearing: the
          map's own labels are positioned with `zIndexRange` up to 5, and a
          positive z-index paints above a later sibling whose z-index is auto —
          so without it, planet titles print straight through the New session
          button and the zoom stack. Still under the z-10 panels and z-50
          dialogs. */}
      <div className="pointer-events-none absolute inset-0 z-[6]">
        {sunsOn && <LimitSunCard camera={camera} planetScale={planetScale} containerRef={containerRef} />}

        {/* What letting go would do (canvas `Feature - Galaxy` 85d). */}
        {(join || takingOut) && (
          <ReleaseChip>
            {takingOut ? 'Release to take it out' : join?.group ? `Release to add to ${join.group.name}` : 'Release to group'}
          </ReleaseChip>
        )}

        {/* Aggregate readout (1a, right:24px/top:24px), plain text end to end.
            It tracks the detail panel on the same 420ms curve as the zoom
            stack below — otherwise the panel slides in over the top of it.
            Inside a group its bar says what the sessions do. */}
        {!inside && <div
          data-overlay="aggregate"
          className={[
            'pointer-events-none absolute top-6 flex flex-col items-end gap-2',
            overlayTransition,
          ]
            .filter(Boolean)
            .join(' ')}
          style={{ right: overlayRightPx }}
        >
          <div className="flex items-center gap-2 font-mono fs-10.5 tracking-[0.1em] text-ink-900/70">
            {aggregateSegments.map(({ key, text }, i) => {
              const color = stateColor(key)
              return (
                <Fragment key={key}>
                  {/* 24b: the separators stay muted, at .28. */}
                  {i > 0 && <span className="text-ink-900/28">·</span>}
                  <span data-state={key} className="flex items-center gap-[5px]" style={{ color }}>
                    <StateDot dot={stateDot(key, 'label')} color={color} solidPx={5} hollowPx={6} />
                    {text}
                  </span>
                </Fragment>
              )
            })}
          </div>
        </div>}

        {/* The camera readout tracks the sidebar rather than the viewport
            edge: the export animates `left` between the expanded width and
            96px (collapsed) on the same 420ms curve as the panel width. The
            expanded value is live now, so it is inline rather than a class,
            and it drops the transition mid-drag like the right-hand overlays. */}
        <div
          data-overlay="camera-readout"
          style={{ bottom: overlayBottomPx, left: mapInsets.left }}
          className={[
            'pointer-events-none absolute font-mono fs-10.5 tracking-[0.08em] text-ink-900/50',
            overlayLeftTransition,
          ]
            .filter(Boolean)
            .join(' ')}
        >
          {zoomPercent}% · x {camX} y {camY}
        </div>

        {/* Zoom column per artboard 1a (right:24px); an open panel moves it
            24px clear of the panel's live width + 16px inset. The errors
            trigger rides on top of the joined zoom stack so the whole column
            tracks the panel as one. */}
        <div
          data-overlay="zoom-column"
          className={[
            'pointer-events-auto absolute flex flex-col items-stretch gap-2',
            overlayTransition,
          ]
            .filter(Boolean)
            .join(' ')}
          style={{ bottom: overlayBottomPx, right: overlayRightPx }}
        >
          {/* The one always-there way into the error log — canvas 5a/5c.
              Same shell as the zoom stack, 8px above it, never joined to it.
              Nothing unseen → the glyph drops to muted ink and the badge is
              absent; open → accent frame and ring. The badge red is
              oklch(60% .2 25), precomputed to #de3b3d, and is the only red
              on the map. */}
          {/* Tips sit on top: they matter least (canvas `Feature - Tips` 68b). */}
          {showTips && <TipsButton dim={columnDim.tips} />}

          {showErrorLog && (
            <div className={columnDimClass(columnDim.errors)}>
              <button
                type="button"
                aria-label={errorsUnseen > 0 ? `Error log — ${errorsUnseen} unseen` : 'Error log'}
                title={`Error log · ${shortcutLabel('global.errors')}`}
                onClick={() => setDialog('errors')}
                className={[
                  columnButtonClass(errorLogOpen, errorsUnseen > 0),
                  'fs-16 font-bold leading-none',
                ].join(' ')}
              >
                <span aria-hidden>!</span>
                {errorsUnseen > 0 && (
                  <span
                    aria-hidden
                    className={[
                      'absolute -top-1.5 grid h-4 min-w-[16px] place-items-center rounded-full border border-space/80 bg-danger font-mono fs-9.5 font-medium tracking-[0.02em] text-white',
                      // The wider 99+ badge hangs 4px further out (5c).
                      errorsUnseen > 99 ? '-right-2.5 px-[5px]' : '-right-1.5 px-1',
                    ].join(' ')}
                  >
                    {errorsUnseen > 99 ? '99+' : errorsUnseen}
                  </span>
                )}
              </button>
            </div>
          )}

          <div
              className={[
                'flex flex-col overflow-hidden rounded-[9px] border border-line/16 bg-panel/92',
                columnDimClass(columnDim.zoom),
              ].join(' ')}
            >
            <button
              type="button"
              aria-label="Zoom in"
              onClick={zoomIn}
              className="grid h-[34px] w-[34px] place-items-center border-b border-line/10 fs-16 leading-(--text-base--line-height) text-ink-100 hover:bg-ink-50/5"
            >
              +
            </button>
            <button
              type="button"
              aria-label="Zoom out"
              onClick={zoomOut}
              className="grid h-[34px] w-[34px] place-items-center border-b border-line/10 fs-16 leading-(--text-base--line-height) text-ink-100 hover:bg-ink-50/5"
            >
              −
            </button>
            <button
              type="button"
              aria-label="Fit view"
              title={`Fit view · ${shortcutLabel('map.fit')}`}
              onClick={handleFit}
              className="grid h-[34px] w-[34px] place-items-center fs-14 leading-(--text-sm--line-height) text-ink-100 hover:bg-ink-50/5"
            >
              ⌖
            </button>
          </div>
        </div>

        {/* Centred on the visible strip of map — between the sidebar and the
            open right-hand panels — not on the whole container, whose centre
            lands under the zoom column once the panels are wide. The wrapper
            spans the strip and lets clicks through to the map; it moves on
            the same curve as the other overlays and drops it mid-drag. */}
        <div
          data-overlay="new-session"
          style={{ bottom: overlayBottomPx, left: mapInsets.left, right: mapInsets.right }}
          className={[
            'pointer-events-none absolute flex justify-center',
            resizingPanel
              ? ''
              : 'transition-[left,right] duration-[420ms] ease-[cubic-bezier(.2,.8,.2,1)]',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          <Button
            variant="cta"
            size="lg"
            className="pointer-events-auto"
            onClick={() => setDialog('new')}
          >
            <span aria-hidden className="fs-16 leading-none text-accent">+</span>
            New session
            <span className="rounded border border-line/20 px-1.5 py-0.5 font-mono fs-10 text-ink-500/70">
              {shortcutLabel('global.new-session')}
            </span>
          </Button>
        </div>

        <Sloth paused={!windowFocused || documentHidden} />
      </div>
    </div>
  )
}
