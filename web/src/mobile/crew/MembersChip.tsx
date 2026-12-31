import { crewChip, leadsCrew } from '../../lib/crew'
import type { ApiSession } from '../../lib/types'
import { Counter, CounterIcon } from '../session/Counter'
import { useMobile } from '../state'
import { sessionSupports } from '../version'

/**
 * The lead's only way to its members (canvas `Feature - Phone session header`
 * 89g): how many there are, last of the header's counters. Whether one waits
 * is not repeated here, its request stands above the composer (`Feature -
 * Crew` 86h). A proposal alone is no crew yet. With the Mac asleep it still
 * opens them, to read.
 */
export function MembersChip({ session }: { session: ApiSession }) {
  const openCrew = useMobile((s) => s.openCrew)
  const { crew } = session
  if (!crew || !leadsCrew(session) || crew.members === 0 || !sessionSupports('crew', session.id)) return null
  return (
    <Counter
      label={`${crewChip({ members: crew.members, waiting: 0, paused: null })}, opens a screen`}
      opens="screen"
      onPress={() => openCrew(session.id)}
    >
      <CounterIcon kind="members" />
      {crew.members}
    </Counter>
  )
}
