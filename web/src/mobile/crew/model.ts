import { crewTree } from '@orbital/shared/crew'
import { crewChip, leadsCrew, type Crew, type Member } from '../../lib/crew'
import { sessionStateKey, type ApiSession } from '../../lib/types'

/** What the phone works out about a crew itself (spec 2026-12-29-crew-design § Phone; canvas `Feature - Crew` 86h). Pure. */

/**
 * The crew to show for a lead. A crew read earlier is not one any more once
 * the Mac stops naming it on the session: the switch was turned off there. A
 * read without a crew still counts, for the proposal that was refused.
 */
export function shownCrew(session: Pick<ApiSession, 'crew'>, read: Crew | undefined): Crew | undefined {
  return read && read.crew !== null && !session.crew ? undefined : read
}

/** The session a notice or a link opens: a member is not written to, so its lead. */
export const landsOn = (session: Pick<ApiSession, 'id' | 'crewLeadId'>): string => session.crewLeadId ?? session.id

export type ListedMember = Member & { depth: number }

/**
 * The members in the order of the list: each with those it started under it,
 * and whoever waits for the user on top. A third level's wait lifts the whole
 * branch, so it is never torn from the one it works for.
 */
export function listedMembers(crew: Crew): ListedMember[] {
  const branches: ListedMember[][] = []
  for (const member of crewTree(crew.members, crew.leadId)) {
    if (member.depth > 1 && branches.length > 0) branches.at(-1)!.push(member)
    else branches.push([member])
  }
  const waits = (branch: ListedMember[]) => branch.some((m) => m.state === 'waiting')
  return [...branches.filter(waits), ...branches.filter((b) => !waits(b))].flat()
}

/**
 * A crew's second line in the list: `crew · 10 members · needs your OK`. With
 * nothing to say about the user, whether it is done, and else its branch. A
 * session that only asks for a crew has nobody yet and stays an ordinary row
 * (`crewReason` says what it asks).
 */
export function crewListLine(session: ApiSession): string | null {
  const { crew } = session
  if (!crew || crew.members === 0) return null
  const key = sessionStateKey(session)
  const said = crew.waiting > 0 || crew.paused !== null
    ? null
    : key === 'done' || key === 'interrupted'
      ? 'done'
      : key === 'ended' ? 'ended' : (session.git?.ref ?? null)
  return ['crew', crewChip(crew), said].filter(Boolean).join(' · ')
}

/** What a session waits for when the crew it wants is all there is to answer. */
export const crewReason = (session: Pick<ApiSession, 'crew' | 'pendingDecision'>): string | null =>
  session.crew && !leadsCrew(session) && session.crew.waiting > 0 && !session.pendingDecision ? 'Proposes a crew · needs your OK' : null
