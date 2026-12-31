import { useMemo } from 'react'
import { crewEnabled, readsCrew, withCrewRows, type Crew } from '../../lib/crew'
import type { ApiSession, ChatMessage } from '../../lib/types'
import { useCrewOf, useCrewStore } from '../../store/crew'
import { useOrbital } from '../../store/store'
import { useSessionReady } from '../useDevice'
import { sessionSupports } from '../version'
import { shownCrew } from './model'

/**
 * The crew `session` leads, as the desktop's `useCrew` gives it: read when
 * shown and whenever it changes, from the device the session runs on. A lead
 * is asked by its own `crew`, since the settings the phone holds are one
 * device's and the crew may run on another.
 */
export function usePhoneCrew(session: ApiSession | undefined): Crew | undefined {
  const on = useOrbital((s) => crewEnabled(s.settings))
  const ready = useSessionReady(session?.id ?? null)
  const id = session && readsCrew(session) && (on || session.crew) && sessionSupports('crew', session.id) ? session.id : undefined
  const read = useCrewOf(id, session?.crew?.rev, ready)
  return session && id ? shownCrew(session, read) : undefined
}

const NO_ANSWERS: never[] = []

/** The transcript with the crew's own lines in it, back to the oldest message held. */
export function useCrewRows(id: string, crew: Crew | undefined, messages: ChatMessage[], exhausted: boolean): ChatMessage[] {
  const answers = useCrewStore((s) => s.answers[id] ?? NO_ANSWERS)
  return useMemo(() => {
    if (!crew) return messages
    const first = exhausted ? undefined : messages.find((m) => m.timestamp)?.timestamp
    return withCrewRows(messages, crew.proposals, answers, first ? Date.parse(first) : null)
  }, [crew, answers, messages, exhausted])
}
