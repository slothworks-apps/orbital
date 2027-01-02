import { HoustonButton } from './houston/HoustonButton'
import { swatch } from '../lib/palette'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, ReactNode, Ref } from 'react'
import { useShallow } from 'zustand/react/shallow'
import {
  SIDEBAR_DEFAULT_PX,
  clampSidebarWidth,
  parseSidebarWidth,
  useOrbital,
  historyPageOffset,
  visibleSessions,
} from '../store/store'
import { api } from '../lib/api'
import { shortcutLabel } from '../lib/keymap'
import { useCommand } from '../lib/commands'
import { activeRows, partitionSessions } from '../lib/sidebarOrder'
import { groupState, type SessionGroup } from '../lib/galaxies'
import { clickPicks, toggleFold, unfoldGroup, useGalaxyUi } from '../store/galaxies'
import { useStanding } from '../store/standing'
import { StandingRows } from './standing/StandingRows'
import { GroupNameField, useGroups } from './GroupLayer'
import { reportError } from '../lib/errors'
import { hasDesktopBridge } from '../lib/desktop'
import { deliveryDetail, type SessionDelivery } from '@orbital/shared/delivery'
import { FloatingTooltip } from '../ui/Tooltip'
import { TopGlint } from '../ui/TopGlint'
import { useWindowBand } from '../lib/windowChrome'
import { useWindowFocused } from '../lib/useWindowFocused'
import { useViewportWidth } from '../lib/useViewportWidth'
import { awaitedCount, awaitedWork, doneLabel, gateWaits, isReadOnly, sessionStateKey, shownStatus, tagColor } from '../lib/types'
import { compactingLabelOpacity, compactingOf } from '../lib/compaction'
import { useAsOfNow } from '../lib/asOfClock'
import { useNow } from '../lib/useNow'
import { OFFLINE_STATE_INK, stateColor, stateDot, stateWord, stillDot } from '../lib/stateStyle'
import { StateDot } from '../ui/StateDot'
import type { ApiSession, SessionSource, Tag } from '../lib/types'
import { Panel } from '../ui/Panel'
import { Chip } from '../ui/Chip'
import { TagFilterRow } from './TagFilterRow'
import { Select } from '../ui/Select'
import { Logo } from '../ui/Logo'
import { PinButton } from '../ui/PinButton'
import { CollapseGlyph, DetachGlyph, StatsGlyph } from '../ui/UtilityButton'
import { STATS_PATH } from '../stats/route'
import { LIMITS_PATH } from '../limits/route'
import { LimitsGlyph } from '../ui/LimitsGlyph'
import { limitWaitShort } from '../lib/limits'
import { loginWaitLabels } from '../lib/profileLogin'
import { ClaudeDirMark, useClaudeDirMark } from '../ui/ClaudeDirMark'
import { useProviderMark } from '../store/useProviders'
import { ProviderLine } from '../ui/ProviderMark'
import { sessionViewTransitionName } from '../lib/viewTransition'
import { crewEnabled, crewState, leadsCrew } from '../lib/crew'
import { formatElapsed, timeAgo, shortenPath } from '../lib/format'
import { KindGlyph } from '../ui/KindGlyph'
import { useSessionMenu, useSessionMenuSubject } from './SessionContextMenu'
import {
  asOfLabel, chipsOfKey, deviceChipsKey, devicesOn, localClaudeDirId, machineOffline, namesShown,
  showDeviceRow, toggleDevice,
} from '../lib/devices'
import { hidesByDevice, offlineHides, type DeviceHides } from '../lib/offlineHides'
import { showDevice } from '../store/offlineHides'
import { plural } from './harness/templates'
import type { DeviceChip } from '../lib/devices'

/** How many sessions `loadMore` asks for per infinite-scroll page. */
const PAGE_SIZE = 20

const SEARCH_INPUT_ID = 'sidebar-search'

/** A stable empty list, so the hidden-devices selector does not return a new one each read. */
const NONE_HIDDEN: string[] = []

/**
 * Minimal shape `Sidebar` needs from an `IntersectionObserver` — lets tests
 * inject a fake, since jsdom has no real IO implementation.
 */
export interface ObserverLike {
  observe(el: Element): void
  disconnect(): void
}

export type ObserverFactory = (callback: IntersectionObserverCallback) => ObserverLike

/** Real `IntersectionObserver`, used outside tests. */
export const defaultObserverFactory: ObserverFactory = (callback) =>
  new IntersectionObserver(callback, { rootMargin: '200px' })

export interface SidebarProps {
  /** Injectable IntersectionObserver factory; defaults to the real thing. */
  observerFactory?: ObserverFactory
  /** False leaves both Settings buttons out: the website's demo has no Settings behind them. */
  showSettings?: boolean
}

/**
 * The origin filter's vocabulary (canvas 3a). The menu spells out what the
 * option means; the trigger keeps the short form, because it sits inside a
 * heading that is already carrying a word and a number.
 */
const originOptions: Array<{ value: 'all' | SessionSource; label: string; short: string }> = [
  { value: 'all', label: 'all sessions', short: 'all' },
  { value: 'web', label: 'started in orbital', short: 'in orbital' },
  { value: 'terminal', label: 'other terminals · read-only', short: 'read-only' },
]

/** Canvas 3b: neutral, hue-free, no icon — hue on a row belongs to the tag. */
function ReadOnlyBadge() {
  return (
    <span
      title="Attached from an external terminal · read-only in Orbital"
      className="shrink-0 rounded border border-line/18 bg-line/4 px-[5px] py-px font-mono fs-9 tracking-[0.1em] text-ink-900/75"
    >
      read-only
    </span>
  )
}

/** A crew is one row, its lead's: a press opens the lead's panel (canvas `Feature - Crew` 86e, FROM THE LIST). */
function CrewMark() {
  return <span className="shrink-0 font-mono fs-9.5 tracking-[0.08em] text-ink-900/75">CREW</span>
}

