import { useMemo } from 'react'
import { useCrew } from '../store/crew'
import { useOrbital } from '../store/store'
import type { CrewScene } from './sceneModel'
import { crewOfPlace } from './useGroupJump'

/** The crew whose inside a theme draws at `place` (`crewPlace`), read as it changes; null anywhere else. */
export function useCrewScene(place: string | null): CrewScene | null {
  const leadId = crewOfPlace(place)
  const crew = useCrew(useOrbital((s) => (leadId === null ? undefined : s.sessions[leadId])))
  const memberId = useOrbital((s) => (s.crewPanel?.sessionId === leadId ? s.crewPanel.memberId : null))
  return useMemo(() => (leadId === null ? null : { leadId, crew, memberId }), [leadId, crew, memberId])
}
