import { GALAXY_MIN_SESSIONS } from '@orbital/shared/galaxies'
import { galaxiesEnabled } from '../lib/galaxies'
import type { ApiSession } from '../lib/types'
import type { GroupKey, SessionGroup } from './sessionList'

/** A row of the list: a session, or a group with those of its sessions the list holds. */
export type ListRow = { kind: 'session'; session: ApiSession } | { kind: 'group'; id: string; name: string; sessions: ApiSession[] }

export interface ListSection {
  key: GroupKey
  rows: ListRow[]
}

/**
 * Folds each group of sessions into one row (spec 2026-12-29-crew-design §
 * Phone). The list is cut by what a session needs, and a group's sessions
 * need different things: its row stands in the most urgent section any of
 * them is in, where the first of them stood, and takes the others with it.
 *
 * `held` is every session, before any filter: a group stays one when the
 * filter leaves a single session of it. `groupsOf` in `lib/galaxies` does the
 * same for the desktop, where a session of another device is left out; here
 * every session is another device's.
 */
export function foldGroups(
  sections: readonly SessionGroup[],
  held: readonly ApiSession[],
  settings: Record<string, string>,
): ListSection[] {
  const sizes = new Map<string, number>()
  if (galaxiesEnabled(settings)) {
    for (const { galaxy, status } of held) {
      if (galaxy && status !== 'ended') sizes.set(galaxy.id, (sizes.get(galaxy.id) ?? 0) + 1)
    }
  }
  const at = new Map<string, Extract<ListRow, { kind: 'group' }>>()
  return sections
    .map(({ key, sessions }) => {
      const rows: ListRow[] = []
      for (const session of sessions) {
        const { galaxy } = session
        if (!galaxy || session.status === 'ended' || (sizes.get(galaxy.id) ?? 0) < GALAXY_MIN_SESSIONS) {
          rows.push({ kind: 'session', session })
          continue
        }
        const row = at.get(galaxy.id)
        if (row) {
          row.sessions.push(session)
          continue
        }
        const made = { kind: 'group' as const, id: galaxy.id, name: galaxy.name, sessions: [session] }
        at.set(galaxy.id, made)
        rows.push(made)
      }
      return { key, rows }
    })
    .filter(({ rows }) => rows.length > 0)
}
