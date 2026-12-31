import { GALAXY_MIN_SESSIONS } from '@orbital/shared/galaxies'
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { crewHoverLine, leadsCrew } from '../lib/crew'
import { reportError } from '../lib/errors'
import {
  canGroup,
  endGroupQuestion,
  galaxiesEnabled,
  groupParts,
  groupsOf,
  groupState,
  type SessionGroup,
} from '../lib/galaxies'
import { chordLabel, isTypingTarget, matches } from '../lib/keymap'
import { stateColor } from '../lib/stateStyle'
import { MAP_OVERLAY_BOTTOM_PX, useMapInsets } from '../map/shell/MapShell'
import {
  closeCrewInside,
  closeGroup,
  dropPicked,
  endGroup,
  groupPicked,
  openGroup,
  pickForGroup,
  renameGroup,
  ungroup,
  drawsCrews,
  drawsGroups,
  leaveGroups,
  useGalaxyUi,
} from '../store/galaxies'
import { mapTheme, useOrbital } from '../store/store'
import { useDockClearancePx } from '../terminal/useTerminalHost'
import { Button } from '../ui/Button'
import { ContextMenu } from '../ui/ContextMenu'
import { Dialog } from '../ui/Dialog'
import { useEscapeLayer } from '../ui/escapeLayer'
import { Input } from '../ui/Input'
import { MENU_SEPARATOR, type MenuEntry, type MenuItem } from '../ui/Menu'

/** ⌘G. Not a command of the keymap while groups are an experiment. */
const GROUP_CHORD = 'meta+g'
/** The bar's top (85a). */
const BAR_TOP_PX = 15
/** The picking bar's bottom above the map's own: clear of New session. */
const PICK_BAR_LIFT_PX = 54

/** How long the inside of a group with one session left stays: a Clear's new session is started in it. */
const CLEAR_GRACE_MS = 5000

/** The groups shown now. */
export function useGroups(): Map<string, SessionGroup> {
  const sessions = useOrbital((s) => s.sessions)
  const settings = useOrbital((s) => s.settings)
  return useMemo(() => groupsOf(sessions, settings), [sessions, settings])
}

/**
 * What the map's themes share about groups of sessions (canvas `Feature -
 * Galaxy`): the bar over the inside of one, the bar of what is being picked,
 * a group's menu and End group's question.
 */
export function GroupLayer() {
  const enabled = useOrbital((s) => galaxiesEnabled(s.settings))
  const drawn = useOrbital((s) => drawsGroups(s.settings))
  const crewsDrawn = useOrbital((s) => drawsCrews(s.settings))
  // Turned off, or a theme without groups: no inside and no picking may be left standing.
  useEffect(() => {
    if (!drawn) leaveGroups()
  }, [drawn])
  useEffect(() => {
    if (!crewsDrawn) closeCrewInside()
  }, [crewsDrawn])
  return (
    <>
      {enabled && <Groups />}
      {crewsDrawn && <CrewInside />}
    </>
  )
}

/** The bar over the inside of a crew (canvas `Feature - Crew` 86a, 86e): one level back, its name and who is in it. */
function CrewInside() {
  const crewId = useGalaxyUi((s) => s.crewId)
  const openId = useGalaxyUi((s) => s.openId)
  const lead = useOrbital((s) => (crewId === null ? undefined : s.sessions[crewId]))
  const groups = useGroups()
  const root = useMapName()
  const { insets, overlayRightPx } = useMapInsets()
  const live = lead && lead.status !== 'ended' && leadsCrew(lead)
  // Ended, or gone: there is no inside left to show.
  const lost = crewId !== null && !live
  useEffect(() => {
    if (lost) closeCrewInside()
  }, [lost])
  if (!live) return null
  return (
    <div className={BAR_CLASS} style={{ top: BAR_TOP_PX, left: insets.left, right: overlayRightPx }}>
      <Button variant="over-map" size="bar-back" className="pointer-events-auto flex-none" onClick={closeCrewInside}>
        <span className="max-w-[200px] truncate">← {(openId && groups.get(openId)?.name) || root}</span>
      </Button>
      <span className="mr-auto min-w-0 truncate fs-16 font-bold text-ink-100">{lead.title}</span>
      <span className="flex-none whitespace-nowrap font-mono fs-10.5 text-ink-900/80">crew · {crewHoverLine(lead.crew!)}</span>
    </div>
  )
}

