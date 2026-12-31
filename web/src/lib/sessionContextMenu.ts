import { canPauseCrew } from './crew'
import { DELIBERATE_ITEMS, MOVE_ITEM, menuFor } from './sessionMenu'
import { canAsk } from './providers'
import type { ApiSession } from './types'

/**
 * Which rows a session's context menu draws (spec
 * 2026-10-24-session-context-menu-design § The session menu). Pure, so the
 * menu only draws it.
 */

export type ContextAction =
  | 'open'
  | 'detach'
  | 'rename'
  | 'regenerate'
  | 'tag'
  | 'pin'
  | 'show-crew'
  | 'make-crew'
  | 'pause-crew'
  | 'group'
  | 'ungroup'
  | 'retry'
  | 'without-worktree'
  | 'copy-prompt'
  | 'error-log'
  | 'copy-path'
  | 'copy-id'
  | 'takeover'
  | 'fork'
  | 'handoff'
  | 'move-to-repo'
  | 'clear'
  | 'end'
  | 'discard'
  | 'hide'
  | 'remove-worktree'

export interface ContextRow {
  action: ContextAction
  /** Drawn but inert: the session's machine is offline. */
  disabled: boolean
}

export interface ContextMenuOptions {
  /** The session's machine is offline (`machineOffline`). */
  offline: boolean
  /** Open in new window is on offer here — the desktop's main window, as the header's detach. */
  detachable: boolean
  /**
   * The session works in a linked worktree: Move to the main checkout follows
   * Copy path (canvas `Feature - Move session folder` 75d) and Remove worktree
   * closes the deliberate group (spec 2026-11-02-work-in-a-worktree-design § Where it is
   * offered, 3). Whether it can be removed now is the caller's to say.
   */
  worktree?: boolean
  /** Groups are on and this session can be in one (`canGroup`), and whether it is in one that is shown. */
  group?: 'none' | 'in' | null
  /**
   * It leads a crew (`leads`), or can be made to (`can`): canvas `Feature -
   * Crew` 86e, 86g. What a lead's menu leaves out is `menuFor`'s, and
   * its worktree is not removed under its members.
   */
  crew?: 'leads' | 'can' | null
  /** The menu is on a list, from where a crew's inside is shown on the map. */
  crewOnMap?: boolean
  /** Labs → Fork and handoff is on (spec 2026-11-29-fork-and-handoff-design). */
  forks?: boolean
  /**
   * Hide until the session's offline device is back (`offersHide`): in the
   * place of what ends the session, which that device would have to do.
   */
  hides?: boolean
}

/** What an offline machine's session can still do: nothing of it is asked of that machine. */
const NEEDS_NO_MACHINE: ReadonlySet<ContextAction> = new Set(['open', 'copy-path', 'copy-id', 'hide'])

/** The rows Hide stands in for. */
const HIDE_REPLACES: ReadonlySet<ContextAction> = new Set(['clear', 'end', 'discard'])

/**
 * Three groups, the phone's ⋯ sheet's order with the desktop's openings in
 * front: the openings, the reversible actions, the deliberate ones. Which of
 * rename, tag, pin, take over, clear and end a session gets is `menuFor`'s —
 * the phone's rule, not a second one; the desktop adds Regenerate name after
 * Rename, and Copy session ID and Copy path at the end of its group. Take over is offered under
 * the header's own condition, which asks nothing of the Mac's version.
 * An empty group is left out.
 */
export function contextMenuGroups(
  session: Pick<ApiSession, 'provider' | 'source' | 'status' | 'firstAt' | 'setup' | 'capabilities' | 'crew' | 'crewLeadId'>,
  { offline, detachable, worktree = false, forks = false, hides = false, group = null, crew = null, crewOnMap = false }: ContextMenuOptions,
): ContextRow[][] {
  const leads = crew === 'leads'
  const { items } = menuFor(session, offline, true, forks, worktree, leads)
  const openings: ContextAction[] = detachable ? ['open', 'detach'] : ['open']
  if (leads && crewOnMap) openings.push('show-crew')
  const labels: ContextAction[] = []
  // A session still setting up names its branch with its first call, so
  // there is nothing to regenerate from yet.
  const regenerates = (!session.setup || session.setup.phase === 'ready') && canAsk(session, 'helperQueries')
  for (const item of items) {
    if (item === 'rename') labels.push(...(regenerates ? (['rename', 'regenerate'] as const) : (['rename'] as const)))
    else if (item !== MOVE_ITEM && !DELIBERATE_ITEMS.has(item)) labels.push(item)
  }
  if (crew === 'can') labels.push('make-crew')
  if (leads && canPauseCrew(session)) labels.push('pause-crew')
  if (group) labels.push('group')
  if (group === 'in') labels.push('ungroup')
  // 79f: the id leads the copy items — the menu is about the session, the
  // path belongs to its folder. It is on the row already, so it needs no machine.
  labels.push('copy-id', 'copy-path')
  // 75d: under Copy path, with the repository named on the right.
  if (items.includes(MOVE_ITEM)) labels.push(MOVE_ITEM)
  const deliberate: ContextAction[] = items.filter((item) => DELIBERATE_ITEMS.has(item) && !(hides && HIDE_REPLACES.has(item)))
  if (hides) deliberate.push('hide')
  if (worktree && !leads) deliberate.push('remove-worktree')
  return [openings, labels, deliberate]
    .filter((group) => group.length > 0)
    .map((group) => group.map((action) => ({ action, disabled: offline && !NEEDS_NO_MACHINE.has(action) })))
}
