import { copySetupPrompt, retrySetup, startWithoutWorktree } from '../store/setupActions'
import { discardLabel } from '../lib/setup'
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { detachSession, hasDesktopBridge } from '../lib/desktop'
import { machineOffline } from '../lib/devices'
import { offersHide } from '../lib/offlineHides'
import { copyPathOrReport, copySessionIdOrReport } from '../lib/errors'
import { primaryTag } from '../lib/primaryTag'
import { contextMenuGroups, type ContextAction } from '../lib/sessionContextMenu'
import { canGroup, groupsOf } from '../lib/galaxies'
import { canBecomeCrew, crewEnabled, leadsCrew } from '../lib/crew'
import { pauseCrew, useCrewStore } from '../store/crew'
import { addToGroup, drawsCrews, drawsGroups, pickWith, showCrew, takeOutOfGroup } from '../store/galaxies'
import { forkEnabled } from '../lib/experimental'
import { workingDirOf } from '../lib/types'
import { useSessionWorktree } from '../lib/useSessionWorktree'
import { removalOffered } from '../lib/worktree'
import { MOVE_TO_MAIN_CHECKOUT, folderName } from '../lib/relocation'
import { repoOfWorktreeDir } from '@orbital/shared/worktree'
import {
  askToClear,
  clearAsks,
  askToRename,
  askToTakeOver,
  changeTag,
  closeSessionMenu,
  moveToMainCheckout,
  openSessionMenu,
  regenerateName,
  useSessionActions,
  type SessionMenuSurface,
} from '../store/sessionActions'
import { askToHide, hideableWith } from '../store/offlineHides'
import { useOrbital } from '../store/store'
import { ContextMenu } from '../ui/ContextMenu'
import { MENU_SEPARATOR } from '../ui/Menu'
import type { MenuEntry, MenuItem } from '../ui/Menu'
import { PinGlyph } from '../ui/PinButton'
import { TagDot } from '../ui/TagDot'
import { ClearGlyph, CopyGlyph, DetachGlyph, EndGlyph, HideGlyph, IdCardGlyph, RefreshGlyph } from '../ui/UtilityButton'
import { MORE_MENU_PX } from './UtilityStrip'

/** The session menu's width when it offers Move to the main checkout (75d). */
const MOVE_MENU_PX = 300

/**
 * The session context menu (spec 2026-10-24-session-context-menu-design): a
 * right-click on a planet, a Desk card or a sidebar row opens a menu of what
 * can be done with that session, at the pointer, without opening it.
 *
 * `SessionMenuHost` is what makes a right-click mean anything: the targets
 * ask `useSessionMenu` for a handler, and get one only under a host. The
 * app mounts one; the website's demos render the same map and sidebar
 * without it, so there a right-click is the browser's, as before.
 */

/** Whether a host is mounted above — see `useSessionMenu`. */
const SessionMenuContext = createContext(false)

/** The pointer event a target hands over — DOM or r3f's native one. */
interface ContextPointer {
  clientX: number
  clientY: number
  preventDefault(): void
}

/**
 * The right-click handler for a target that stands for a session, or null
 * where no host is mounted (no handler, no menu, the browser's own menu
 * left alone). `onOpen` is what the menu's Open does — the target's own
 * left-click.
 */
export function useSessionMenu(
  from: SessionMenuSurface,
  onOpen: (id: string) => void,
): ((sessionId: string, e: ContextPointer) => void) | null {
  const hosted = useContext(SessionMenuContext)
  const latestOnOpen = useRef(onOpen)
  latestOnOpen.current = onOpen
  return useMemo(
    () =>
      hosted
        ? (sessionId: string, e: ContextPointer) => {
            e.preventDefault()
            openSessionMenu(sessionId, { x: e.clientX, y: e.clientY, from }, (id) => latestOnOpen.current(id))
          }
        : null,
    [hosted, from],
  )
}

/**
 * The session the open menu is about, when it was opened from `from` — its
 * planet or row holds its hover look meanwhile. Only there: a planet that
 * lit up for a menu opened in the sidebar would be motion nobody asked for.
 */
export function useSessionMenuSubject(from: SessionMenuSurface): string | null {
  return useSessionActions((s) => (s.menu?.from === from ? s.menu.sessionId : null))
}

export function SessionMenuHost({ children }: { children: ReactNode }) {
  const menu = useSessionActions((s) => s.menu)
  return (
    <SessionMenuContext.Provider value={true}>
      {children}
      {menu && (
        // Keyed on the point: a right-click elsewhere is a new opening, with
        // its rows back on the session's actions.
        <SessionMenu
          key={`${menu.sessionId}:${menu.x}:${menu.y}`}
          sessionId={menu.sessionId}
          at={{ x: menu.x, y: menu.y }}
          onOpen={menu.onOpen}
        />
      )}
    </SessionMenuContext.Provider>
  )
}