const BAR_CLASS =
  'orbital-band-controls pointer-events-none absolute z-[8] flex h-9 items-center gap-2.5 transition-[left,right] duration-[420ms] ease-[cubic-bezier(.2,.8,.2,1)]'

const useMapName = () => useOrbital((s) => (mapTheme(s.settings) === 'desk' ? 'Desk' : 'Map'))

function Groups() {
  const groups = useGroups()
  const drawn = useOrbital((s) => drawsGroups(s.settings))
  const { openId, crewId, menu, endingId } = useGalaxyUi()
  const open = openId === null ? undefined : groups.get(openId)

  // Down to one session, taken apart or ended: there is no inside left to show.
  // One that is left waits a moment: a Clear ends a session before the one that takes its place is there.
  const lost = openId !== null && !open
  const oneLeft = useOrbital((s) =>
    lost && Object.values(s.sessions).some((one) => one.galaxy?.id === openId && canGroup(one)))
  useEffect(() => {
    if (!lost) return
    if (!oneLeft) return closeGroup()
    const timer = setTimeout(closeGroup, CLEAR_GRACE_MS)
    return () => clearTimeout(timer)
  }, [lost, oneLeft])

  const menuGroup = menu && groups.get(menu.id)
  // What was open about a group that is gone does not come back with it.
  const menuLost = menu !== null && !menuGroup
  const endingLost = endingId !== null && !groups.has(endingId)
  useEffect(() => {
    if (menuLost) useGalaxyUi.setState({ menu: null })
    if (endingLost) useGalaxyUi.setState({ endingId: null })
  }, [menuLost, endingLost])
  return (
    <>
      {open && drawn && crewId === null && <GroupBar key={open.id} group={open} />}
      {drawn && <PickBar groups={groups} />}
      {menu && menuGroup && <GroupMenu group={menuGroup} at={menu.at} fromRow={menu.fromRow === true} />}
      <GroupEndDialog group={(endingId && groups.get(endingId)) || null} />
    </>
  )
}

/** 85a: ← Map, the name to edit in place, what its sessions do, and ⋯. */
function GroupBar({ group }: { group: SessionGroup }) {
  const back = useMapName()
  const { insets, overlayRightPx } = useMapInsets()
  const menuOpen = useGalaxyUi((s) => s.menu !== null)
  const parts = groupParts(groupState(group.sessions))
  return (
    <div
      className={BAR_CLASS}
      style={{ top: BAR_TOP_PX, left: insets.left, right: overlayRightPx }}
    >
      <Button variant="over-map" size="bar-back" className="pointer-events-auto flex-none" onClick={closeGroup}>
        ← {back}
      </Button>
      <GroupTitle group={group} />
      <span className="ml-auto flex-none whitespace-nowrap font-mono fs-10.5 text-ink-900/80">
        {parts.map(({ word, text }, i) => (
          <Fragment key={word}>
            {i > 0 && ' · '}
            <span style={word === 'needs_input' ? { color: stateColor(word) } : undefined}>{text}</span>
          </Fragment>
        ))}
      </span>
      <Button
        variant="outline"
        size="bar-more"
        className="pointer-events-auto flex-none"
        aria-label={`Actions for ${group.name}`}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={(e) => useGalaxyUi.setState({ menu: menuOpen ? null : { id: group.id, at: e.currentTarget } })}
      >
        ⋯
      </Button>
    </div>
  )
}

/** The group's name, edited in place. Emptied, it goes back to what it was. */
function GroupTitle({ group }: { group: SessionGroup }) {
  const [draft, setDraft] = useState(group.name)
  const dropped = useRef(false)
  useEffect(() => setDraft(group.name), [group.name])
  const shown = Math.max(6, draft.length)
  return (
    <Input
      variant="title"
      value={draft}
      aria-label="Name of the group"
      spellCheck={false}
      className="pointer-events-auto min-w-0"
      // As wide as the name, so the summary and ⋯ keep the rest of the bar.
      style={{ width: `calc(${shown}ch + 20px)` }}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== 'Escape') return
        e.stopPropagation()
        dropped.current = e.key === 'Escape'
        e.currentTarget.blur()
      }}
      data-keeps-escape=""
      onBlur={() => {
        if (dropped.current || draft.trim() === '') setDraft(group.name)
        else void renameGroup(group.id, draft)
        dropped.current = false
      }}
    />
  )
}