/** First tag's hue drives a row's dot color, matching the map (canvas 1a). */
function rowHue(session: ApiSession, tags: Tag[]): number | undefined {
  for (const id of session.tagIds) {
    const tag = tags.find((t) => t.id === id)
    if (tag) return tag.hue
  }
  return tags.find((t) => t.is_default === 1)?.hue
}

/**
 * Row lead dot: a solid, glowing tag-hue disc while the session works or
 * waits for input; a hollow hue ring while it sits idle, dimmer once it has
 * ended — so the collapsed rail tells busy from quiet at a glance. Fill alone
 * carries that: the disc does not blink, a blink beside the map distracts.
 * The export draws list dots at 7px and the collapsed rail's at 8px.
 */
function RowDot({
  hue,
  status,
  size = 7,
  offline = false,
}: {
  hue: number | undefined
  status: ApiSession['status']
  size?: 7 | 8
  /** Its device is offline: what it last said is not live, so the busy disc loses its glow (canvas 50e `live = WORKING && !off`). */
  offline?: boolean
}) {
  const color = hue !== undefined ? tagColor(hue) : swatch('ink-900', 0.6)
  const box = { width: `${size}px`, height: `${size}px` }
  if (status === 'idle' || status === 'ended') {
    return (
      <span
        aria-hidden
        className="shrink-0 rounded-full border"
        style={{ ...box, borderColor: color, opacity: status === 'ended' ? 0.6 : 0.9 }}
      />
    )
  }
  return (
    <span
      aria-hidden
      className="shrink-0 rounded-full"
      style={{ ...box, background: color, boxShadow: offline ? 'none' : `0 0 8px ${color}` }}
    />
  )
}

/**
 * 28×28 square icon button used by the sidebar's collapse/expand toggles —
 * the export gives these their own chrome (7px radius, .14 hairline) rather
 * than any of `Button`'s variants. The export's » and « are text; they are
 * drawn here (`CollapseGlyph`), as a font set them off centre (issue #187).
 */
/**
 * The settings affordance's glyph in canvas 1a: a dashed accent ring — an
 * orbit, not a gear. It appears twice at two sizes, 9px in the expanded
 * footer's pill and 12px in the collapsed rail's icon button.
 *
 * `block` is load-bearing: a bare `<span>` is an inline box and ignores
 * width/height (see `web/CLAUDE.md`).
 */
function SettingsRing({ size }: { size: 9 | 12 }) {
  return (
    <span
      aria-hidden
      className={[
        'block shrink-0 rounded-full border-[1.5px] border-dashed border-accent',
        size === 9 ? 'h-[9px] w-[9px]' : 'h-3 w-3',
      ].join(' ')}
    />
  )
}

/**
 * The app-level way into `/stats` (canvas `Feature - Header gauges` 11d).
 *
 * It belongs in the footer because the footer already IS the app-level strip
 * — a session count and the only global button — and stats is the second
 * app-level destination. Icon only: the pair then reads as utilities, and the
 * word SETTINGS keeps its weight.
 *
 * A real `<a>` to a real path, like every other stats link (`stats/route.ts`).
 * There is deliberately no active state: `/stats` replaces the whole app
 * (`main.tsx` branches before `App`), so this sidebar is never on screen
 * while that route is current.
 */
function StatsLink({ size }: { size: 'footer' | 'rail' }) {
  const label = 'Stats — all sessions'
  return (
    <a
      href={STATS_PATH}
      aria-label={label}
      title={`${label} · ${shortcutLabel('global.stats')}`}
      className={[
        'grid shrink-0 place-items-center bg-line/5 no-underline',
        'text-ink-500/80 transition-colors duration-[180ms] hover:text-ink-100',
        // 11d draws the footer icon at the settings pill's own height and
        // chrome; both pin that height with the same class so their edges
        // line up — the pill's padding alone leaves it a pixel taller than
        // the icon. The rail's is the rail settings button, glyph and all.
        size === 'footer'
          ? 'h-6 w-[26px] rounded-[7px] border border-line/14 hover:border-line/30 hover:bg-line/12'
          : 'h-[30px] w-[30px] rounded-lg border border-line/14 hover:bg-line/13',
      ].join(' ')}
    >
      <StatsGlyph size={size === 'footer' ? 'footer' : 'header'} />
    </a>
  )
}

/**
 * The way into `/limits` (canvas `Feature - Plan limits` 31e-a): stats ·
 * limits · SETTINGS, in the stats link's own shell. The ring is drawn ¾ full
 * in neutral ink and never changes — no colour, no fill level, no dot — so
 * it cannot turn into a badge.
 */
function LimitsLink({ size }: { size: 'footer' | 'rail' }) {
  const label = 'Limits — plan usage'
  return (
    <a
      href={LIMITS_PATH}
      aria-label={label}
      title={label}
      className={[
        'grid shrink-0 place-items-center bg-line/5 no-underline',
        'text-ink-500/80 transition-colors duration-[180ms] hover:text-ink-100',
        size === 'footer'
          ? 'h-6 w-[26px] rounded-[7px] border border-line/14 hover:border-line/30 hover:bg-line/12'
          : 'h-[30px] w-[30px] rounded-lg border border-line/14 hover:bg-line/13',
      ].join(' ')}
    >
      <LimitsGlyph size={size} />
    </a>
  )
}

function IconButton({
  label,
  title,
  glyph,
  onClick,
}: {
  label: string
  /** Hover title, when it says more than the label — the shortcut, say. */
  title?: string
  glyph: ReactNode
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={title}
      onClick={onClick}
      className="grid h-7 w-7 shrink-0 place-items-center rounded-[7px] border border-line/14 text-ink-500/70 transition-colors hover:bg-ink-50/5 hover:text-ink-100"
    >
      {glyph}
    </button>
  )
}

/**
 * Mono uppercase state column per canvas 24c: the word in its state colour
 * (`lib/stateStyle`), with NEEDS INPUT's breathing dot and WAITING's pulsing
 * hollow one. The row has room for about eleven characters, so NEEDS INPUT
 * reads `INPUT` and WAITING carries the moon count (`WAITING · 2`).
 *
 * The row's leading tag dot keeps the tag hue — a row can wear an amber tag
 * dot and an amber INPUT, and the word's text and dot keep them apart.
 *
 * A session whose device is offline is not live, whatever it last said: the
 * word drops to the muted ink and its dot holds still (canvas 50e
 * `live = WORKING && !off`).
 */
