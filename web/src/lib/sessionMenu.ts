import { isKnownProvider, sessionHas } from '@orbital/shared/providers'
import { canTakeOver, setupStateKey, type ApiSession } from './types'

/**
 * Which actions a session offers, wherever it is offered them: the phone's ⋯
 * sheet (spec 2026-10-05-mobile-next § 4; canvas 10i, 10j) and the desktop's
 * context menu on a planet or a sidebar row (spec
 * 2026-10-24-session-context-menu-design), which adds its own openings around
 * this set rather than keeping a second one.
 */

/**
 * The sheet's rows, in the canvas's order: the reversible ones, a divider,
 * the deliberate ones. `retry` to `error-log` and `discard` are a worktree
 * launch's that has not started (canvas 66d).
 */
export type MenuItem =
  | 'rename'
  | 'tag'
  | 'pin'
  | 'retry'
  | 'without-worktree'
  | 'copy-prompt'
  | 'error-log'
  | 'takeover'
  | 'fork'
  | 'handoff'
  | 'move-to-repo'
  | 'clear'
  | 'end'
  | 'discard'

/** The deliberate rows, under the divider. */
export const DELIBERATE_ITEMS: ReadonlySet<MenuItem> = new Set(['takeover', 'handoff', 'clear', 'end', 'discard'])

/**
 * Move to the main checkout stands apart from both groups (canvas `Feature -
 * Move session folder` 75d): in the desktop menu under Copy path, in the
 * phone's sheet between dividers of its own, after Pin and before Clear.
 */
export const MOVE_ITEM: MenuItem = 'move-to-repo'

export interface MenuShape {
  items: MenuItem[]
  /** A terminal session's one line on where End and Clear live instead (10j TERMINAL). */
  terminalNote: boolean
  /** The Mac sleeps: every item waits for it, drawn but inert (10j MAC ASLEEP). */
  inert: boolean
}

/**
 * Rename, tag and pin are Orbital's own labels, so every session has them.
 * Clear and End act on the session itself: a terminal session never gets
 * either, ended or not (spec § 0); End is gone once the session has ended.
 * A terminal still running it gets Take over instead, when its Mac serves it
 * (spec 2026-10-21-take-over-terminal-session-design § The phone).
 * Asleep keeps the set and makes it inert, so the sheet still shows what it
 * would offer.
 *
 * A worktree launch that has not started has nothing to clear or end:
 * discarding it is its one deliberate row (spec
 * 2026-11-09-worktree-setup-in-background-design § Discard). While it is set
 * up, its labels work at once; once it failed, the ways out come first and
 * its labels wait for a session that runs (canvas 66d).
 */
export function menuFor(
  session: Pick<ApiSession, 'provider' | 'source' | 'status' | 'firstAt' | 'setup' | 'capabilities'>,
  asleep: boolean,
  macTakesOver = false,
  /**
   * Labs → Fork and handoff is on and the session's Mac serves it (spec
   * 2026-11-29-fork-and-handoff-design): every session forks, one Orbital
   * runs hands off too — a terminal's CLI is not Orbital's to end. Each only
   * where its provider can.
   */
  forks = false,
  /**
   * The session works in a linked worktree and its Mac serves the move (spec
   * 2026-12-08-move-a-session-to-another-folder-design): one Orbital runs
   * can move to the main checkout; a terminal's cannot be moved.
   */
  inWorktree = false,
  /**
   * It leads a crew (canvas `Feature - Crew` 86g): its members go by its
   * conversation and its folder, so it is not cleared, handed off or moved. A
   * fork leaves both where they are.
   */
  leads = false,
): MenuShape {
  // Canvas 84g: nothing is asked of an agent this Orbital does not know, a launch
  // that has not started included; its labels are Orbital's own.
  if (!isKnownProvider(session.provider)) return { items: ['rename', 'tag', 'pin'], terminalNote: false, inert: asleep }
  const setup = setupStateKey(session)
  // 66d `itemsPrep`: Copy first prompt waits for NOT STARTED and the discard dialog.
  if (setup === 'setting_up') return { items: ['rename', 'tag', 'pin', 'discard'], terminalNote: false, inert: asleep }
  if (setup === 'not_started') {
    return { items: ['retry', 'without-worktree', 'copy-prompt', 'error-log', 'pin', 'discard'], terminalNote: false, inert: asleep }
  }
  const items: MenuItem[] = ['rename', 'tag', 'pin']
  const terminal = session.source === 'terminal'
  if (forks && sessionHas(session, 'fork')) items.push('fork')
  if (!terminal) {
    // The handoff's summary is written by the session's own provider.
    if (forks && !leads && sessionHas(session, 'helperQueries')) items.push('handoff')
    if (inWorktree && !leads) items.push('move-to-repo')
    if (!leads) items.push('clear')
    if (session.status !== 'ended') items.push('end')
  } else if (macTakesOver && canTakeOver(session)) {
    items.push('takeover')
  }
  return { items, terminalNote: terminal, inert: asleep }
}