/**
 * The field that stands for a group's name while it is being given one
 * (85d MAKE 3). The suggested name is selected; Enter or a press elsewhere
 * keeps what it holds, Esc keeps the name it had.
 */
export function GroupNameField({ group, inRow = false }: { group: SessionGroup; inRow?: boolean }) {
  const [draft, setDraft] = useState(group.name)
  const ref = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  const close = (keep: boolean) => {
    if (done.current) return
    done.current = true
    if (keep) void renameGroup(group.id, draft)
    const key = inRow ? 'rowNamingId' : 'namingId'
    useGalaxyUi.setState((s) => (s[key] === group.id ? { [key]: null } : s))
  }
  useEscapeLayer(true, () => close(false))
  useEffect(() => {
    ref.current?.focus({ preventScroll: true })
    ref.current?.select()
  }, [])
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation()
  return (
    <div className="flex flex-col items-center gap-2.5" onPointerDown={stop} onPointerUp={stop} onClick={stop}>
      <Input
        ref={ref}
        variant="naming"
        font="mono"
        value={draft}
        aria-label="Name of the group"
        spellCheck={false}
        style={{ width: inRow ? '100%' : 200 }}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') close(true)
        }}
        onBlur={() => close(true)}
      />
      {!inRow && (
        <span className="whitespace-nowrap font-mono fs-10 tracking-[0.06em] text-ink-900/60">{chordLabel('Enter')} keep · type to rename</span>
      )}
    </div>
  )
}