function RowStatus({ session, onSelect }: { session: ApiSession; onSelect: () => void }) {
  const compacting = compactingOf(session)
  const now = useNow(compacting !== null)
  const key = sessionStateKey(session)
  const offline = machineOffline(session)
  const color = offline ? OFFLINE_STATE_INK : stateColor(key)
  const dot = stateDot(key, 'label', gateWaits(session))
  // A compaction takes the label once it has run three seconds (26e): `COMPACT
  // 0:14`, the compacting grey, no dot. Shorter ones never show here at all.
  if (compacting && compactingLabelOpacity(now - compacting.startedAt) > 0) {
    return (
      <span
        data-state="compacting"
        className="orbital-compact-label-in flex shrink-0 items-center font-mono fs-9.5 uppercase tracking-[0.08em] text-ink-400/80"
      >
        COMPACT {formatElapsed(now - compacting.startedAt)}
      </span>
    )
  }
  // 86g: a crew the user paused waits for nobody.
  if (leadsCrew(session) && crewState(session).paused) {
    return <span className="shrink-0 font-mono fs-9.5 uppercase tracking-[0.08em] text-ink-900/75">PAUSED</span>
  }
  // `Feature - Plan limits` 31d: a session waiting for a reset reads
  // `LIMIT · 15:00` in neutral ink, no dot — it is idle, and nothing is asked.
  if (session.limitWait) {
    return (
      <span
        data-state="limit"
        className="flex shrink-0 items-center font-mono fs-9.5 uppercase tracking-[0.08em] text-ink-400/80"
      >
        {limitWaitShort(session.limitWait)}
      </span>
    )
  }
  // `Feature - Log in` 62a: while its profile logs in, the session rests the
  // same way — `LOGGING IN`, neutral, no dot. Lost, it reads NEEDS INPUT.
  if (session.loginWait?.running && session.source !== 'terminal') {
    return (
      <span
        data-state="login"
        className="flex shrink-0 items-center font-mono fs-9.5 uppercase tracking-[0.08em] text-ink-400/80"
      >
        {loginWaitLabels(session.loginWait, null).short}
      </span>
    )
  }
  const label = (
    <span
      data-state={key}
      className="flex shrink-0 items-center gap-[5px] font-mono fs-9.5 uppercase tracking-[0.08em]"
      style={{ color }}
    >
      <StateDot dot={stillDot(dot, offline)} color={color} solidPx={5} hollowPx={6} />
      {key === 'done' ? doneLabel(session.delivery, true) : stateWord(key, awaitedCount(awaitedWork(session)), true)}
    </span>
  )
  if (key !== 'done' || !session.delivery) return label
  return (
    <DeliveryHover delivery={session.delivery} onClick={onSelect}>
      {label}
    </DeliveryHover>
  )
}

/**
 * What stands behind `PR + CHANGES`, on hover. The row's content takes no
 * pointer, so this takes it and passes the press on, as the directory's mark
 * does; the card floats, because the list scrolls and would clip it.
 */
function DeliveryHover({ delivery, onClick, children }: { delivery: SessionDelivery; onClick: () => void; children: ReactNode }) {
  const [rect, setRect] = useState<DOMRect | null>(null)
  return (
    <span
      className="pointer-events-auto flex cursor-pointer"
      onClick={onClick}
      onPointerEnter={(e) => setRect(e.currentTarget.getBoundingClientRect())}
      onPointerLeave={() => setRect(null)}
    >
      {children}
      {rect && <FloatingTooltip rect={rect} {...deliveryDetail(delivery)} />}
    </span>
  )
}