function SessionMenu({
  sessionId,
  at,
  onOpen,
}: {
  sessionId: string
  at: { x: number; y: number }
  onOpen: (id: string) => void
}) {
  const session = useOrbital((s) => s.sessions[sessionId])
  const tags = useOrbital(useShallow((s) => s.tags))
  const asksBeforeClear = useOrbital((s) => clearAsks(s, sessionId))
  // Only where the session's device serves the route: a member that names `fork-in` does (spec 2026-11-29-fork-and-handoff-design).
  const forks = useOrbital((s) => {
    if (!forkEnabled(s.settings)) return false
    const machine = s.sessions[sessionId]?.machine
    return !machine || s.remote?.group?.members?.find((m) => m.id === machine.id)?.forkIn === true
  })
  const offline = useOrbital((s) => {
    const it = s.sessions[sessionId]
    return it ? machineOffline(it, s.remote?.group?.members) : false
  })
  const hides = useOrbital((s) => {
    const it = s.sessions[sessionId]
    return it ? offersHide(it, s.remote?.group?.members) : false
  })
  // Its device has more to hide: the dialog asks which.
  const asksBeforeHide = useOrbital((s) => hides && hideableWith(s, sessionId) > 1)
  const retitling = useSessionActions((s) => s.retitling.includes(sessionId))
  const setSessionPinned = useOrbital((s) => s.setSessionPinned)
  // The groups shown, or null while the session cannot be in one.
  const sessions = useOrbital((s) => s.sessions)
  const settings = useOrbital((s) => s.settings)
  const groups = useMemo(
    () => (session && drawsGroups(settings) && canGroup(session) ? groupsOf(sessions, settings) : null),
    [session, sessions, settings],
  )
  /** Change tag and Add to group swap their list in for the actions, as the phone's sheet does. */
  const [view, setView] = useState<'actions' | 'tag' | 'group'>('actions')
  const from = useSessionActions((s) => s.menu?.from)
  const crewRow = session && crewEnabled(settings) ? (leadsCrew(session) ? 'leads' : canBecomeCrew(session) ? 'can' : null) : null
  // Remove worktree is listed for every worktree session and pressable once
  // the worktree is known to be removable — never while another session is in it (C3).
  const { state: worktree } = useSessionWorktree(session, true)
  const worktreeRemovable = removalOffered(worktree)

  // A session that leaves the store (deleted elsewhere) takes its menu with it.
  const gone = session === undefined
  useEffect(() => {
    if (gone) closeSessionMenu()
  }, [gone])
  if (!session) return null

  const tag = primaryTag(session.tagIds, tags)
  const pinned = session.pinnedAt != null
  const path = workingDirOf(session)
  const ownGroup = session.galaxy ? groups?.get(session.galaxy.id) : undefined

  function item(action: ContextAction, disabled: boolean): MenuItem {
    const id = sessionId
    switch (action) {
      case 'open':
        return { key: action, label: 'Open', disabled, onSelect: () => onOpen(id) }
      case 'detach':
        return { key: action, label: 'Open in new window', icon: <DetachGlyph />, disabled, onSelect: () => detachSession(id) }
      case 'rename':
        // The header's own mark beside the title it edits.
        return { key: action, label: 'Rename…', icon: '✎', disabled, onSelect: () => askToRename(id, onOpen) }
      case 'regenerate':
        return {
          key: action,
          label: 'Regenerate name',
          icon: <RefreshGlyph spinning={retitling} />,
          // As the header's button: one at a time.
          disabled: disabled || retitling,
          onSelect: () => regenerateName(id),
        }
      case 'tag':
        return { key: action, label: 'Change tag', icon: tag && <TagDot hue={tag.hue} />, disabled, keepsOpen: true, onSelect: () => setView('tag') }
      case 'group':
        return { key: action, label: ownGroup ? 'Move to group' : 'Add to group', disabled, keepsOpen: true, onSelect: () => setView('group') }
      case 'show-crew':
        return { key: action, label: 'Show on the map', disabled, onSelect: () => showCrew(id) }
      case 'make-crew':
        return { key: action, label: 'Make it a crew…', disabled, onSelect: () => useCrewStore.setState({ makingId: id }) }
      case 'pause-crew': {
        const paused = session?.crew?.paused != null
        return { key: action, label: paused ? 'Continue crew' : 'Pause crew', disabled, onSelect: () => void pauseCrew(id, !paused) }
      }
      case 'ungroup':
        return { key: action, label: 'Take out of group', detail: ownGroup?.name, disabled, onSelect: () => void takeOutOfGroup(id) }
      case 'pin':
        return {
          key: action,
          label: pinned ? 'Unpin' : 'Pin',
          icon: <PinGlyph size={24} pinned={pinned} />,
          disabled,
          onSelect: () => void setSessionPinned(id, !pinned),
        }
      case 'copy-path':
        return { key: action, label: 'Copy path', icon: <CopyGlyph />, disabled, onSelect: () => void copyPathOrReport(path) }
      case 'copy-id':
        return { key: action, label: 'Copy session ID', icon: <IdCardGlyph />, disabled, onSelect: () => void copySessionIdOrReport(id) }
      case 'takeover':
        return { key: action, label: 'Take over', disabled, onSelect: () => askToTakeOver(id) }
      case 'clear':
        return {
          key: action,
          // The ellipsis promises a dialog; with "don't ask again" set there is none.
          label: asksBeforeClear ? 'Clear and start over…' : 'Clear and start over',
          icon: <ClearGlyph />,
          disabled,
          onSelect: () => askToClear(id),
        }
      case 'fork':
        return { key: action, label: 'Fork…', disabled, onSelect: () => useOrbital.getState().setDialog('fork', id) }
      case 'handoff':
        return { key: action, label: 'Hand off…', disabled, onSelect: () => useOrbital.getState().setDialog('handoff', id) }
      case 'end':
        return { key: action, label: crewRow === 'leads' ? 'End crew…' : 'End session…', icon: <EndGlyph />, disabled, onSelect: () => useOrbital.getState().setDialog('end', id) }
      // A worktree launch that has not started (spec
      // 2026-11-09-worktree-setup-in-background-design): the block's ways out.
      case 'retry':
        return { key: action, label: 'Try again', icon: <RefreshGlyph />, disabled, onSelect: () => retrySetup(id) }
      case 'without-worktree':
        return { key: action, label: 'Start without a worktree…', disabled, onSelect: () => startWithoutWorktree(id) }
      case 'copy-prompt':
        return { key: action, label: 'Copy first prompt', icon: <CopyGlyph />, disabled, onSelect: () => void copySetupPrompt(id) }
      case 'error-log':
        return { key: action, label: 'Error log', disabled, onSelect: () => useOrbital.getState().setDialog('errors') }
      case 'discard':
        // The End dialog asks, in its discard words.
        return {
          key: action,
          label: session?.setup ? `${discardLabel(session.setup)}…` : 'Discard…',
          icon: <EndGlyph />,
          disabled,
          onSelect: () => useOrbital.getState().setDialog('end', id),
        }
      case 'hide':
        return {
          key: action,
          label: `Hide until the device is back${asksBeforeHide ? '…' : ''}`,
          icon: <HideGlyph />,
          disabled,
          onSelect: () => askToHide(id),
        }
      case 'move-to-repo':
        // 75d: acts at once, the repository named on the right.
        return {
          key: action, label: MOVE_TO_MAIN_CHECKOUT, disabled,
          detail: folderName(repoOfWorktreeDir(path)),
          onSelect: () => moveToMainCheckout(id),
        }
      case 'remove-worktree':
        return {
          key: action,
          label: 'Remove worktree…',
          disabled: disabled || !worktreeRemovable,
          onSelect: () => useOrbital.getState().setDialog('remove-worktree', id),
        }
    }
  }

  let entries: MenuEntry[]
  // 75d draws the row unshortened with the repository beside it; the 23c
  // width leaves no room for both once the icon column is counted.
  let moves = false
  if (view === 'tag') {
    entries = [
      { key: 'back', label: 'Back', icon: '‹', keepsOpen: true, onSelect: () => setView('actions') },
      MENU_SEPARATOR,
      { heading: 'Change tag' },
      ...tags.map(
        (t): MenuItem => ({
          key: `tag-${t.id}`,
          label: t.name,
          icon: <TagDot hue={t.hue} />,
          selected: t.id === tag?.id,
          onSelect: () => changeTag(sessionId, t.id),
        }),
      ),
    ]
  } else if (view === 'group') {
    // The groups with sessions of the same tag come first: the likely ones.
    const tagOf = (s: typeof session) => primaryTag(s.tagIds, tags)?.id
    const near = (g: { sessions: Array<typeof session> }) => (g.sessions.some((s) => tagOf(s) === tag?.id) ? 0 : 1)
    const others = [...(groups?.values() ?? [])]
      .filter((g) => g !== ownGroup)
      .sort((a, b) => near(a) - near(b) || a.name.localeCompare(b.name))
    entries = [
      { key: 'back', label: 'Back', icon: '‹', keepsOpen: true, onSelect: () => setView('actions') },
      MENU_SEPARATOR,
      ...others.map(
        (g): MenuItem => ({ key: `group-${g.id}`, label: g.name, onSelect: () => void addToGroup(g.id, [sessionId]) }),
      ),
      ...(others.length > 0 ? ([MENU_SEPARATOR] as const) : []),
      { key: 'new-group', label: 'New group…', onSelect: () => pickWith(sessionId) },
    ]
  } else {
    const rows = contextMenuGroups(session, {
      offline,
      detachable: hasDesktopBridge(),
      worktree: session.git?.worktree === true,
      forks,
      hides,
      crew: crewRow,
      crewOnMap: from === 'sidebar' && drawsCrews(settings),
      group: groups && (ownGroup ? 'in' : 'none'),
    })
    entries = []
    moves = rows.some((group) => group.some((row) => row.action === 'move-to-repo'))
    for (const [i, group] of rows.entries()) {
      if (i > 0) entries.push(MENU_SEPARATOR)
      for (const row of group) entries.push(item(row.action, row.disabled))
    }
  }

  return (
    <ContextMenu
      at={at}
      entries={entries}
      aria-label={`Actions for ${session.title || 'Untitled session'}`}
      onClose={closeSessionMenu}
      widthPx={moves ? MOVE_MENU_PX : MORE_MENU_PX}
      view={view}
    />
  )
}
