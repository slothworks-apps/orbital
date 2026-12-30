import { crewChip } from '../../lib/crew'
import type { ApiSession } from '../../lib/types'
import { useMobile } from '../state'
import { sessionSupports } from '../version'

/**
 * The lead's way to its members (canvas `Feature - Crew` 86h THE LEAD): how
 * many there are. Whether one waits is not repeated here, its request stands
 * above the composer. A proposal alone is no crew yet.
 */
export function MembersChip({ session }: { session: ApiSession }) {
  const openCrew = useMobile((s) => s.openCrew)
  const { crew } = session
  if (!crew || crew.members === 0 || !sessionSupports('crew', session.id)) return null
  return (
    <button type="button" onClick={() => openCrew(session.id)} className="flex h-11 shrink-0 items-center">
      <span className="flex h-[34px] items-center gap-2 whitespace-nowrap rounded-[9px] border border-line/22 bg-line/8 px-3 font-mono fs-11.5 text-ink-100">
        {crewChip({ members: crew.members, waiting: 0, paused: null })}
        <span aria-hidden>›</span>
      </span>
    </button>
  )
}