function SessionRow({
  session,
  tags,
  selected,
  onSelect,
  onTogglePin,
  onContextMenu,
  menuSubject = false,
  right,
  history = false,
  detached = false,
  deviceName = null,
  nested = false,
}: {
  session: ApiSession
  tags: Tag[]
  selected: boolean
  /** Right-click on the row: the session's context menu. Absent without a host (the website's demos). */
  onContextMenu?: (id: string, e: ReactMouseEvent) => void
  /** The open context menu is about this row: it keeps its hover fill until the menu closes. */
  menuSubject?: boolean
  /** The device name that opens the path line while names show (`namesShown`, canvas 50e); null otherwise. */
  deviceName?: string | null
  /** Open in a detached window (spec: 2026-09-23-detached-session-windows-design). */
  detached?: boolean
  onSelect: (id: string, shift?: boolean) => void
  onTogglePin: (id: string, pinned: boolean) => void
  right: ReactNode
  /** Under its group's row (canvas `Feature - Galaxy` 85f): indented, and the name alone. */
  nested?: boolean
  /** History rows sit a notch tighter and lighter than active ones (1a). */
  history?: boolean
}) {
  const hue = rowHue(session, tags)
  const picked = useGalaxyUi((s) => s.picked.includes(session.id))
  const crew = useOrbital((s) => crewEnabled(s.settings)) && leadsCrew(session)
  const pinned = session.pinnedAt != null
  const dirMark = useClaudeDirMark(localClaudeDirId(session))
  const providerMark = useProviderMark(session)
  const offline = machineOffline(session)
  // Re-read each minute while it shows an age, so `as of 2 h` keeps counting.
  const now = useAsOfNow(offline)
  // Canvas 50e: `build-box · ~/oncall/runbooks · as of 2 h`.
  const meta = [deviceName, shortenPath(session.cwd), asOfLabel(session.machine, now)]
    .filter((part): part is string => Boolean(part))
    .join(' · ')
  return (
    // Two sibling interactive elements — the pin is a button, and a button
    // inside the row button would be invalid HTML. Same shape `ToolRow` uses:
    // the row's own press is an absolute layer under a content line that
    // takes no pointer, except the pin, which takes its own (canvas 4c).
    <li
      // The row's identity to the view transition that carries it between
      // PINNED and ACTIVE/HISTORY when the pin flips (`lib/viewTransition`).
      // A style prop rather than a class: the name is per session, and
      // Tailwind cannot build a utility from a runtime value.
      style={{ viewTransitionName: sessionViewTransitionName(session.id) }}
      onContextMenu={onContextMenu ? (e) => onContextMenu(session.id, e) : undefined}
      className={[
        'group/row relative rounded-lg transition-colors hover:bg-ink-50/5',
        menuSubject && !selected ? 'bg-ink-50/5' : '',
        // 1a dims ended rows; per-row rather than on the list, because 4c
        // puts ended and live rows side by side inside PINNED. 50e halves a
        // row whose device is offline, ended or not.
        offline ? 'opacity-50' : history ? 'opacity-75' : '',
        selected
          ? 'border border-line/12 bg-line/7'
          : picked
            ? 'border border-ink-100/45'
            : 'border border-transparent',
      ].join(' ')}
    >
      <button
        type="button"
        onClick={(e) => onSelect(session.id, e.shiftKey)}
        aria-current={selected ? 'true' : undefined}
        aria-label={session.title}
        className="absolute inset-0 h-full w-full rounded-lg"
      />
      <div
        className={[
          'pointer-events-none relative flex w-full items-center gap-2.5 pr-2.5 text-left',
          nested ? 'pl-[26px]' : 'pl-2.5',
          // 1a: 9px vertical on active rows, 8px on history rows.
          nested ? 'py-1.5' : history ? 'py-2' : 'py-[9px]',
        ].join(' ')}
      >
        <RowDot hue={hue} status={shownStatus(session)} offline={offline} />
        <span className="min-w-0 flex-1">
          {/* 3b: the badge shares the name's line, so it reads as a property
              of the session rather than of its status — and the name is what
              gives way when the row is too narrow for both. */}
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              className={[
                'min-w-0 truncate fs-13 text-ink-100',
                history || nested ? 'font-medium' : 'font-semibold',
              ].join(' ')}
            >
              {session.title}
            </span>
            {/* 22e: the planet's badge glyph, bare — the row's way of saying
                the session is in a window of its own. Static, neutral ink. */}
            {detached && (
              <span className="flex shrink-0 text-ink-900/60">
                <DetachGlyph />
              </span>
            )}
            {!history && isReadOnly(session) && <ReadOnlyBadge />}
            {crew && <CrewMark />}
          </span>
          {nested ? null : dirMark || providerMark ? (
            // Canvas 44b: the directory's mark opens the meta line, before the
            // path, at the same x on every row so a column of them can be
            // scanned. It takes the pointer for its tooltip and passes the
            // press on to the row. The provider's name follows it (84b).
            <span className="mt-[3px] flex min-w-0 items-center gap-1.5 font-mono fs-10.5 text-ink-900/65">
              {dirMark && (
                <span className="pointer-events-auto flex" onClick={() => onSelect(session.id)}>
                  <ClaudeDirMark mono={dirMark.mono} title={dirMark.title} />
                </span>
              )}
              <ProviderLine name={providerMark}>{meta}</ProviderLine>
            </span>
          ) : (
            <span className="block truncate font-mono fs-10.5 text-ink-900/65">
              {meta}
            </span>
          )}
        </span>
        {/* The slot is in every row of every section, at the same size and in
            the same gap — 4c's whole point is that revealing it moves
            nothing. */}
        <span className="pointer-events-auto flex shrink-0">
          <PinButton
            size={18}
            pinned={pinned}
            onToggle={() => onTogglePin(session.id, !pinned)}
          />
        </span>
        <span className="shrink-0">{right}</span>
      </div>
    </li>
  )
}

/**
 * A group's row in ACTIVE (canvas `Feature - Galaxy` 85f): a press unfolds
 * it into its sessions, for reaching one without going inside; a right-click
 * opens the group's menu, which has Open.
 */
function GroupRow({ group, unfolded }: { group: SessionGroup; unfolded: boolean }) {
  const { word } = groupState(group.sessions)
  const inside = useGalaxyUi((s) => s.openId === group.id)
  const menuSubject = useGalaxyUi((s) => s.menu?.id === group.id)
  const naming = useGalaxyUi((s) => s.rowNamingId === group.id)
  if (naming) {
    return (
      <li className="px-[9px] py-1">
        <GroupNameField group={group} inRow />
      </li>
    )
  }
  return (
    <li
      onContextMenu={(e) => {
        e.preventDefault()
        useGalaxyUi.setState({ menu: { id: group.id, at: { x: e.clientX, y: e.clientY }, fromRow: true } })
      }}
    >
      <button
        type="button"
        aria-expanded={unfolded}
        onClick={() => toggleFold(group.id)}
        className={[
          'flex w-full items-center gap-[9px] rounded-lg border border-transparent px-[9px] py-[9px] text-left transition-colors hover:bg-ink-50/5',
          inside ? 'bg-line/7' : menuSubject ? 'bg-ink-50/5' : '',
        ].join(' ')}
      >
        <span aria-hidden className="block w-[9px] shrink-0 font-mono fs-10 leading-none text-ink-900/60">
          {unfolded ? '▾' : '▸'}
        </span>
        <span className="min-w-0 flex-1 truncate fs-13 font-semibold text-ink-100">{group.name}</span>
        <span
          className="shrink-0 whitespace-nowrap font-mono fs-9.5 uppercase tracking-[0.08em]"
          style={{ color: stateColor(word) }}
        >
          {stateWord(word, 0)}
        </span>
      </button>
    </li>
  )
}

/** A device chip's tooltip: name · kind · state (canvas 50e, logic.js `devChips`), or what it hides and how to show it (87e). */
function deviceChipTitle(chip: DeviceChip, hides: DeviceHides | undefined): string {
  if (hides) {
    return `${plural(hides.count, 'session')} hidden until ${chip.name} is back. Click to show ${hides.count === 1 ? 'it' : 'them'}.`
  }
  const state = chip.update ? 'update' : chip.offline ? 'offline' : 'online'
  return `${chip.name} · ${chip.kind} · ${state}`
}