/** 85d MAKE 1: what is picked and what will happen to it, above New session. */
function PickBar({ groups }: { groups: ReadonlyMap<string, SessionGroup> }) {
  const { picked, addingTo, picking } = useGalaxyUi()
  const sessions = useOrbital((s) => s.sessions)
  const { insets } = useMapInsets()
  const bottom = MAP_OVERLAY_BOTTOM_PX + useDockClearancePx() + PICK_BAR_LIFT_PX
  const target = addingTo === null ? undefined : groups.get(addingTo)

  // A picked session that ended, or a target that is gone, is let go of.
  useEffect(() => {
    if (addingTo !== null && !target) return dropPicked()
    const alive = picked.filter((id) => sessions[id] && sessions[id].status !== 'ended')
    if (alive.length < picked.length) useGalaxyUi.setState({ picked: alive })
  }, [picked, sessions, addingTo, target])

  const ready = target ? picked.length > 0 : picked.length >= GALAXY_MIN_SESSIONS
  useEffect(() => {
    if (!ready) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (!matches(GROUP_CHORD, e) || isTypingTarget(e.target)) return
      e.preventDefault()
      groupPicked()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [ready])

  if (!ready && !target && !picking) return null
  return (
    <div
      className="pointer-events-none absolute z-[8] flex justify-center transition-[left,right] duration-[420ms] ease-[cubic-bezier(.2,.8,.2,1)]"
      style={{ bottom, left: insets.left, right: insets.right }}
    >
      <div className="pointer-events-auto flex h-10 items-center gap-2.5 whitespace-nowrap rounded-[11px] border border-line/20 bg-panel/96 pl-3.5 pr-1.5 fs-12.5 text-ink-100">
        <span className="mr-1.5">
          {picked.length === 0 || !ready ? 'Click the sessions to add' : `${picked.length} ${picked.length === 1 ? 'session' : 'sessions'}`}
        </span>
        {ready && (
          <>
            <Button variant="lit" size="bar" onClick={groupPicked}>
              <span className="max-w-[260px] truncate">{target ? `Add to ${target.name}` : 'Group'}</span>
            </Button>
            <span className="rounded border border-line/20 px-1.5 py-0.5 font-mono fs-10.5 text-ink-500/80">{chordLabel(GROUP_CHORD)}</span>
          </>
        )}
        {(target || picking) && (
          <Button variant="quiet" size="bar" onClick={dropPicked}>
            Cancel
          </Button>
        )}
      </div>
    </div>
  )
}

/** What letting go of a dragged session would do (85d), where the picking bar stands. */
export function ReleaseChip({ children }: { children: ReactNode }) {
  const { insets } = useMapInsets()
  const bottom = MAP_OVERLAY_BOTTOM_PX + useDockClearancePx() + PICK_BAR_LIFT_PX
  return (
    <div className="pointer-events-none absolute z-[8] flex justify-center" style={{ bottom, left: insets.left, right: insets.right }}>
      <span className="flex h-10 max-w-[360px] items-center rounded-[11px] border border-line/20 bg-panel/96 px-3.5 fs-12.5 text-ink-100">
        <span className="truncate">{children}</span>
      </span>
    </div>
  )
}

/** A row of the group's menu with what it does under its name (85a). */
const explained = (label: string, line: string) => (
  <span className="flex flex-col gap-0.5 whitespace-nowrap">
    <span className="fs-12.5">{label}</span>
    <span className="fs-11.5 text-ink-900/75">{line}</span>
  </span>
)

function GroupMenu({ group, at, fromRow }: { group: SessionGroup; at: { x: number; y: number } | Element; fromRow: boolean }) {
  const { id } = group
  const close = () => useGalaxyUi.setState({ menu: null })
  const row = (key: string, label: string, line: string, onSelect: () => void): MenuItem => ({
    key,
    label,
    size: 'option',
    body: explained(label, line),
    onSelect,
  })
  const entries: MenuEntry[] = [
    row('add', 'Add sessions…', 'pick them on the map', () => pickForGroup(id)),
    row('ungroup', 'Ungroup', 'the sessions go on, side by side', () => void ungroup(id)),
    row('end', 'End group…', 'asks first', () => useGalaxyUi.setState({ endingId: id })),
  ]
  // The bar inside is already open and has the name to edit.
  if (!(at instanceof Element)) {
    entries.unshift(
      { key: 'open', label: 'Open', onSelect: () => openGroup(id) },
      { key: 'rename', label: 'Rename…', icon: '✎', onSelect: () => useGalaxyUi.setState(fromRow ? { rowNamingId: id } : { namingId: id }) },
      MENU_SEPARATOR,
    )
  }
  return (
    <ContextMenu
      key={at instanceof Element ? 'bar' : `${at.x}:${at.y}`}
      at={at}
      entries={entries}
      aria-label={`Actions for ${group.name}`}
      onClose={close}
      widthPx={240}
    />
  )
}

/** 85j: always the same question. Cancel has the focus; Esc is Cancel. */
function GroupEndDialog({ group }: { group: SessionGroup | null }) {
  const [pending, setPending] = useState(false)
  // The group is gone from the store the moment its sessions end, while the dialog is still closing.
  const last = useRef(group)
  if (group) last.current = group
  const shown = last.current
  const close = () => useGalaxyUi.setState({ endingId: null })
  const end = async (id: string) => {
    setPending(true)
    try {
      await endGroup(id)
      close()
    } catch (err) {
      reportError(err, 'Could not end the group')
    } finally {
      setPending(false)
    }
  }
  return (
    <Dialog
      open={group !== null}
      title={`End ${shown?.name ?? ''}?`}
      onClose={pending ? () => {} : close}
      footer={
        <>
          <Button variant="ghost" size="lg" autoFocus onClick={close} disabled={pending}>
            Cancel
          </Button>
          <Button
            variant="lit"
            size="lg"
            disabled={pending || !shown?.sessions.some((s) => s.source !== 'terminal')}
            onClick={() => shown && void end(shown.id)}
          >
            {pending ? 'Ending…' : 'End group'}
          </Button>
        </>
      }
    >
      <p className="fs-13 leading-[1.6] text-ink-600/92 [text-wrap:pretty]">{shown && endGroupQuestion(shown.sessions)}</p>
    </Dialog>
  )
}
