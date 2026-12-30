import { sessionModelLabel } from '../../lib/models'
import { formatTokens } from '../../lib/format'
import type { ApiSession, OrbitalModel, Tag } from '../../lib/types'
import { numberWord } from '../../lib/crew'
import type { MenuItem } from '../../lib/sessionMenu'
import { homePath } from '../../lib/format'
import { modeShapeOf } from '../../lib/providers'
import type { PermissionModeInfo } from '@orbital/shared/providers'

/**
 * The ⋯ sheet's logic (spec 2026-10-05-mobile-next § 4; canvas 10i, 10j):
 * what End's and Clear's confirms list, and when Rename may save. Which items
 * a session gets is `menuFor` in `lib/sessionMenu`, shared with the desktop's
 * context menu. Pure, so the components only draw it.
 */

/** A running task's age as canvas 10i prints it: "42m", "3h 04m". */
export function taskAge(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000))
  if (minutes < 60) return `${minutes}m`
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`
}

/**
 * End's "stops with it" lines (canvas 10i End confirm): the running subagents
 * as one count, then each running background task with its age. Empty when
 * nothing else runs, and the confirm then shows no list.
 */
export function endStopsLines(
  session: Pick<ApiSession, 'subagents' | 'backgroundTasks'>,
  now: number,
): string[] {
  const lines: string[] = []
  const agents = (session.subagents ?? []).filter((a) => a.state !== 'ended').length
  if (agents > 0) lines.push(`stops with it · ${agents} running subagent${agents === 1 ? '' : 's'}`)
  for (const task of session.backgroundTasks ?? []) {
    if (task.state !== 'running') continue
    lines.push(`stops with it · ▣ ${task.label} (${taskAge(now - task.startedAt)})`)
  }
  return lines
}

/**
 * Clear's "keeps" lines (canvas 10i Clear confirm): what the Mac carries into
 * the new session since Decision 7 — the folder, the tag(s), the model and
 * the permission mode, each the cleared session's own. A null model or mode
 * is the Mac's default and is named so, since the new session stays on it.
 * The context line closes the list when the session has measured one.
 */
export function clearKeepsLines(
  session: ApiSession,
  tags: readonly Tag[],
  models: OrbitalModel[],
  /** The modes of its provider, for a mode whose id is not what the user reads. */
  modes: readonly PermissionModeInfo[] = [],
): string[] {
  const tagNames = session.tagIds
    .map((id) => tags.find((t) => t.id === id)?.name)
    .filter((name): name is string => Boolean(name))
  const model = session.model == null ? 'default model' : sessionModelLabel(session, models)
  const mode = (modeShapeOf(modes) === 'square' && modes.find((m) => m.id === session.permissionMode)?.name) || (session.permissionMode ?? 'default mode')
  const lines = [`keeps · ${homePath(session.cwd)}`, `keeps · ${[...tagNames, model, mode].join(' · ')}`]
  if (session.contextUsedTokens != null) lines.push(`context · ${formatTokens(session.contextUsedTokens)} → 0`)
  return lines
}

export { carriesHarness } from '../../lib/harnessSession'

/**
 * The menu of a session that leads a crew: without what would leave its
 * members with nobody to answer to, which the Mac refuses.
 */
export const withoutLeaving = (items: readonly MenuItem[]): MenuItem[] =>
  items.filter((item) => item !== 'clear' && item !== 'handoff' && item !== 'move-to-repo')

/** What End does to a crew. The phone has no Undo to promise, which the desktop's question does. */
export function endCrewSentence({ members, working }: { members: number; working: number }): string {
  const who = members === 0 ? 'the lead' : members === 1 ? 'the lead and its one member' : `the lead and its ${numberWord(members)} members`
  const cut = working === 0 ? '' : ` ${working === 1 ? 'One member is' : `${numberWord(working)[0].toUpperCase()}${numberWord(working).slice(1)} members are`} working now, and that step is cut off.`
  return `Stops ${who} and moves the crew to Ended — the transcript stays readable there.${cut}`
}

/** Rename's Save (canvas 10j): a title with something in it, other than the one it has. */
export function canSaveTitle(draft: string, current: string): boolean {
  const next = draft.trim()
  return next.length > 0 && next !== current
}