/** ACTIVE/PINNED/HISTORY heading, per canvas 1a with 4a's accent count. */
function SectionHeading({
  label,
  count,
  first,
  children,
  headingRef,
}: {
  label: string
  count?: number
  /** The first heading in the scroller sits tighter under the chip row (1a). */
  first?: boolean
  children?: ReactNode
  headingRef?: Ref<HTMLHeadingElement>
}) {
  return (
    <h3
      ref={headingRef}
      className={[
        'flex items-center gap-2 px-[18px] pb-1.5 font-mono fs-10 tracking-[0.18em] text-ink-900/70',
        first ? 'pt-3.5' : 'pt-[18px]',
      ].join(' ')}
    >
      {label}
      {count !== undefined && <span className="tracking-normal text-accent">{count}</span>}
      {children}
    </h3>
  )
}

/**
 * Left rail per artboard 1a: wordmark + collapse toggle, search (⌘K), tag
 * filter chips, ACTIVE/HISTORY session lists with infinite scroll — ACTIVE
 * carrying 3a's origin filter in its heading — and a footer session count +
 * "tags & rules" entry point.
 */
export function Sidebar({ observerFactory = defaultObserverFactory, showSettings = true }: SidebarProps) {
  const collapsed = useOrbital((s) => s.ui.sidebarCollapsed)
  // The main desktop window's chrome: row 1 makes room for the traffic
  // lights, and the mark dims while the window is behind another (canvas
  // `Feature - Main window chrome` 24a, 24d).
  const windowBand = useWindowBand()
  const windowFocused = useWindowFocused(hasDesktopBridge())
  const historyRevealNonce = useOrbital((s) => s.ui.historyRevealNonce ?? 0)
  const filterTagIds = useOrbital((s) => s.ui.filterTagIds)
  const search = useOrbital((s) => s.ui.search)
  const sourceFilter = useOrbital((s) => s.ui.sourceFilter)
  const selectedId = useOrbital((s) => s.ui.selectedId)
  const standing = useStanding((s) => s.agents.length)
  const detachedIds = useOrbital((s) => s.detachedIds)

  const setSearch = useOrbital((s) => s.setSearch)
  const setSourceFilter = useOrbital((s) => s.setSourceFilter)
  const setSidebarCollapsed = useOrbital((s) => s.setSidebarCollapsed)
  const setDialog = useOrbital((s) => s.setDialog)
  const select = useOrbital((s) => s.select)
  const setSessionPinned = useOrbital((s) => s.setSessionPinned)
  const applySessionsEvent = useOrbital((s) => s.applySessionsEvent)

  const tags = useOrbital(useShallow((s) => s.tags))
  const visible = useOrbital(useShallow(visibleSessions))

  // The device chips (canvas 50e): a row of them only once a second device
  // can host sessions, and the device's name on every row while two or more
  // are on. With one device none of this shows.
  // The chips as one string, so the selector settles: `remote` is replaced on
  // every status publish (a paired phone's presence included), and the list
  // should not re-render for one that changes no chip.
  const chipsKey = useOrbital((s) => deviceChipsKey(s.remote?.group?.members))
  const hiddenDeviceIds = useOrbital((s) => s.ui.hiddenDeviceIds ?? NONE_HIDDEN)
  const setHiddenDeviceIds = useOrbital((s) => s.setHiddenDeviceIds)
  const chips = useMemo(() => chipsOfKey(chipsKey), [chipsKey])
  // What is hidden until its offline device is back, as the chips say it; one string for the same reason.
  const hidesKey = useOrbital((s) => JSON.stringify(hidesByDevice(s.sessions, offlineHides(s.settings))))
  const hides = useMemo(() => JSON.parse(hidesKey) as Record<string, DeviceHides>, [hidesKey])
  const showNames = namesShown(chips, hiddenDeviceIds)
  const deviceNameOf = (session: ApiSession): string | null =>
    showNames ? (session.machine?.name ?? chips[0].name) : null

  // Resizable width — the mirror of the detail panel's handle, down to the
  // optimistic save: the store value moves LIVE during the drag (the panel
  // and the map's fit/follow insets track the pointer) and the PATCH goes out
  // once, on release.
  const settings = useOrbital(useShallow((s) => s.settings))
  const viewportWidth = useViewportWidth()
  const width = parseSidebarWidth(settings, viewportWidth)
  const widthDragRef = useRef<{ startX: number; startWidth: number } | null>(null)
  // Shared with the detail panel's handle: SpaceMap's overlays drop their
  // position transition on this flag so they track a drag 1:1.
  const draggingWidth = useOrbital((s) => s.ui.resizingPanel ?? false)
  const setDraggingWidth = (resizingPanel: boolean) =>
    useOrbital.setState((state) => ({ ui: { ...state.ui, resizingPanel } }))

  const setWidthLocal = (next: number) => {
    const value = String(Math.round(clampSidebarWidth(next, viewportWidth)))
    useOrbital.setState((state) => ({ settings: { ...state.settings, sidebar_width: value } }))
    return value
  }

  const handleDeviceChip = (id: string) => {
    if (hides[id]) {
      // Whatever hid its sessions, the click shows them all.
      showDevice(id)
      setHiddenDeviceIds(hiddenDeviceIds.filter((h) => h !== id))
      return
    }
    // A device hidden whole is not one left on: the last chip that is stays on.
    const shown = chips.filter((c) => !hides[c.id]?.all)
    setHiddenDeviceIds(toggleDevice(hiddenDeviceIds, id, shown))
  }

  const saveWidth = (value: string) => {
    api
      .patchSettings({ sidebar_width: value })
      .catch((err) => reportError(err, 'Failed to save the sidebar width'))
  }

  const handleWidthPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    widthDragRef.current = { startX: e.clientX, startWidth: width }
    setDraggingWidth(true)
    // Optional-chained: jsdom has no pointer capture.
    e.currentTarget.setPointerCapture?.(e.pointerId)
  }

  const handleWidthPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = widthDragRef.current
    if (!drag) return
    // Left-docked panel: the pointer moving RIGHT widens it.
    setWidthLocal(drag.startWidth + (e.clientX - drag.startX))
  }

  const handleWidthPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = widthDragRef.current
    if (!drag) return
    widthDragRef.current = null
    setDraggingWidth(false)
    saveWidth(setWidthLocal(drag.startWidth + (e.clientX - drag.startX)))
  }

  const handleWidthReset = () => {
    saveWidth(setWidthLocal(SIDEBAR_DEFAULT_PX))
  }

  const sentinelRef = useRef<HTMLDivElement>(null)
  const loadingRef = useRef(false)
  const [exhausted, setExhausted] = useState(false)
  const historyHeadingRef = useRef<HTMLHeadingElement>(null)

  // Clicking the map's hole scrolls HISTORY into view — the hole is the
  // list's spatial handle (spec 2026-09-18-tag-clusters-design § 4). The
  // nonce (never reset) makes every click land, and `revealHistory` has
  // already un-collapsed the rail by the time this runs.
  useEffect(() => {
    if (historyRevealNonce === 0) return
    historyHeadingRef.current?.scrollIntoView({ block: 'start' })
  }, [historyRevealNonce])

  // The origin filter narrows ACTIVE and the map; HISTORY ignores it. See
  // the ADR `origin-filter-scopes-to-map-and-active` — an ended terminal
  // session is not read-only, so the distinction has nothing to say there.
  const { pinned, live, active, history } = useMemo(
    () => partitionSessions(visible, sourceFilter),
    [visible, sourceFilter]
  )

  // Counts describe the list the menu sits in, so `all sessions` is always
  // the number beside the ACTIVE heading. Memoised together with the options
  // they go into: `Select` repositions its popup when `options` changes
  // identity, and this heading re-renders on every list update.
  const originItems = useMemo(
    () =>
      originOptions.map((o) => ({
        ...o,
        count: o.value === 'all' ? live.length : live.filter((s) => s.source === o.value).length,
      })),
    [live]
  )

  const handleSelect = useCallback(
    (id: string, shift = false) => {
      if (clickPicks(id, shift)) return
      void select(id)
    },
    [select]
  )

  // ACTIVE with its groups folded into rows of their own. Opening a session
  // of one, from anywhere, unfolds it, so the selection is never hidden.
  const groups = useGroups()
  const unfolded = useGalaxyUi((s) => s.unfolded)
  const rows = useMemo(() => activeRows(active, groups, search), [active, groups, search])
  const selectedGroupId = useOrbital((s) => (selectedId ? s.sessions[selectedId]?.galaxy?.id : undefined))
  useEffect(() => {
    if (selectedGroupId) unfoldGroup(selectedGroupId)
  }, [selectedId, selectedGroupId])

  // Right-click on a row, pinned ones included: the session's context menu,
  // whose Open is the row's click (spec 2026-10-24-session-context-menu-design).
  const handleContextMenu = useSessionMenu('sidebar', handleSelect)
  const menuSubjectId = useSessionMenuSubject('sidebar')

  const handleTogglePin = useCallback(
    (id: string, next: boolean) => {
      void setSessionPinned(id, next)
    },
    [setSessionPinned]
  )

  // `global.search` reaches past an open dialog (it is a global command), but
  // pulling focus into the sidebar behind a modal would strand the keyboard
  // there, so the handler stands down while one is up.
  const dialogOpen = useOrbital((s) => s.ui.dialog !== null)
  useCommand(
    'global.search',
    () => {
      document.getElementById(SEARCH_INPUT_ID)?.focus()
    },
    !dialogOpen
  )

  useCommand('global.sidebar', () => setSidebarCollapsed(!collapsed))

  // A filter switch invalidates whatever offset/end-of-list state the
  // previous filter combination had accumulated — the server applies the
  // tag/q filters BEFORE slicing by offset, so "offset" only means the same
  // thing while the filter combination stays the same. The origin filter is
  // not in here because it is not in the request: it never changes which
  // rows the server returns.
  useEffect(() => {
    setExhausted(false)
  }, [filterTagIds, search])

  // What the server has sent so far, counted the way it pages (`historyPageOffset`): once per
  // change of the sessions or the filters, not on every store change.
  const sessions = useOrbital((s) => s.sessions)
  const pagedCount = useMemo(
    () => historyPageOffset({ sessions, ui: { filterTagIds, search } }),
    [sessions, filterTagIds, search]
  )

  const loadMore = useCallback(async () => {
    if (loadingRef.current) return
    loadingRef.current = true
    try {
      const fetched = await api.listSessions({
        offset: pagedCount,
        limit: PAGE_SIZE,
        tags: filterTagIds.length > 0 ? filterTagIds : undefined,
        q: search || undefined,
      })
      for (const session of fetched) {
        applySessionsEvent({ event: 'upsert', session })
      }
      if (fetched.length < PAGE_SIZE) setExhausted(true)
    } finally {
      loadingRef.current = false
    }
  }, [applySessionsEvent, pagedCount, filterTagIds, search])

  // Infinite scroll: observe the sentinel at the bottom of the session
  // lists and fetch the next page once it enters the viewport.
  useEffect(() => {
    const el = sentinelRef.current
    if (!el || exhausted) return
    const observer = observerFactory((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void loadMore()
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [observerFactory, loadMore, exhausted])

  const activeRow = (s: ApiSession, nested: boolean) => (
    <SessionRow
      key={s.id}
      session={s}
      tags={tags}
      selected={s.id === selectedId}
      detached={detachedIds.includes(s.id)}
      onSelect={handleSelect}
      onTogglePin={handleTogglePin}
      onContextMenu={handleContextMenu ?? undefined}
      menuSubject={s.id === menuSubjectId}
      deviceName={deviceNameOf(s)}
      nested={nested}
      right={<RowStatus session={s} onSelect={() => handleSelect(s.id)} />}
    />
  )

  // Both layers stay mounted inside one width-animating Panel and cross-fade,
  // per the canvas export's collapse transition (width .42s cubic-bezier +
  // content opacity/shift, rail fading in with a .1s delay). `inert` keeps
  // the hidden layer out of the focus order and accessibility tree.
  return (
    <Panel
      side="left"
      collapsed={collapsed}
      widthPx={width}
      widthTransition={!draggingWidth}
      className="relative h-full overflow-hidden"
    >
      {/* Inner-edge drag handle: widen by dragging right, double-click resets
          to the export's 300. Hidden while collapsed — the rail has one width
          and the way back is the expand toggle. */}
      {!collapsed && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize sidebar"
          aria-valuenow={width}
          title="Drag to resize · double-click to reset"
          onPointerDown={handleWidthPointerDown}
          onPointerMove={handleWidthPointerMove}
          onPointerUp={handleWidthPointerUp}
          onPointerCancel={handleWidthPointerUp}
          onDoubleClick={handleWidthReset}
          // `orbital-no-drag`: its top runs under the window's drag band (24a).
          className="orbital-no-drag absolute inset-y-0 right-0 z-20 w-2 cursor-col-resize touch-none hover:bg-line/8"
        />
      )}
      {/* The detail panel's top glint (1b), in the accent: the sidebar has
          no session to take a hue from. */}
      <TopGlint focused={windowFocused} />
      {/* Collapsed rail per canvas 1b: logo, expand toggle, divider, one hue
          dot per active session (solid while busy, hollow while idle). */}
      <div
        inert={!collapsed || undefined}
        className={[
          'absolute inset-y-0 left-0 flex w-14 flex-col items-center gap-3.5 py-[18px]',
          'transition-opacity duration-300',
          collapsed ? 'opacity-100 delay-100' : 'pointer-events-none opacity-0',
          // Only the layer on show opts its controls out of the drag band: the
          // faded one's boxes are still there, and would punch holes in it.
          collapsed ? 'orbital-band-controls' : '',
        ].join(' ')}
      >
        <Logo dimmed={!windowFocused} />
        <IconButton
          label="Expand sidebar"
          title={`Expand sidebar · ${shortcutLabel('global.sidebar')}`}
          glyph={<CollapseGlyph />}
          onClick={() => setSidebarCollapsed(false)}
        />
        <HoustonButton />
        <span aria-hidden className="h-px w-5 bg-line/14" />
        {active.slice(0, 8).map((s) => (
          <RowDot key={s.id} hue={rowHue(s, tags)} status={s.status} size={8} offline={machineOffline(s)} />
        ))}
        {/* Rail settings button (1a): 30px, and the only icon button here that
            is not one of `IconButton`'s 28px chevrons. 11d's stats glyph
            sits with it at the foot of the rail, mirroring the footer order. */}
        <span className="flex-1" />
        <StatsLink size="rail" />
        <LimitsLink size="rail" />
        {showSettings && (
          <button
            type="button"
            aria-label="Open settings"
            title={`Settings · ${shortcutLabel('global.settings')}`}
            onClick={() => setDialog('settings')}
            className="grid h-[30px] w-[30px] shrink-0 place-items-center rounded-lg border border-line/14 bg-line/5 transition-colors duration-[180ms] hover:bg-line/13"
          >
            <SettingsRing size={12} />
          </button>
        )}
      </div>

      <div
        inert={collapsed || undefined}
        // Inline, not `w-[300px]`: the content layer is absolutely positioned
        // so it can cross-fade against the rail, which means it does not
        // inherit the Panel's live width and has to be given it. It keeps that
        // width while collapsed — the shell clips it, and that clipping IS the
        // collapse transition.
        style={{ width }}
        className={[
          'absolute inset-y-0 left-0 flex flex-col',
          'transition-[opacity,transform] duration-[420ms] ease-[cubic-bezier(.2,.8,.2,1)]',
          // Export shifts the fading layer 24px, not 12 — the extra travel is
          // what makes the crossfade read as the panel sliding away.
          collapsed ? 'pointer-events-none -translate-x-6 opacity-0' : 'translate-x-0 opacity-100',
        ].join(' ')}
      >
      {/* Every padding below is the export's own rhythm (1a), not a uniform
          grid: 18px gutters for headers/footer, 14px for the search and
          chips, 8px for the row lists so selected rows bleed toward the edge. */}
      {/* In the windowed desktop app the traffic lights sit on this row
          (canvas `Feature - Main window chrome` 24a): it trades top padding
          for left, so the mark and the wordmark move right of the lights and
          the row keeps its height and centre line. Full screen has no lights
          and gets 1a's padding back (24c). */}
      <div
        className={[
          'flex items-center gap-2.5 pb-3.5',
          windowBand ? 'pt-2 pr-[18px] pl-20' : 'px-[18px] pt-[18px]',
          collapsed ? '' : 'orbital-band-controls',
        ].join(' ')}
      >
        <Logo dimmed={!windowFocused} />
        <span className="fs-13 font-bold tracking-[0.22em] text-ink-100">ORBITAL</span>
        <span className="flex-1" />
        <IconButton
          label="Collapse sidebar"
          title={`Collapse sidebar · ${shortcutLabel('global.sidebar')}`}
          glyph={<CollapseGlyph direction="left" />}
          onClick={() => setSidebarCollapsed(true)}
        />
      </div>

      {/* Search field verbatim from canvas 1a: dark inset container with a ⌕ glyph and a ⌘K keycap. */}
      <div className="mx-3.5 flex items-center gap-2">
      <label className="flex min-w-0 flex-1 items-center gap-2 rounded-[9px] border border-line/14 bg-space/60 px-3 py-[9px] fs-13 text-ink-900/60">
        <span aria-hidden className="fs-14 leading-(--text-sm--line-height)">⌕</span>
        <input
          id={SEARCH_INPUT_ID}
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search sessions"
          aria-label="Search sessions"
          className="min-w-0 flex-1 border-0 bg-transparent fs-13 text-ink-100 outline-none placeholder:text-ink-900/60"
        />
        <span className="rounded border border-line/18 px-[5px] py-0.5 font-mono fs-10 text-ink-900/70">
          {shortcutLabel('global.search')}
        </span>
      </label>
      {/* `Feature - Houston` 88b: beside Search, since both start from anywhere. */}
      <HoustonButton />
      </div>

      {showDeviceRow(chips) && (
        // Canvas 50e: one row above the tag chips, which then sit 8px under it.
        <div className="flex flex-wrap gap-1.5 px-3.5 pt-3" role="group" aria-label="Filter by device">
          {chips.map((chip) => (
            <Chip
              key={chip.id}
              label={chip.label}
              glyph={<KindGlyph kind={chip.kind} untitled />}
              note={chip.update ? 'update' : undefined}
              hidden={hides[chip.id]?.count}
              dimmed={chip.offline}
              title={deviceChipTitle(chip, hides[chip.id])}
              active={!hides[chip.id]?.all && devicesOn(chips, hiddenDeviceIds).includes(chip.id)}
              onClick={() => handleDeviceChip(chip.id)}
            />
          ))}
        </div>
      )}

      <TagFilterRow
        className={['flex flex-wrap gap-1.5 px-3.5 pb-1.5', showDeviceRow(chips) ? 'pt-2' : 'pt-3'].join(' ')}
      />

      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* PINNED above ACTIVE (4a). Absent entirely while nothing is
            pinned — an empty section would be a standing reminder of a
            feature you are not using. A live pinned row keeps its blinking
            dot, weight and WORKING/IDLE label: only its section changed. */}
        {pinned.length > 0 && (
          <>
            <SectionHeading label="PINNED" count={pinned.length} first />
            <ul className="flex flex-col gap-0.5 px-2" aria-label="Pinned sessions">
              {pinned.map((s) => (
                <SessionRow
                  key={s.id}
                  session={s}
                  tags={tags}
                  selected={s.id === selectedId}
                  detached={detachedIds.includes(s.id)}
                  onSelect={handleSelect}
                  onTogglePin={handleTogglePin}
                  onContextMenu={handleContextMenu ?? undefined}
                  menuSubject={s.id === menuSubjectId}
                  deviceName={deviceNameOf(s)}
                  history={s.status === 'ended'}
                  right={
                    s.status === 'ended' ? (
                      <span className="font-mono fs-10 text-ink-900/70">
                        {timeAgo(s.lastAt ?? Date.now())}
                      </span>
                    ) : (
                      <RowStatus session={s} onSelect={() => handleSelect(s.id)} />
                    )
                  }
                />
              ))}
            </ul>
          </>
        )}

        {/* 3a puts the origin filter in this heading rather than in a chip
            row of its own: it narrows the list the heading counts. */}
        <SectionHeading label="ACTIVE" count={active.length} first={pinned.length === 0}>
          <span className="flex-1" />
          <Select
            variant="ghost"
            active={sourceFilter !== 'all'}
            aria-label="Filter sessions by origin"
            options={originItems}
            value={sourceFilter}
            onChange={setSourceFilter}
          />
        </SectionHeading>
        <ul className="flex flex-col gap-0.5 px-2" aria-label="Active sessions">
          {rows.map((row) => {
            if (row.kind === 'session') return activeRow(row.session, false)
            const open = unfolded.includes(row.group.id)
            return (
              <Fragment key={`group-${row.group.id}`}>
                <GroupRow group={row.group} unfolded={open} />
                {open && row.sessions.map((s) => activeRow(s, true))}
              </Fragment>
            )
          })}
        </ul>

        {standing > 0 && (
          <>
            <SectionHeading label="STANDING" count={standing} />
            <StandingRows />
          </>
        )}

        <SectionHeading label="HISTORY" headingRef={historyHeadingRef} />
        <ul className="flex flex-col gap-0.5 px-2" aria-label="Session history">
          {history.map((s) => (
            <SessionRow
              key={s.id}
              session={s}
              tags={tags}
              selected={s.id === selectedId}
              detached={detachedIds.includes(s.id)}
              onSelect={handleSelect}
              onTogglePin={handleTogglePin}
              onContextMenu={handleContextMenu ?? undefined}
              menuSubject={s.id === menuSubjectId}
              deviceName={deviceNameOf(s)}
              history
              right={
                <span className="font-mono fs-10 text-ink-900/70">
                  {timeAgo(s.lastAt ?? Date.now())}
                </span>
              }
            />
          ))}
        </ul>

        <div ref={sentinelRef} data-testid="sidebar-sentinel" aria-hidden className="h-px" />
      </div>

      <div className="flex items-center gap-2 border-t border-line/10 px-[18px] py-3 font-mono fs-10 tracking-[0.06em] text-ink-900/55">
        {/* 4a's footer carries the pin count beside the session count, and
            only while there is one to carry. */}
        <span>
          {visible.length} sessions
          {pinned.length > 0 && ` · ${pinned.length} pinned`}
        </span>
        {/* 11d groups the footer's two app-level destinations at the
            trailing edge: the count stays left, then a spacer, then stats
            immediately before SETTINGS, in the order the canvas draws them.
            The pair has to touch to read as one — `justify-between` spread
            all three and stranded stats mid-footer. */}
        <span className="flex-1" />
        <StatsLink size="footer" />
        <LimitsLink size="footer" />
        {/* Settings keeps the word; tags & rules moved inside the dialog as a
            section, so the link that used to sit here would land on the same
            screen. */}
        {showSettings && (
          <button
            type="button"
            aria-label="Open settings"
            title={`Settings · ${shortcutLabel('global.settings')}`}
            onClick={() => setDialog('settings')}
            className="flex h-fit min-h-6 items-center gap-[7px] rounded-[7px] border border-line/14 bg-line/5 px-[9px] tracking-[0.14em] text-ink-500/80 transition-colors duration-[180ms] hover:bg-line/12 hover:text-ink-100"
          >
            <SettingsRing size={9} />
            SETTINGS
          </button>
        )}
      </div>
      </div>
    </Panel>
  )
}
