import { isKnownProvider } from '@orbital/shared/providers'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toolActionOf, type ToolActionKind } from '@orbital/shared/toolActions'
import { GripDots } from '../../ui/GripDots'
import type { CSSProperties, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react'
import {
  mapStatePills,
  parseContextThresholds,
  reviewBeforeSend,
  showCompactBadge,
  showTrash,
  trashDropFor,
  useOrbital,
} from '../../store/store'
import { closeAgent } from '../../store/standing'
import { isFloorClick } from './floorClick'
import { sendCompactAware, useCompactionUi } from '../../store/compaction'
import {
  gateWaits,
  isReadOnly,
  parkedLabel,
  sessionStateKey,
  pendingSetup,
  statePill,
  tagTextColor,
  type PendingDecision,
  type SessionStateKey,
  type Subagent,
  type RecentTool,
} from '../../lib/types'
import { stateColor, stateDot, stateWord, stillDot } from '../../lib/stateStyle'
import { setupBranch, setupToolLine } from '../../lib/setup'
import { decisionHeadline } from '../../lib/decisionCard'
import { askedForInBrief, asksToLeaveSandbox, crossingHeadline } from '../../lib/crossing'
import { denyAsk } from '../../store/denyAsk'
import { canAsk, sessionProviderName } from '../../lib/providers'
import { loginWaitLabels } from '../../lib/profileLogin'
import { LoginCardBlock } from '../../panels/LoginNotice'
import { useSessionMenu, useSessionMenuSubject } from '../../panels/SessionContextMenu'
import { useSessionActions } from '../../store/sessionActions'
import { addToGroup, clickPicks, clicksPick, makeGroup, openCrewInside, openGroup, takeOutOfGroup, useGalaxyUi } from '../../store/galaxies'
import { canGroup, galaxiesEnabled, groupHoverLine } from '../../lib/galaxies'
import { GroupNameField, ReleaseChip } from '../../panels/GroupLayer'
import { crewTree } from '@orbital/shared/crew'
import { assignmentOf, crewHoverLine, crewState, helpersLine, leadOfMember, leadsCrew, memberWord, requestShort, type Crew, type Member } from '../../lib/crew'
import { useCrewScene } from '../useCrewScene'
import { crewOfPlace, crewPlace } from '../useGroupJump'
import { atMapEdge } from '../takeOut'
import { Button } from '../../ui/Button'
import { contextLevelOklch, oklchCss, CONTEXT_CRITICAL_OKLCH } from '../../lib/usage'
import { reportError } from '../../lib/errors'
import { useNow } from '../../lib/useNow'
import { useDocumentHidden, useWindowFocused } from '../../lib/useWindowFocused'
import { ProviderLine } from '../../ui/ProviderMark'
import { StateDot } from '../../ui/StateDot'
import { useSceneModel } from '../useSceneModel'
import { deskCardMeta, groupBodyId, type SceneGroup, type ScenePlanet } from '../sceneModel'
import { WithAge } from '../WithAge'
import { prefersReducedMotion } from '../transition'
import { OFFLINE_OPACITY } from '../visuals'
import { isMemberOffline } from '../../lib/devices'
import { COMPACT_COMMAND } from '../Planet'
import { MapShell, useMapInsets } from '../shell/MapShell'
import { useReturning } from '../shell/useReturning'
import { swatch } from '../../lib/palette'
import { anchorForMatMove, deskOrder, matDropSlot, matOrder } from './order'
import { toolWord } from '../../lib/toolWords'

const DRAG_THRESHOLD_PX = 3
/** Canvas `Feature - Desk theme` 41a: mats are 336 px wide, 14 px apart. */
const MAT_WIDTH_PX = 336
const MAT_GAP_PX = 14
const STRIP_WINDOW_MS = 120_000
/** The card column's gap (`gap-2.5`), which a folded card gives back. */
const CARD_GAP_PX = 10
/** Canvas `Feature - Galaxy` 85g: a stack spreads into its cards in 400 ms, 18 px apart. */
const SPREAD_MS = 400
const SPREAD_GAP_PX = 18
/** What the Desk leaves free at its right edge. */
const EDGE_PADDING_PX = 24
/** Canvas 50h: a card whose device chip goes off folds away in 240 ms. */
const CARD_FOLD_MS = 240

/** 41a/41b surfaces: panel glass for the mat, one step brighter for the card
 * (raised over panel; `Feature - Colour themes` 1j). */
const MAT_GLASS = `linear-gradient(180deg,${swatch('raised', 0.6)},${swatch('panel', 0.68)})`
const MAT_LIFTED = `linear-gradient(180deg,${swatch('raised')},${swatch('panel')})`
const CARD_GLASS = `linear-gradient(180deg,${swatch('raised', 0.72)},${swatch('panel', 0.78)})`
const CARD_LIFTED = MAT_LIFTED
/**
 * The card as it looks behind its meta row, opaque: the glass's top over the
 * Desk's space (67e draws it as the literal it comes to), or a lifted card's
 * top. What the progress figure fades the meta text out into.
 */
const CARD_FADE = `color-mix(in oklab, ${swatch('raised')} 72%, ${swatch('space')})`
const CARD_LIFTED_FADE = swatch('raised')
const LIFTED_BORDER = swatch('line', 0.32)
const INSET_LIGHT = `inset 0 1px 0 ${swatch('highlight', 0.04)}`
const LIFTED_SHADOW = (blur: string, alpha: number) =>
  `0 ${blur} ${swatch('shadow', alpha)},0 0 0 1px ${swatch('shadow', 0.3)},inset 0 1px 0 ${swatch('highlight', 0.07)}`

const tagInk = (hue: number, alpha?: number) =>
  `oklch(var(--tb-l) var(--tb-c) ${hue}${alpha === undefined ? '' : ` / ${alpha}`})`

type Drag =
  | {
      kind: 'card'
      id: string
      pointerId: number
      startX: number
      startY: number
      moved: boolean
      dx: number
      dy: number
    }
  | {
      kind: 'mat'
      tagId: number
      pointerId: number
      startX: number
      startY: number
      moved: boolean
      dx: number
    }

/**
 * The Desk theme (spec 2026-10-01-map-themes-design § 4, canvas `Feature -
 * Desk theme` 41a–41e): one mat per tag cluster, ordered by the tag anchors
 * the map stores (ADR `desk-mats-order-by-tag-anchors`); one card per
 * session, in a stable order; a history drawer to drop a card in. No camera —
 * the desk scrolls sideways. The only continuous motion is the tool strip.
 */
export function DeskMap() {
  // A crew's inside is one level under the desk, or under the group it is in.
  const openId = useGalaxyUi((s) => (s.crewId === null ? s.openId : crewPlace(s.crewId)))
  // The inside drawn now: it trails `openId` while the cards go back under their stack.
  const [shownId, setShownId] = useState(openId)
  /** Where each open stack stood, by its place. */
  const spreadFrom = useRef(new Map<string, DOMRect | null>())
  const wentBack = useRef(false)
  const crewId = crewOfPlace(shownId)
  const crewScene = useCrewScene(shownId)
  const model = useSceneModel('map', shownId, crewScene)
  const picked = useGalaxyUi((s) => s.picked)
  const [join, setJoin] = useState<string | null>(null)
  const settings = useOrbital((s) => s.settings)
  const select = useOrbital((s) => s.select)
  const trashSession = useOrbital((s) => s.trashSession)
  const setTagAnchor = useOrbital((s) => s.setTagAnchor)
  const revealHistory = useOrbital((s) => s.revealHistory)
  const setDialog = useOrbital((s) => s.setDialog)
  const selectedId = useOrbital((s) => s.ui.selectedId)
  const isReturning = useReturning()
  const { insets } = useMapInsets()
  const focused = useWindowFocused(true)
  const hidden = useDocumentHidden()
  const paused = !focused || hidden

  const [drag, setDrag] = useState<Drag | null>(null)
  const dragRef = useRef<Drag | null>(null)
  const [drop, setDrop] = useState<DrawerState>('resting')
  const [confirmEndId, setConfirmEndId] = useState<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const drawerRef = useRef<HTMLButtonElement>(null)

  const mats = useMemo(() => {
    const byTag = new Map<number, DeskItem[]>()
    for (const item of [...model.planets, ...model.groups])
      byTag.set(item.tagId, [...(byTag.get(item.tagId) ?? []), item])
    return matOrder(model.anchors.filter((a) => byTag.has(a.tagId))).map((a) => ({
      anchor: a,
      label: model.labels.find((l) => l.tagId === a.tagId)?.text ?? '',
      cards: deskOrder(byTag.get(a.tagId)!, idOf),
    }))
  }, [model])

  const selectSession = useCallback(
    (id: string) => {
      const { subagentPanel, taskOutput, closeSubagent, closeTaskOutput } = useOrbital.getState()
      if (subagentPanel) closeSubagent()
      if (taskOutput) closeTaskOutput()
      void select(id)
    },
    [select],
  )

  // ⌘F on the desk brings the selected card into view; there is no camera to fit.
  const fit = useCallback(() => {
    const id = useOrbital.getState().ui.selectedId
    const find = (key: string) => scrollRef.current?.querySelector(`[data-card="${CSS.escape(key)}"]`)
    const group = id ? useOrbital.getState().sessions[id]?.galaxy?.id : undefined
    const card = id ? (find(id) ?? (group ? find(groupBodyId(group)) : null)) : null
    card?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' })
  }, [])

  useEffect(() => {
    if (selectedId) fit()
  }, [selectedId, fit])

  // --- Groups (canvas `Feature - Galaxy` 85d, 85g) --------------------------
  const groupsRef = useRef(model.groups)
  groupsRef.current = model.groups
  const groupAt = useCallback((bodyId: string) => groupsRef.current.find((g) => g.bodyId === bodyId && !g.crew)?.group ?? null, [])

  // Going in: where the stack stands is where its cards come from.
  useLayoutEffect(() => {
    if (openId === shownId) return
    const floor = scrollRef.current
    const deeper = openId !== null && (shownId === null || crewOfPlace(openId) !== null)
    wentBack.current = !deeper
    if (deeper) {
      const stack = floor?.querySelector(`[data-card="${CSS.escape(crewOfPlace(openId) ?? groupBodyId(openId))}"]`)
      spreadFrom.current.set(openId, stack?.getBoundingClientRect() ?? null)
      setShownId(openId)
      return
    }
    const cards = floor && shownId !== null ? spread(floor, spreadFrom.current.get(shownId) ?? null, 'reverse') : []
    if (cards.length === 0) {
      setShownId(openId)
      return
    }
    let live = true
    void Promise.allSettled(cards.map((a) => a.finished)).then(() => live && setShownId(openId))
    return () => {
      live = false
      for (const a of cards) a.cancel()
    }
  }, [openId, shownId])
  const wasInside = useRef(false)
  useLayoutEffect(() => {
    if (shownId === null) return
    wasInside.current = true
    if (!scrollRef.current) return
    scrollRef.current.scrollTo(0, 0)
    // Back in a group from a crew, its cards are where they were.
    spread(scrollRef.current, wentBack.current ? null : (spreadFrom.current.get(shownId) ?? null), 'normal')
  }, [shownId])

  /** What letting the card go here would join: another card or a stack; or, inside, taking it out. */
  const joinAt = useCallback(
    (id: string, e: ReactPointerEvent<HTMLDivElement>): string | null => {
      const { sessions, settings } = useOrbital.getState()
      const s = sessions[id]
      if (!s || crewOfPlace(shownId) !== null || !galaxiesEnabled(settings) || !canGroup(s)) return null
      if (shownId !== null) return atMapEdge(e, e.currentTarget, insets, { left: 0, right: EDGE_PADDING_PX }) ? 'out' : null
      const over = document
        .elementsFromPoint(e.clientX, e.clientY)
        .map((el) => el.closest<HTMLElement>('[data-card]')?.dataset.card)
        .find((card) => card && card !== id)
      if (!over) return null
      return groupAt(over) || (sessions[over] && canGroup(sessions[over])) ? over : null
    },
    [shownId, insets, groupAt],
  )

  const dropAt = useCallback((id: string, x: number, y: number): DrawerState => {
    const r = drawerRef.current?.getBoundingClientRect()
    if (!r) return 'resting'
    const inside = x > r.left - 24 && x < r.right + 24 && y > r.top - 24 && y < r.bottom + 24
    if (!inside) return 'eligible'
    const s = useOrbital.getState().sessions[id]
    return s && trashDropFor(s.source, s.status, s.provider) === 'refuse' ? 'refused' : 'armed'
  }, [])

  const onPointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const target = e.target as Element
    if (target.closest('button, input, a')) return
    const base = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, moved: false }
    const mat = target.closest<HTMLElement>('[data-mat-handle]')
    if (mat) {
      dragRef.current = { kind: 'mat', tagId: Number(mat.dataset.matHandle), dx: 0, ...base }
      return
    }
    const card = target.closest<HTMLElement>('[data-card]')
    if (card) dragRef.current = { kind: 'card', id: card.dataset.card!, dx: 0, dy: 0, ...base }
  }, [])

  /** A crew's stack opens into its inside; anything else is the session's own card. */
  const openCard = useCallback(
    (id: string) => (groupsRef.current.some((g) => g.bodyId === id && g.crew) ? openCrewInside(id) : selectSession(id)),
    [selectSession],
  )

  // Right-click on a card: the session's context menu, whose Open is the
  // card's click (spec 2026-10-24-session-context-menu-design). Null without
  // a host. A field in the card keeps the browser's own menu.
  const pickOrSelect = useCallback(
    (id: string, shift: boolean) => {
      const group = groupAt(id)
      if (group) {
        if (!shift && !clicksPick()) openGroup(group.id)
      } else if (crewOfPlace(shownId) === null && clickPicks(id, shift)) return
      else openCard(id)
    },
    [groupAt, openCard, shownId],
  )
  const openMenu = useSessionMenu('map', openCard)
  const onContextMenu = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      const target = e.target as Element
      if (!openMenu || target.closest('input, textarea')) return
      const card = target.closest<HTMLElement>('[data-card]')
      // A member is not the user's to act on: its lead is.
      if (!card || (crewOfPlace(shownId) !== null && crewOfPlace(shownId) !== card.dataset.card)) return
      // A ctrl+click on a Mac arrives as a left press first: it is not also
      // a click that selects the card on its release.
      dragRef.current = null
      const group = groupAt(card.dataset.card!)
      if (group) {
        e.preventDefault()
        useGalaxyUi.setState({ menu: { id: group.id, at: { x: e.clientX, y: e.clientY } } })
        return
      }
      openMenu(card.dataset.card!, e)
    },
    [openMenu, groupAt, shownId],
  )

  // The desk holds still under an open context menu, as the Planets map does:
  // the menu is about a card, and a scroll would carry it away from under
  // it. A native listener: React's `onWheel` is passive (web/CLAUDE.md).
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (useSessionActions.getState().menu || useGalaxyUi.getState().menu) e.preventDefault()
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const onPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const d = dragRef.current
      if (!d || d.pointerId !== e.pointerId) return
      if (!d.moved) {
        if (
          Math.abs(e.clientX - d.startX) < DRAG_THRESHOLD_PX &&
          Math.abs(e.clientY - d.startY) < DRAG_THRESHOLD_PX
        )
          return
        d.moved = true
        e.currentTarget.setPointerCapture(e.pointerId)
      }
      d.dx = e.clientX - d.startX
      if (d.kind === 'card') {
        d.dy = e.clientY - d.startY
        const drawer = dropAt(d.id, e.clientX, e.clientY)
        setDrop(drawer)
        setJoin(drawer === 'armed' || drawer === 'refused' ? null : joinAt(d.id, e))
      }
      setDrag({ ...d })
    },
    [dropAt, joinAt],
  )

  const onPointerUp = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const d = dragRef.current
      if (!d || d.pointerId !== e.pointerId) return
      dragRef.current = null
      setDrag(null)
      setDrop('resting')
      setJoin(null)
      if (d.moved) e.currentTarget.releasePointerCapture(e.pointerId)
      if (!d.moved) {
        if (d.kind === 'card' && e.type !== 'pointercancel') pickOrSelect(d.id, e.shiftKey)
        return
      }
      if (d.kind === 'card') {
        if (e.type === 'pointercancel') return
        const drawer = dropAt(d.id, e.clientX, e.clientY)
        const group = groupAt(d.id)
        if (drawer !== 'armed') {
          const over = drawer === 'refused' ? null : joinAt(d.id, e)
          const into = over && groupAt(over)
          if (over === 'out') void takeOutOfGroup(d.id)
          else if (into) void addToGroup(into.id, [d.id])
          else if (over) void makeGroup([over, d.id])
          return
        }
        if (group) {
          useGalaxyUi.setState({ endingId: group.id })
          return
        }
        const s = useOrbital.getState().sessions[d.id]
        if (!s) return
        // A crew always asks (canvas `Feature - Crew` 86g).
        const how = leadsCrew(s) ? 'confirm' : trashDropFor(s.source, s.status, s.provider)
        if (how === 'end')
          trashSession(d.id, { undo: true }).catch((err: unknown) => {
            // An offline device's card stays where it was, and says nothing
            // more; the drop works once the device is back.
            if (!isMemberOffline(err)) reportError(err, 'Failed to end the session')
          })
        else if (how === 'confirm') setConfirmEndId(d.id)
        return
      }
      const ordered = mats.map((m) => m.anchor)
      const from = ordered.findIndex((a) => a.tagId === d.tagId)
      const landing = matDropSlot(from, d.dx, ordered.length, MAT_WIDTH_PX + MAT_GAP_PX)
      const next = landing && anchorForMatMove(ordered, from, landing.to)
      if (next) void setTagAnchor(d.tagId, next)
    },
    [dropAt, joinAt, groupAt, mats, pickOrSelect, setTagAnchor, trashSession],
  )

  const statePills = mapStatePills(settings)
  const compactBadge = showCompactBadge(settings)
  const thresholds = parseContextThresholds(settings)
  const trash = showTrash(settings)
  const historyCount = model.hole.count
  const cardDrag = drag?.kind === 'card' && drag.moved ? drag : null
  const cardProps = { statePills, compactBadge, thresholds, onSelect: selectSession }

  // A lifted mat leaves the row and follows the pointer; a dashed placeholder
  // stands where it would land (41a, "mat drag").
  const matDrag = drag?.kind === 'mat' && drag.moved ? drag : null
  const liftedFrom = matDrag ? mats.findIndex((m) => m.anchor.tagId === matDrag.tagId) : -1
  const landing = matDrag
    ? matDropSlot(liftedFrom, matDrag.dx, mats.length, MAT_WIDTH_PX + MAT_GAP_PX)
    : null
  const row: Array<(typeof mats)[number] | 'placeholder'> = matDrag
    ? mats.filter((_, i) => i !== liftedFrom)
    : mats
  if (matDrag) row.splice(landing ? landing.slot : liftedFrom, 0, 'placeholder')

  return (
    <div
      data-testid="map-surface"
      data-paused={paused ? '' : undefined}
      className="relative h-full w-full overflow-hidden bg-space"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onContextMenu={onContextMenu}
      onClick={(e) => {
        if (!isFloorClick(e.target, e.currentTarget)) return
        useOrbital.setState((s) => (s.ui.selectedId ? { ui: { ...s.ui, selectedId: null } } : s))
        closeAgent()
      }}
    >
      {/* 41a floor: a faint nebula and no stars — stars belong to Planets. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            `radial-gradient(ellipse 620px 420px at 28% 38%,${swatch('nebula-a', 0.11)},transparent),radial-gradient(ellipse 760px 520px at 74% 68%,${swatch('nebula-b', 0.07)},transparent)`,
        }}
      />
      <div
        ref={scrollRef}
        data-desk-floor
        className={`absolute inset-y-0 left-0 ${shownId === null ? 'overflow-x-auto overflow-y-hidden' : 'overflow-y-auto overflow-x-hidden'} transition-[right] duration-[420ms] ease-[cubic-bezier(.2,.8,.2,1)]`}
        style={{
          right: insets.right,
          paddingLeft: insets.left,
          paddingRight: EDGE_PADDING_PX,
          paddingTop: insets.top + 68,
          paddingBottom: 88,
        }}
      >
        {crewId !== null ? (
          <CrewColumns
            crew={crewScene?.crew}
            lead={model.planets.find((p) => p.session.id === crewId)}
            planets={model.planets}
            cardProps={cardProps}
          />
        ) : shownId !== null ? (
          // 85g OPENED: the group's sessions as ordinary cards, three beside each other.
          <div
            data-desk-floor
            className="grid content-start items-start"
            style={{ gap: SPREAD_GAP_PX, gridTemplateColumns: `repeat(auto-fill, minmax(max(300px, (100% - ${2 * SPREAD_GAP_PX}px) / 3), 1fr))` }}
          >
            {deskOrder<DeskItem>([...model.planets, ...model.groups], idOf).map((item) =>
              'group' in item ? (
                <DeskStack
                  key={item.bodyId}
                  stack={item}
                  statePills={statePills}
                  lift={liftOf(cardDrag, item.bodyId)}
                  picked={picked.includes(item.bodyId)}
                  joining={false}
                />
              ) : (
                <DeskCard key={item.session.id} planet={item} unfolds={isReturning(item.session.id)} {...cardProps} picked={picked.includes(item.session.id)} joining={false} lift={liftOf(cardDrag, item.session.id)} />
              ),
            )}
          </div>
        ) : (
        <div
          data-desk-floor
          className={`${wasInside.current ? 'orbital-desk-in ' : ''}relative flex h-full items-stretch`}
          style={{ gap: MAT_GAP_PX }}
        >
          {row.map((m) =>
            m === 'placeholder' ? (
              <div
                key="placeholder"
                aria-hidden
                className="shrink-0 rounded-[14px] border border-dashed border-line/32 bg-line/3"
                style={{ width: MAT_WIDTH_PX }}
              />
            ) : (
              <Mat
                key={m.anchor.tagId}
                mat={m}
                {...cardProps}
                picked={picked}
                joinId={join}
                cardDrag={cardDrag}
                isReturning={isReturning}
              />
            ),
          )}
          {matDrag && liftedFrom >= 0 && (
            <Mat
              key={mats[liftedFrom].anchor.tagId}
              mat={mats[liftedFrom]}
              {...cardProps}
              picked={picked}
              joinId={null}
              cardDrag={null}
              isReturning={isReturning}
              liftedLeft={liftedFrom * (MAT_WIDTH_PX + MAT_GAP_PX) + matDrag.dx}
            />
          )}
        </div>
        )}
      </div>

      {join && (
        <ReleaseChip>
          {join === 'out'
            ? 'Release to take it out'
            : groupAt(join)
              ? `Release to add to ${groupAt(join)!.name}`
              : 'Release to group'}
        </ReleaseChip>
      )}

      {trash && shownId === null && (
        <HistoryDrawer
          ref={drawerRef}
          state={drag?.kind === 'card' && drag.moved ? drop : 'resting'}
          count={historyCount}
          left={insets.left}
          onClick={() => revealHistory()}
        />
      )}

      <MapShell
        model={model}
        camera={{ x: 0, y: 0, zoom: 60 }}
        showZoomColumn={false}
        showCameraReadout={false}
        showReadout={shownId === null}
        onFit={fit}
        onNewSession={() => setDialog('new')}
        onErrorsClick={() => setDialog('errors')}
        confirmEndId={confirmEndId}
        onConfirmEndClose={() => setConfirmEndId(null)}
        onConfirmEnd={(id, opts) => trashSession(id, { undo: false, ...opts })}
      />
    </div>
  )
}

interface MatData {
  anchor: { tagId: number; hue: number }
  label: string
  cards: DeskItem[]
}

/** What stands on a mat: a session's card, or a group's stack. */
type DeskItem = ScenePlanet | SceneGroup

/**
 * The id an item is ordered by. A group goes by the first of its sessions, so
 * folding them leaves the stack where that one's card was.
 */
const idOf = (item: DeskItem): string =>
  'group' in item ? item.group.sessions.reduce((min, s) => (s.id < min ? s.id : min), item.group.sessions[0].id) : item.session.id

const liftOf = (drag: { id: string; dx: number; dy: number } | null, id: string) =>
  drag && drag.id === id ? { x: drag.dx, y: drag.dy } : null

/**
 * Moves every card between its own place and the stack's (85g OPENING): out
 * from under it, or back. With no stack to come from, or reduced motion, they
 * only fade. The animations, so the caller can wait for them.
 */
function spread(floor: HTMLElement, from: DOMRect | null, direction: 'normal' | 'reverse'): Animation[] {
  const still = from === null || prefersReducedMotion()
  return [...floor.querySelectorAll<HTMLElement>('[data-card]')].flatMap((card) => {
    if (typeof card.animate !== 'function') return []
    const own = card.getBoundingClientRect()
    const start: Keyframe = { opacity: 0 }
    if (!still) start.transform = `translate(${from.left - own.left}px, ${from.top - own.top}px)`
    // Seen early on the way: they slide out from under the stack, not out of nothing.
    return card.animate([start, { opacity: getComputedStyle(card).opacity, offset: 0.25 }, {}], {
      duration: still ? CARD_FOLD_MS : SPREAD_MS,
      easing: 'cubic-bezier(.2,.8,.2,1)',
      direction,
      // Back under the stack, they stay there until the mats are drawn.
      fill: direction === 'reverse' ? 'both' : 'backwards',
    })
  })
}

function Mat({
  mat,
  statePills,
  compactBadge,
  thresholds,
  cardDrag,
  isReturning,
  onSelect,
  picked,
  joinId,
  liftedLeft,
}: {
  mat: MatData
  statePills: 'dot' | 'label'
  compactBadge: boolean
  thresholds: { warn: number; critical: number }
  cardDrag: { id: string; dx: number; dy: number } | null
  isReturning: (id: string) => boolean
  onSelect: (id: string) => void
  picked: readonly string[]
  /** The card or stack the one in hand would join. */
  joinId: string | null
  /** Set while the mat is being dragged: its x within the row. */
  liftedLeft?: number
}) {
  const lifted = liftedLeft !== undefined
  return (
    <section
      className={[
        'flex shrink-0 flex-col rounded-[14px] border backdrop-blur-[18px]',
        lifted ? 'absolute inset-y-0 z-20 cursor-grabbing' : '',
      ].join(' ')}
      style={{
        width: MAT_WIDTH_PX,
        left: liftedLeft,
        transform: lifted ? 'translateY(-8px)' : undefined,
        background: lifted ? MAT_LIFTED : MAT_GLASS,
        borderColor: lifted ? LIFTED_BORDER : swatch('line', 0.1),
        boxShadow: lifted ? LIFTED_SHADOW('30px 70px', 0.65) : INSET_LIGHT,
      }}
    >
      <MatHeader
        tagId={mat.anchor.tagId}
        hue={mat.anchor.hue}
        label={mat.label}
        cards={mat.cards}
      />
      <MatBody>
        {mat.cards.map((item) =>
          'group' in item ? (
            <DeskStack
              key={item.bodyId}
              stack={item}
              statePills={statePills}
              lift={liftOf(cardDrag, item.bodyId)}
              picked={picked.includes(item.bodyId)}
              joining={joinId === item.bodyId}
            />
          ) : (
            <DeskCard
              key={item.session.id}
              planet={item}
              unfolds={isReturning(item.session.id)}
              statePills={statePills}
              compactBadge={compactBadge}
              thresholds={thresholds}
              lift={liftOf(cardDrag, item.session.id)}
              picked={picked.includes(item.session.id)}
              joining={joinId === item.session.id}
              onSelect={onSelect}
            />
          ),
        )}
      </MatBody>
    </section>
  )
}

/** The mat's card column: scrolls on its own, and fades its bottom edge while more cards wait below (41a). */
function MatBody({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [more, setMore] = useState(false)
  const measure = useCallback(() => {
    const el = ref.current
    if (el) setMore(el.scrollHeight - el.scrollTop - el.clientHeight > 1)
  }, [])
  useLayoutEffect(() => {
    measure()
    if (typeof ResizeObserver === 'undefined' || !ref.current) return
    const ro = new ResizeObserver(measure)
    ro.observe(ref.current)
    for (const child of Array.from(ref.current.children)) ro.observe(child)
    return () => ro.disconnect()
  })
  // A mask reads only alpha: its black is no colour of the chrome.
  const fade = more ? 'linear-gradient(180deg,#000 calc(100% - 56px),transparent)' : undefined
  return (
    <div
      ref={ref}
      data-desk-floor
      onScroll={measure}
      className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-3 [scrollbar-width:none]"
      style={{ maskImage: fade, WebkitMaskImage: fade }}
    >
      {children}
    </div>
  )
}

/** A count's glyph in the mat header: the state's dot shape, held steady (41c). */
function countDot(key: SessionStateKey) {
  const d = stateDot(key, 'dot')
  return { shape: d.shape === 'none' ? ('solid' as const) : d.shape, motion: 'steady' as const }
}

function MatHeader({
  tagId,
  hue,
  label,
  cards,
}: {
  tagId: number
  hue: number
  label: string
  cards: DeskItem[]
}) {
  const counts = useMemo(() => {
    const c: Partial<Record<SessionStateKey, number>> = {}
    for (const p of cards) {
      // A card folded away with its device chip is not counted.
      if (p.deviceOff) continue
      for (const s of 'group' in p ? p.group.sessions : [p.session]) {
        const k = sessionStateKey(s)
        c[k] = (c[k] ?? 0) + 1
      }
    }
    return (['needs_input', 'working', 'setting_up', 'waiting', 'done', 'interrupted', 'not_started'] as const)
      .filter((k) => c[k])
      .map((k) => ({ k, n: c[k]! }))
  }, [cards])
  // The scene label reads `NAME · N`; the canvas sets the count in muted ink.
  const [name, count] = label.split(' · ')
  return (
    <header
      data-mat-handle={tagId}
      title="Drag to reorder"
      className="flex h-fit min-h-[42px] flex-none cursor-grab items-center gap-[9px] rounded-t-[14px] border-b border-line/8 pl-2.5 pr-3.5 hover:bg-line/3.5 active:cursor-grabbing"
    >
      <GripDots />
      <span
        className="block h-[7px] w-[7px] flex-none rounded-full"
        style={{ background: tagInk(hue) }}
      />
      <span className="font-mono fs-10.5 tracking-[0.2em]" style={{ color: tagTextColor(hue) }}>
        {name}
      </span>
      {count && (
        <span className="font-mono fs-10.5 tracking-[0.1em] text-ink-900/55">
          · {count}
        </span>
      )}
      <span className="ml-auto flex items-center gap-2.5">
        {counts.map(({ k, n }) => (
          <span
            key={k}
            title={`${n} ${k.replace('_', ' ')}`}
            className="flex items-center gap-[5px] font-mono fs-10.5 text-ink-400/80"
          >
            <StateDot dot={countDot(k)} color={stateColor(k)} solidPx={6} hollowPx={6} />
            {n}
          </span>
        ))}
      </span>
    </header>
  )
}

function compactSession(id: string) {
  const state = useOrbital.getState()
  const session = state.sessions[id]
  if (!session || isReadOnly(session) || state.pendingDecisions[id] || session.compacting) return
  sendCompactAware(id, COMPACT_COMMAND)
}

/** 41c tool strip: kind told by height and shape, never by hue. */
const TICK: Record<'edit' | 'bash' | 'read' | 'agent', CSSProperties> = {
  edit: { width: 2, height: 12, background: swatch('ink-100', 0.9), borderRadius: 1 },
  bash: { width: 2, height: 8, background: swatch('ink-400', 0.62), borderRadius: 1 },
  read: { width: 1, height: 5, background: swatch('ink-700', 0.5) },
  agent: { width: 6, height: 6, border: `1px solid ${swatch('ink-100', 0.8)}`, borderRadius: '50%' },
}

const TICK_OF_KIND: Partial<Record<ToolActionKind, keyof typeof TICK>> = { edit: 'edit', shell: 'bash', subagent: 'agent' }

/** A server or group member from before actions sends the name alone. */
const recentToolKind = (tool: RecentTool): ToolActionKind => tool.kind ?? toolActionOf(tool.name).kind

/**
 * A group on the Desk (canvas `Feature - Galaxy` 85g): one card with two
 * edges under it, its name and the state its sessions share. How many they
 * are comes on hover, with Open.
 */
const DeskStack = memo(function DeskStack({
  stack,
  statePills,
  lift,
  picked,
  joining,
}: {
  stack: SceneGroup
  statePills: 'dot' | 'label'
  lift: { x: number; y: number } | null
  /** ⇧-clicked, to be put in a group: only a crew can be. */
  picked: boolean
  joining: boolean
}) {
  const { group, hue, state, crew } = stack
  const paused = crew !== null && crewState(crew).paused
  const naming = useGalaxyUi((s) => s.namingId === group.id)
  const groupSubject = useGalaxyUi((s) => s.menu?.id === group.id)
  const crewSubject = useSessionMenuSubject('map') === stack.bodyId
  const menuSubject = crew ? crewSubject : groupSubject
  const picking = useGalaxyUi((s) => s.picked.length > 0 || clicksPick(s))
  const ref = useRef<HTMLElement>(null)
  useFold(ref, stack.deviceOff, false)
  const tint = (over: 'raised' | 'panel-solid') => `color-mix(in srgb, ${tagInk(hue)} 5%, ${swatch(over)})`
  const edge = 'pointer-events-none absolute block h-[26px] rounded-b-xl border'
  return (
    <article
      ref={ref}
      data-card={stack.bodyId}
      className={[
        'group/stack relative shrink-0 cursor-pointer pb-3 text-ink-100',
        lift ? 'z-30' : 'transition-[opacity,transform] duration-[240ms] ease-out',
      ].join(' ')}
      style={{
        transform: lift ? `translate(${lift.x}px, ${lift.y - 6}px)` : undefined,
        opacity: stack.leaving ? 0 : stack.muted ? 0.28 : 1,
      }}
    >
      <span aria-hidden className={`${edge} inset-x-[18px] bottom-0 border-line/12`} style={{ background: tint('panel-solid') }} />
      <span aria-hidden className={`${edge} inset-x-[9px] bottom-1.5 border-line/16`} style={{ background: tint('panel-solid') }} />
      <div
        className={['relative rounded-xl border px-3.5 py-[13px]', picked ? 'border-ink-100/70' : joining || lift ? 'border-line/50' : 'border-line/20'].join(' ')}
        style={{ background: tint('raised'), boxShadow: lift ? LIFTED_SHADOW('26px 60px', 0.6) : undefined }}
      >
        {naming ? (
          <GroupNameField group={group} />
        ) : (
          <div className="flex items-start gap-[9px]">
            <span className="mt-1.5 block h-[7px] w-[7px] flex-none rounded-full" style={{ background: tagInk(hue) }} />
            <span className="line-clamp-2 min-w-0 flex-1 fs-13 font-semibold leading-[1.4]" title={group.name}>
              {group.name}
            </span>
            <Pill
              sessionKey={paused ? 'idle' : state.word}
              label={paused ? 'PAUSED' : crew && state.word === 'needs_input' ? parkedLabel(crew) : stateWord(state.word, 0)}
              colour={stateColor(paused ? 'idle' : state.word)}
              mode={statePills}
              gate={crew !== null && gateWaits(crew)}
              offline={false}
            />
          </div>
        )}
        {/* `Feature - Crew` 86a: the lead, and what it said last. */}
        {crew?.crew?.said && (
          <div className="-ml-[3px] mt-2 flex items-start gap-2">
            <span
              aria-hidden
              className="mt-0.5 grid h-3.5 w-3.5 flex-none place-items-center rounded-full border-[1.5px]"
              style={{
                background: `radial-gradient(circle at 50% 45%,${swatch('body-hi')},${swatch('body-lo')} 70%)`,
                borderColor: tagInk(hue, 0.85),
              }}
            >
              <span className="block h-[4.2px] w-[4.2px] rounded-full" style={{ background: tagInk(hue) }} />
            </span>
            <span className="line-clamp-2 min-w-0 fs-12 leading-[1.45] text-ink-600/85">{crew.crew.said}</span>
          </div>
        )}
        {!naming && !lift && !joining && (
          <div
            className={[
              'ml-4 mt-2.5 items-center font-mono fs-10.5 text-ink-900/85',
              menuSubject ? 'flex' : 'hidden group-hover/stack:flex',
            ].join(' ')}
          >
            <span className="min-w-0 flex-1 truncate">{crew?.crew ? crewHoverLine(crew.crew, true) : groupHoverLine(group.sessions, true)}</span>
            {!picking && (
              <Button variant="outline" size="bar-open" className="flex-none" onClick={() => (crew ? openCrewInside(group.id) : openGroup(group.id))}>
                Open
              </Button>
            )}
          </div>
        )}
      </div>
    </article>
  )
})

interface CrewCardText {
  title?: string
  meta?: string
  word?: string
  /** In place of the latest tool call. */
  line?: string
}

/** 86a draws five columns in 1392px. */
const COLUMN_MIN_PX = 264

/**
 * The inside of a crew on the desk (canvas `Feature - Crew` 86a, ON THE DESK ·
 * OPENED): the lead's card, then a column for each of its members, with the
 * ones that member started under it.
 */
function CrewColumns({
  crew,
  lead,
  planets,
  cardProps,
}: {
  crew: Crew | undefined
  lead: ScenePlanet | undefined
  planets: readonly ScenePlanet[]
  cardProps: { statePills: 'dot' | 'label'; compactBadge: boolean; thresholds: { warn: number; critical: number }; onSelect: (id: string) => void }
}) {
  const said = useOrbital((s) => (lead ? s.sessions[lead.session.id]?.crew?.said : undefined))
  const drawn = new Map(planets.map((p) => [p.session.id, p]))
  const columns: Array<{ head: Member; under: Member[] }> = []
  for (const m of crew ? crewTree(crew.members.filter((one) => drawn.has(one.session.id)), crew.leadId) : []) {
    if (m.depth === 1) columns.push({ head: m, under: [] })
    else columns.at(-1)!.under.push(m)
  }
  const label = 'font-mono fs-10 tracking-[0.14em] text-ink-900/70'
  const still = { unfolds: false, picked: false, joining: false, lift: null }
  return (
    <div data-desk-floor className="flex flex-col gap-3.5">
      <div className={label}>LEAD</div>
      {lead && (
        <div className="max-w-[460px]">
          <DeskCard planet={lead} {...cardProps} {...still} inCrew={{ line: said }} />
        </div>
      )}
      {crew && columns.length > 0 && (
        <>
          <div className={`${label} mt-1`}>MEMBERS</div>
          <div
            data-desk-floor
            className="grid gap-x-[18px] gap-y-2.5 overflow-x-auto pb-3"
            style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(${COLUMN_MIN_PX}px, ${2 * COLUMN_MIN_PX}px))` }}
          >
            {columns.map(({ head }, i) => {
              const assignment = assignmentOf(crew, head)
              const asks = head.session.pendingDecision
              return (
                <div key={head.session.id} className="row-start-1 grid min-w-0" style={{ gridColumn: i + 1 }}>
                  <DeskCard
                    planet={drawn.get(head.session.id)!}
                    {...cardProps}
                    {...still}
                    inCrew={{
                      title: assignment?.title ?? 'Nothing yet',
                      meta: `${head.label} · ${head.role.access === 'read' ? 'only reads' : head.place === 'own' ? 'own worktree' : 'shared folder'}`,
                      word: memberWord(head, assignment).word,
                      line: asks ? requestShort(asks) : undefined,
                    }}
                  />
                </div>
              )
            })}
            {columns.map(({ head, under }, i) =>
              under.length > 0 ? (
                <div key={head.session.id} className="row-start-2 flex min-w-0 flex-col gap-2.5 pl-6" style={{ gridColumn: i + 1 }}>
                  {under.map((m, at) => (
                    <UnderCard key={m.session.id} member={m} planet={drawn.get(m.session.id)!} crew={crew} last={at === under.length - 1} />
                  ))}
                </div>
              ) : null,
            )}
          </div>
        </>
      )}
    </div>
  )
}

/** 86a `.dkk`: a member another member started, hung on its column by a dashed line. */
function UnderCard({ member, planet, crew, last }: { member: Member; planet: ScenePlanet; crew: Crew; last: boolean }) {
  const word = memberWord(member, assignmentOf(crew, member))
  const key = sessionStateKey(planet.session)
  const hang = tagInk(planet.hue, 0.55)
  return (
    <article
      data-card={member.session.id}
      className="relative cursor-pointer rounded-[10px] px-3 py-2.5 text-ink-100"
      style={{
        background: CARD_GLASS,
        border: planet.selected ? `1.5px solid ${swatch('accent')}` : `1px solid ${swatch('line', 0.12)}`,
      }}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute -left-[13px] -top-[11px] block h-[30px] w-3 border-b border-l border-dashed"
        style={{ borderColor: hang }}
      />
      {!last && (
        <span aria-hidden className="pointer-events-none absolute -bottom-px -left-[13px] top-[19px] block border-l border-dashed" style={{ borderColor: hang }} />
      )}
      <div className="flex items-center gap-2 fs-12.5 font-semibold leading-[1.4]">
        <span className="min-w-0 flex-1 truncate" title={member.label}>{member.label}</span>
        <Pill sessionKey={key} label={word.word} colour={stateColor(key)} mode="label" gate={gateWaits(planet.session)} offline={planet.offline} />
      </div>
      <div className="mt-1 truncate font-mono fs-10.5 text-ink-900/75">{[planet.modelFamily ?? member.role.name, helpersLine(member)].filter(Boolean).join(' · ')}</div>
    </article>
  )
}

const DeskCard = memo(function DeskCard({
  planet,
  unfolds,
  statePills,
  compactBadge,
  thresholds,
  lift,
  picked,
  joining,
  onSelect,
  inCrew,
}: {
  planet: ScenePlanet
  /** Back from a hide (`useReturning`). */
  unfolds: boolean
  statePills: 'dot' | 'label'
  compactBadge: boolean
  thresholds: { warn: number; critical: number }
  lift: { x: number; y: number } | null
  /** ⇧-clicked, to be put in a group. */
  picked: boolean
  /** The card in hand would make a group with this one. */
  joining: boolean
  onSelect: (id: string) => void
  /** In a crew's columns: what its assignment says of it, where a session has its own. */
  inCrew?: CrewCardText
}) {
  const s = planet.session
  const key = sessionStateKey(s)
  const known = isKnownProvider(s.provider)
  const pill = statePill(s)
  // 41b: every live card wears a pill, WORKING and IDLE included — unlike a
  // planet, a card has no motion of its own to say it is working.
  // A lost login names what it needs (canvas 62b, 62d "ONE STATE IN FOUR PLACES").
  const loginNeed = s.loginWait && !s.limitWait ? loginWaitLabels(s.loginWait, null).deskPill : null
  const pillLabel =
    inCrew?.word ??
    loginNeed ??
    pill?.label ??
    (key === 'working' || key === 'idle' || key === 'setting_up' ? stateWord(key, 0) : null)
  // A worktree launch not started yet: the card says which step, or that it
  // did not start, where the latest tool call would be (canvas 66b).
  const setup = pendingSetup(s)
  const colour = stateColor(key)
  const tools = s.recentTools ?? []
  const last = tools.length ? tools[tools.length - 1] : null
  // An offline device's card holds its last state: the clock stops, and with
  // it the tool strip's drift (canvas 50h). A folded card needs no clock.
  const now = useNow(
    !planet.offline && !planet.deviceOff && (key === 'working' || key === 'waiting' || Boolean(planet.compactingSince)),
  )
  const recent = tools.filter((t) => now - t.at < STRIP_WINDOW_MS)
  const fill = planet.contextFill
  const ended = key === 'ended'
  const detached = useOrbital((st) => st.detachedIds.includes(s.id))
  // The open context menu is about this card (spec
  // 2026-10-24-session-context-menu-design).
  const menuSubject = useSessionMenuSubject('map') === s.id
  const openSubagent = useOrbital((st) => st.openSubagent)
  const failed = Boolean(s.lastCompactionFailed && fill)
  const showCompact =
    compactBadge && canAsk(s, 'compact') && fill?.level === 'critical' && !pill && !planet.compactingSince && !failed
  const compactSec = planet.compactingSince
    ? Math.max(0, Math.floor((now - planet.compactingSince) / 1000))
    : 0
  const needs = key === 'needs_input'
  const gitRef = setup
    ? setup.branch === null && setup.phase !== 'failed'
      ? 'naming branch…'
      : setupBranch(setup).text
    : s.git?.ref
  const { providerMark } = planet
  // With a provider's name the family leaves the line for the name (canvas 84b).
  const meta = inCrew?.meta ?? deskCardMeta(gitRef, providerMark === null ? planet.modelFamily : null, planet.deviceName)
  const title = inCrew?.title ?? s.title
  const cardRef = useRef<HTMLElement>(null)
  useFold(cardRef, planet.deviceOff || planet.leaving, unfolds)

  let border = `1px solid ${swatch('line', 0.12)}`
  let shadow = INSET_LIGHT
  if (needs) border = `1px solid color-mix(in oklch, ${stateColor('needs_input')} 30%, transparent)`
  if (picked) border = `1px solid ${swatch('ink-100', 0.7)}`
  if (joining) border = `1px solid ${swatch('line', 0.5)}`
  if (lift) {
    border = `1px solid ${LIFTED_BORDER}`
    shadow = LIFTED_SHADOW('26px 60px', 0.6)
  }
  if (planet.selected) {
    border = `1.5px solid ${swatch('accent')}`
    shadow = `inset 0 1px 0 ${swatch('highlight', 0.05)},0 0 0 3px ${swatch('accent', 0.16)},0 0 24px ${swatch('accent', 0.1)}`
  }

  return (
    <article
      ref={cardRef}
      data-card={s.id}
      className={[
        'relative shrink-0 cursor-pointer rounded-xl text-ink-100',
        lift
          ? 'z-30'
          : 'transition-[opacity,transform,box-shadow,border-color] duration-[240ms] ease-out',
      ].join(' ')}
      style={{
        background: lift ? CARD_LIFTED : CARD_GLASS,
        border,
        boxShadow: shadow,
        transform: lift ? `translate(${lift.x}px, ${lift.y - 6}px)` : undefined,
        opacity: (planet.muted ? 0.28 : ended ? 0.6 : 1) * (planet.offline ? OFFLINE_OPACITY : 1),
      }}
      onClick={(e) => {
        if ((e.target as Element).closest('button, input')) e.stopPropagation()
      }}
    >
      {/* The context menu's subject, held while the menu is open. A card has
          no hover look of its own to hold, so it borrows the Desk's one hover
          fill, the mat header's (41a); the canvas has yet to draw this cue. */}
      {menuSubject && !planet.selected && !lift && (
        <span aria-hidden className="pointer-events-none absolute inset-0 block rounded-xl bg-line/3.5" />
      )}
      {/* 41b: a hairline glint in the tag hue along the top edge marks a live
          session — working, waiting or asking. NEEDS INPUT adds its amber
          border on top of it. */}
      {(key === 'working' || key === 'waiting' || needs) && (
        <span
          aria-hidden
          className="pointer-events-none absolute left-3.5 right-3.5 top-[-1px] block h-px"
          style={{
            background: `linear-gradient(90deg,transparent,${tagInk(planet.hue, 0.85)},transparent)`,
          }}
        />
      )}

      {ended ? (
        <div className="flex items-center gap-[9px] px-3.5 py-[9px]">
          <span className="block h-[7px] w-[7px] flex-none rounded-full border-[1.5px] border-ink-900/55" />
          <span
            className="min-w-0 flex-1 truncate fs-12.5 font-semibold text-ink-400/85"
            title={s.title}
          >
            {s.title}
          </span>
          <span className="flex-none font-mono fs-9.5 tracking-[0.12em] text-ink-900/60">
            {planet.leaving ? 'ENDED' : 'PINNED · ENDED'}
          </span>
        </div>
      ) : (
        <div className="flex flex-col gap-[9px] px-[15px] pb-3.5 pt-[13px]">
          {/* A column is narrow: there the title has its line whole, and the pill goes under it (86a `.dkc`). */}
          <div className={`flex items-start gap-[9px] ${inCrew?.title ? 'flex-wrap gap-y-1.5' : ''}`}>
            <span
              className="mt-1.5 block h-[7px] w-[7px] flex-none rounded-full"
              style={{ background: tagInk(planet.hue) }}
            />
            <span
              className={`${inCrew?.title ? 'basis-[calc(100%-16px)]' : ''} line-clamp-2 min-w-0 flex-1 fs-13.5 font-semibold leading-[1.38] tracking-[-0.005em] [text-wrap:pretty]`}
              title={title}
            >
              {title}
            </span>
            <div className={`flex flex-none items-center gap-1.5 pt-px ${inCrew?.title ? 'ml-4' : ''}`}>
              {detached && <DetachedBadge />}
              {pillLabel && (
                <Pill
                  sessionKey={key}
                  label={pillLabel}
                  colour={colour}
                  mode={statePills}
                  gate={gateWaits(s)}
                  offline={planet.offline}
                />
              )}
            </div>
          </div>

          {(meta || providerMark || planet.dated || planet.progressFigure) && (
            <div className={['-mt-1 flex pl-4 font-mono fs-10.5', planet.progressFigure ? '' : 'gap-3'].join(' ')}>
              <span
                className={[
                  'min-w-0 flex-1 text-ink-900/60',
                  planet.progressFigure ? 'overflow-hidden whitespace-nowrap' : 'truncate',
                ].join(' ')}
              >
                {providerMark ? (
                  <span className="flex min-w-0">
                    {meta && (
                      <>
                        <span className="min-w-0 truncate">{meta}</span>
                        <span className="flex-none whitespace-pre"> · </span>
                      </>
                    )}
                    <ProviderLine name={providerMark} dot={false}>
                      {planet.dated ? <WithAge text={planet.modelFamily} machine={s.machine} /> : planet.modelFamily}
                    </ProviderLine>
                  </span>
                ) : planet.dated ? (
                  <WithAge text={meta} machine={s.machine} />
                ) : (
                  meta
                )}
              </span>
              {/* 67e: the progress list's figure ends the row, never cut: it
                  sits over the row's end, and the meta text fades out under
                  it into the card's own colour. */}
              {planet.progressFigure && (
                <span
                  data-progress-figure
                  className="relative -ml-6 flex-none pl-6 text-ink-500/78"
                  style={{ background: `linear-gradient(90deg,transparent,${lift ? CARD_LIFTED_FADE : CARD_FADE} 10px)` }}
                >
                  {planet.progressFigure}
                </span>
              )}
            </div>
          )}

          <div className="relative h-[calc(1rem*var(--text-scale,1))] font-mono fs-11">
            {setup ? (
              <span className="absolute inset-0 flex gap-[7px] overflow-hidden whitespace-nowrap">
                <span className="font-medium text-ink-100">{setupToolLine(setup).name}</span>
                <span className="min-w-0 truncate text-ink-900/70">{setupToolLine(setup).arg}</span>
              </span>
            ) : inCrew?.line ? (
              <span className="absolute inset-0 truncate text-ink-900/75">{inCrew.line}</span>
            ) : last ? (
              <span
                key={last.at}
                className="desk-activity absolute inset-0 flex gap-[7px] overflow-hidden whitespace-nowrap"
              >
                <span className="font-medium text-ink-100">{toolWord(last.name, last.kind && { kind: last.kind })}</span>
                <span className="min-w-0 truncate text-ink-900/70">{last.summary}</span>
              </span>
            ) : (
              <span className="text-ink-900/45">—</span>
            )}
          </div>

          <div className="relative h-3.5 overflow-hidden border-b border-line/10">
            {recent.map((t) => {
              const x = 1 - (now - t.at) / STRIP_WINDOW_MS
              return (
                <i
                  key={t.at + t.name}
                  className="absolute bottom-px box-border block transition-[left,opacity] duration-1000 ease-linear"
                  style={{
                    ...TICK[TICK_OF_KIND[recentToolKind(t)] ?? 'read'],
                    left: `${(x * 97 + 1).toFixed(2)}%`,
                    opacity: 0.25 + 0.75 * x,
                  }}
                />
              )
            })}
          </div>

          {planet.subagents.length > 0 && (
            <div className="-mx-1.5 flex flex-col">
              {planet.subagents.map((sub) => (
                <SubagentRow key={sub.id} sub={sub} onOpen={() => (leadOfMember(s.id) ? onSelect(s.id) : void openSubagent(s.id, sub))} />
              ))}
            </div>
          )}

          {/* 62b: the lost login is answered on the card, as a question is;
              a limit wait wins, as it does on the pill. An agent this Orbital
              does not know is answered nothing (canvas 84g). */}
          {known && s.loginWait && !s.limitWait && !s.pendingDecision && s.source !== 'terminal' && (
            <LoginCardBlock session={s} offline={planet.offline} />
          )}

          {/* A member's request is answered at its lead (canvas `Feature - Crew` 86c). */}
          {known && needs && s.pendingDecision && !inCrew && (
            <DecisionBlock
              sessionId={s.id}
              decision={s.pendingDecision}
              readOnly={isReadOnly(s)}
              onSelect={onSelect}
            />
          )}

          {(fill || planet.compactingSince || failed) && (
            <div className="flex flex-col gap-[7px] pt-0.5">
              {fill && (
                <div className="relative h-[3px] rounded-sm bg-line/10">
                  <span
                    className="absolute inset-y-0 left-0 block rounded-sm transition-[width] duration-700"
                    style={{
                      width: `${Math.round(fill.fraction * 100)}%`,
                      background: planet.compactingSince
                        ? swatch('ink-700', 0.25)
                        : oklchCss(contextLevelOklch(fill.level)),
                    }}
                  />
                  <span
                    title="Warn threshold"
                    className="absolute top-[-2px] block h-[7px] w-px bg-ink-400/30"
                    style={{ left: `${thresholds.warn}%` }}
                  />
                  <span
                    title="Critical threshold"
                    className="absolute top-[-2px] block h-[7px] w-px bg-ink-400/45"
                    style={{ left: `${thresholds.critical}%` }}
                  />
                </div>
              )}
              {((planet.compactingSince && compactSec >= 3) || showCompact || failed) && (
                <div className="flex justify-end">
                  {planet.compactingSince && compactSec >= 3 && (
                    <Badge>
                      COMPACTING {Math.floor(compactSec / 60)}:
                      {String(compactSec % 60).padStart(2, '0')}
                    </Badge>
                  )}
                  {showCompact && (
                    <Badge tone="critical" onClick={() => compactSession(s.id)}>
                      {Math.round((fill?.fraction ?? 0) * 100)}% · /compact
                    </Badge>
                  )}
                  {failed && (
                    <Badge
                      tone="failed"
                      onClick={() => {
                        useCompactionUi.getState().setReveal(s.id)
                        onSelect(s.id)
                      }}
                    >
                      COMPACT FAILED · {Math.round((fill?.fraction ?? 0) * 100)}%
                    </Badge>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </article>
  )
})

/**
 * Folds a card away when its device chip goes off or it leaves the map, and
 * back out when it comes on (canvas 50h: 240 ms; 87g for a hidden one), mats
 * keeping their place. `unfolds`, read on mount: a session back from a hide
 * folds out too. Measured, because
 * a height cannot transition to or from `auto`; it runs on the Web
 * Animations API, and where there is none (jsdom) or motion is reduced the
 * card simply goes or comes. Folded, it is `display: none`.
 */
function useFold(ref: React.RefObject<HTMLElement | null>, folded: boolean, unfolds: boolean) {
  const mounted = useRef(false)
  const [opensOnMount] = useState(unfolds)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    if (!mounted.current) {
      mounted.current = true
      el.style.display = folded ? 'none' : ''
      if (folded || !opensOnMount) return
    }
    el.style.display = ''
    if (typeof el.animate !== 'function' || prefersReducedMotion()) {
      el.style.display = folded ? 'none' : ''
      return
    }
    const open = { height: `${el.offsetHeight}px`, opacity: getComputedStyle(el).opacity, marginBottom: '0px' }
    const shut = { height: '0px', opacity: '0', marginBottom: `-${CARD_GAP_PX}px` }
    el.style.overflow = 'hidden'
    const animation = el.animate(folded ? [open, shut] : [shut, open], {
      duration: CARD_FOLD_MS,
      easing: 'ease-out',
    })
    const settle = () => {
      el.style.overflow = ''
      el.style.display = folded ? 'none' : ''
    }
    animation.onfinish = settle
    return () => {
      animation.onfinish = null
      animation.cancel()
      settle()
    }
  }, [ref, folded, opensOnMount])
}

/** The state pill (41b): a hairline chip in the state's colour; in dot mode only the dot, the word slides out on hover. */
function Pill({
  sessionKey,
  label,
  colour,
  mode,
  gate,
  offline,
}: {
  sessionKey: SessionStateKey
  label: string
  colour: string
  mode: 'dot' | 'label'
  gate: boolean
  /** The device is offline: the dot holds steady, nothing breathes or pulses. */
  offline: boolean
}) {
  const borderColour = `color-mix(in oklch, ${colour} 40%, transparent)`
  // WORKING and IDLE have no dot on the map's surfaces; on a card they get a
  // steady one (41b: solid for working, hollow for idle) — nothing pulses.
  const dotFor = (surface: 'label' | 'dot') => {
    const d = stillDot(stateDot(sessionKey, surface, gate), offline)
    if (d.shape !== 'none' || (sessionKey !== 'working' && sessionKey !== 'idle' && sessionKey !== 'setting_up')) return d
    return {
      // 66b `CARD_ST.prep`: half filled.
      shape: sessionKey === 'working' ? ('solid' as const) : sessionKey === 'setting_up' ? ('half' as const) : ('hollow' as const),
      motion: 'steady' as const,
    }
  }
  const chip =
    'flex h-fit min-h-[18px] box-border items-center gap-1.5 whitespace-nowrap rounded-full border font-mono fs-9.5 tracking-[0.12em]'
  if (mode === 'label')
    return (
      <span className={`${chip} pl-1.5 pr-2`} style={{ color: colour, borderColor: borderColour }}>
        <StateDot dot={dotFor('label')} color={colour} solidPx={7} hollowPx={7} />
        {label}
      </span>
    )
  return (
    <span className="relative block h-[18px] w-[19px] flex-none">
      <span
        title={label}
        className={`${chip} absolute right-0 top-0 max-w-[19px] overflow-hidden border-transparent px-[5px] transition-[max-width,padding,border-color,background-color] duration-200 hover:max-w-[240px] hover:border-[var(--pill-bd)] hover:bg-panel-solid hover:pl-[5px] hover:pr-2`}
        style={{ color: colour, '--pill-bd': borderColour } as CSSProperties}
      >
        <StateDot dot={dotFor('dot')} color={colour} solidPx={7} hollowPx={7} />
        {label}
      </span>
    </span>
  )
}

function DetachedBadge() {
  return (
    <span
      title="Open in its own window"
      className="relative block h-[18px] w-[18px] rounded-[5px] border border-line/20 text-ink-500/75"
    >
      <span className="absolute left-[3px] top-[5px] box-border block h-1.5 w-[7px] rounded-[1.5px] border border-current opacity-55" />
      <span className="absolute left-1.5 top-[3px] box-border block h-1.5 w-[7px] rounded-[1.5px] border border-current bg-panel-solid" />
    </span>
  )
}

/** A subagent row (41b WAITING): running is a solid ink dot, finished hollow, inert dashed and not openable. */
function SubagentRow({ sub, onOpen }: { sub: Subagent; onOpen: () => void }) {
  const openable = Boolean(sub.toolUseId)
  const live = sub.state !== 'ended'
  const dot: CSSProperties = !openable
    ? { border: `1px dashed ${swatch('ink-900', 0.4)}` }
    : live
      ? { background: swatch('ink-100', 0.85) }
      : { border: `1px solid ${swatch('ink-900', 0.55)}` }
  return (
    <button
      type="button"
      disabled={!openable}
      onClick={onOpen}
      aria-label={`Open subagent transcript: ${sub.name}`}
      className="flex items-center gap-[9px] rounded-md px-1.5 py-1 text-left font-mono fs-11 enabled:hover:bg-line/6 disabled:cursor-default"
    >
      <span className="box-border block h-1.5 w-1.5 flex-none rounded-full" style={dot} />
      <span
        className="min-w-0 flex-1 truncate"
        style={{
          color: !openable
            ? swatch('ink-900', 0.45)
            : live
              ? swatch('ink-100', 0.9)
              : swatch('ink-900', 0.6),
        }}
      >
        {sub.name}
      </span>
      <span className="fs-9.5 tracking-[0.1em] text-ink-900/55">
        {!openable ? 'INERT' : live ? 'RUNNING ›' : 'DONE ›'}
      </span>
    </button>
  )
}

/** The argument a permission ask is about, when it has one short enough for a line: a command or a path. */
function decisionDetail(decision: PendingDecision): string | null {
  if (decision.kind !== 'permission') return null
  const { command, file_path: filePath } = decision.input
  return typeof command === 'string' ? command : typeof filePath === 'string' ? filePath : null
}

/** NEEDS INPUT on the card (41b), the Question Card's block: kind tag, the ask, and its answers as system chips. */
function DecisionBlock({
  sessionId,
  decision,
  readOnly,
  onSelect,
}: {
  sessionId: string
  decision: PendingDecision
  readOnly: boolean
  onSelect: (id: string) => void
}) {
  const resolveDecision = useOrbital((st) => st.resolveDecision)
  const answerQuestion = useOrbital((st) => st.answerQuestion)
  const questions = decision.kind === 'question' ? decision.input.questions : []
  const single = questions.length === 1 && !questions[0].multiSelect ? questions[0] : null
  // Canvas 9g: with the review on, a click records a draft and opens the
  // panel on the review; nothing is sent from the map. Off, it sends as
  // before (spec 2026-10-21-question-card-go-back-design § The Desk map's
  // quick answer).
  const review = useOrbital((st) => reviewBeforeSend(st.settings))
  const draft = useOrbital((st) =>
    review && single && !st.decisionAnswers[decision.id]
      ? st.decisionDrafts[decision.id]?.[single.question]
      : undefined,
  )
  const panelOpen = useOrbital((st) => st.ui.selectedId === sessionId)

  function pickOption(question: string, label: string) {
    if (!review) {
      answerQuestion(sessionId, question, label)
      return
    }
    // The chosen chip again only opens the panel; a different one replaces the draft.
    if (label !== draft) answerQuestion(sessionId, question, label)
    onSelect(sessionId)
  }
  const kind =
    decision.kind === 'question'
      ? questions.length > 1
        ? `QUESTIONS · ${questions.length}`
        : 'QUESTION'
      : decision.kind.toUpperCase()
  const agent = useOrbital((st) => (st.sessions[sessionId] ? sessionProviderName(st.sessions[sessionId]) : undefined))
  const text = useOrbital((st) =>
    decision.kind === 'question'
      ? questions[0]?.question
      : asksToLeaveSandbox(decision)
        ? crossingHeadline(decision, { brief: true, agent, titleOf: (id) => st.sessions[id]?.title })
        : decisionHeadline(decision, agent),
  )
  const sandbox = asksToLeaveSandbox(decision)
  const detail = sandbox ? askedForInBrief(decision) : decisionDetail(decision)
  return (
    <div className="flex flex-col gap-[9px] rounded-[10px] border border-line/16 bg-[linear-gradient(180deg,color-mix(in_oklab,_var(--color-panel)_72%,_transparent),color-mix(in_oklab,_var(--color-space)_82%,_transparent))] px-3 pb-3 pt-[11px]">
      <div className="flex items-center gap-2">
        <span
          className="rounded px-[7px] py-0.5 font-mono fs-9.5 tracking-[0.14em] text-warning-soft"
          style={{
            border: `1px solid color-mix(in oklch, ${stateColor('needs_input')} 35%, transparent)`,
            background: `color-mix(in oklch, ${stateColor('needs_input')} 10%, transparent)`,
          }}
        >
          {kind}
        </span>
        {readOnly && (
          <span className="font-mono fs-9.5 tracking-[0.12em] text-ink-900/60">
            TERMINAL SESSION
          </span>
        )}
      </div>
      {text && (
        <div className="fs-12.5 leading-[1.5] text-ink-100/94 [text-wrap:pretty]">
          {text}
        </div>
      )}
      {detail && (
        <div className="truncate rounded-md border border-line/8 bg-space/60 px-[9px] py-1.5 font-mono fs-10.5 text-ink-400/85">
          {detail}
        </div>
      )}
      {readOnly ? (
        <div className="font-mono fs-10.5 text-ink-900/65">
          Answer it in the terminal.
        </div>
      ) : decision.kind === 'view' ? (
        // A waiting view is answered in the view: the chip opens the session to it.
        <div className="flex gap-1.5">
          <ChipButton primary onClick={() => onSelect(sessionId)}>
            Open
          </ChipButton>
        </div>
      ) : decision.kind !== 'question' ? (
        <div className="flex gap-1.5">
          <ChipButton primary onClick={() => resolveDecision(sessionId, { approved: true })}>
            {decision.kind === 'plan' ? 'Approve' : 'Allow'}
          </ChipButton>
          <ChipButton onClick={() => (sandbox ? denyAsk(sessionId) : resolveDecision(sessionId, { approved: false }))}>
            Deny
          </ChipButton>
        </div>
      ) : single ? (
        <div className="flex flex-col gap-[5px]">
          {single.options.map((o, i) => {
            const chosen = draft === o.label
            return (
              <button
                key={o.label}
                type="button"
                aria-pressed={review ? chosen : undefined}
                onClick={() => pickOption(single.question, o.label)}
                className={[
                  'flex items-center gap-[9px] rounded-[7px] border px-[9px] py-1.5 text-left fs-12 transition-colors',
                  // 9g: the chosen chip takes the row's chosen state — ✓ and the accent fill.
                  chosen
                    ? 'border-accent/35 bg-accent/12 font-semibold text-ink-100'
                    : 'border-line/14 font-medium text-ink-400/90 hover:border-line/30 hover:bg-line/14 hover:text-ink-100',
                ].join(' ')}
              >
                <span
                  className={[
                    'font-mono fs-10',
                    chosen ? 'text-accent' : 'text-ink-900/55',
                  ].join(' ')}
                >
                  {chosen ? '✓' : i + 1}
                </span>
                {o.label}
              </button>
            )
          })}
          {draft !== undefined && (
            // 9g: one mono line says the answer is a draft; the pill stays NEEDS INPUT.
            <div className="font-mono fs-10.5 text-ink-900/65">
              {panelOpen ? 'draft · not sent · review in the panel →' : 'draft · not sent · open to send'}
            </div>
          )}
        </div>
      ) : (
        <div className="flex gap-1.5">
          <ChipButton primary onClick={() => onSelect(sessionId)}>
            Answer
          </ChipButton>
        </div>
      )}
    </div>
  )
}

/** The system chip as a button (41b): resting for Deny and options, active for Allow / Approve / Answer. */
function ChipButton({
  children,
  onClick,
  primary,
}: {
  children: React.ReactNode
  onClick: () => void
  primary?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={[
        'rounded-[7px] border px-3.5 py-1.5 fs-12 font-semibold transition-colors hover:border-line/30 hover:bg-line/14 hover:text-ink-100',
        primary
          ? 'border-line/30 bg-line/14 text-ink-100'
          : 'border-line/14 text-ink-400/85',
      ].join(' ')}
    >
      {children}
    </button>
  )
}

/** The context row's badge (41b): neutral, the critical /compact chip, or COMPACT FAILED. */
function Badge({
  children,
  tone,
  onClick,
}: {
  children: React.ReactNode
  tone?: 'critical' | 'failed'
  onClick?: () => void
}) {
  const style: CSSProperties =
    tone === 'critical'
      ? {
          borderColor: oklchCss(CONTEXT_CRITICAL_OKLCH, 0.45),
          background: oklchCss(CONTEXT_CRITICAL_OKLCH, 0.1),
          // The number in ink beside the red, as the detail panel's critical
          // read-out (`Feature - Colour themes` 1b, flag 2).
          color: swatch('ink-100'),
        }
      : tone === 'failed'
        ? {
            borderColor: swatch('ink-100', 0.45),
            background: swatch('ink-100', 0.06),
            color: swatch('ink-100'),
          }
        : { borderColor: swatch('line', 0.14), color: swatch('ink-900', 0.6) }
  const className = 'rounded-[5px] border px-[7px] py-0.5 font-mono fs-9.5 tracking-[0.1em]'
  return onClick ? (
    <button type="button" onClick={onClick} className={className} style={style}>
      {children}
    </button>
  ) : (
    <span className={className} style={style}>
      {children}
    </span>
  )
}

type DrawerState = 'resting' | 'eligible' | 'armed' | 'refused'

const DRAWER_GLASS = `linear-gradient(180deg,${swatch('raised', 0.72)},${swatch('panel', 0.78)})`
const DRAWER_SHADOW = `0 12px 30px ${swatch('shadow', 0.4)}`

/** 41e: resting, eligible (a card is being dragged), armed (over the drawer), refused (a terminal session). */
const DRAWER: Record<
  DrawerState,
  { sub: string; subInk: string; border: string; bg: string; shadow: string; glyph: string }
> = {
  resting: {
    sub: 'click to browse',
    subInk: swatch('ink-900', 0.6),
    border: `1px solid ${swatch('line', 0.16)}`,
    bg: DRAWER_GLASS,
    shadow: DRAWER_SHADOW,
    glyph: swatch('ink-500', 0.7),
  },
  eligible: {
    sub: 'drop here to end the session',
    subInk: swatch('ink-400', 0.85),
    border: `1px dashed ${swatch('line', 0.42)}`,
    bg: DRAWER_GLASS,
    shadow: DRAWER_SHADOW,
    glyph: swatch('ink-400', 0.85),
  },
  armed: {
    sub: 'release to end',
    subInk: swatch('ink-100'),
    border: `1px solid ${swatch('ink-100', 0.55)}`,
    // Lit glass: the drawer's surfaces with line mixed in (no token sits
    // near the lit sRGB on its own).
    bg: `linear-gradient(180deg,color-mix(in oklab,${swatch('line')} 17%,${swatch('raised')}),color-mix(in oklab,${swatch('line')} 10%,${swatch('panel')}))`,
    shadow: `0 0 0 4px ${swatch('line', 0.07)},${DRAWER_SHADOW}`,
    glyph: swatch('ink-100'),
  },
  refused: {
    sub: "can't end a terminal session",
    subInk: swatch('ink-900', 0.6),
    border: `1px solid ${swatch('line', 0.14)}`,
    bg: `linear-gradient(180deg,${swatch('raised')},${swatch('panel')})`,
    shadow: DRAWER_SHADOW,
    glyph: swatch('ink-900', 0.6),
  },
}

function HistoryDrawer({
  ref,
  state,
  count,
  left,
  onClick,
}: {
  ref: React.Ref<HTMLButtonElement>
  state: DrawerState
  count: number
  left: number
  onClick: () => void
}) {
  const d = DRAWER[state]
  return (
    <button
      ref={ref}
      type="button"
      data-overlay="history-drawer"
      onClick={onClick}
      className="absolute bottom-6 z-[7] box-border flex w-[300px] items-center gap-3 rounded-xl px-3.5 py-[11px] text-left backdrop-blur-[16px] transition-[left,border-color,background,box-shadow] duration-200"
      style={{ left, background: d.bg, border: d.border, boxShadow: d.shadow }}
    >
      <span
        className="relative box-border block h-3.5 w-[18px] flex-none rounded-[3px]"
        style={{ border: `1.2px solid ${d.glyph}` }}
      >
        <span
          className="absolute left-[3px] right-[3px] top-1 block h-[1.2px]"
          style={{ background: d.glyph }}
        />
        {state === 'refused' && (
          <span
            className="absolute left-[-4px] top-[5px] block h-[1.2px] w-6 -rotate-[35deg]"
            style={{ background: d.glyph }}
          />
        )}
      </span>
      <span className="flex min-w-0 flex-col gap-[3px] font-mono fs-10.5">
        <span className="tracking-[0.14em] text-ink-100">
          HISTORY · {count} session{count === 1 ? '' : 's'}
        </span>
        <span style={{ color: d.subInk }}>{d.sub}</span>
      </span>
    </button>
  )
}
