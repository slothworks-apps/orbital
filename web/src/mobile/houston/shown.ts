import { houstonEnabled } from '../../lib/experimental'
import { useOrbital } from '../../store/store'
import { useMobile } from '../state'
import { defaultSupports } from '../version'

/**
 * Whether the phone shows Houston: switched on in Labs, and served by the
 * device that would answer now. The switch is the group's and can be read
 * from another member, so it alone says nothing of that device.
 */
export function useHoustonShown(): boolean {
  const on = useOrbital((s) => houstonEnabled(s.settings))
  const serves = useMobile((s) => defaultSupports('houston', s.macVersion))
  return on && serves
}
