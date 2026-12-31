import type { HoustonSession } from '@orbital/shared/houston'
import { asksForHuman, isReadOnly, type ApiSession } from '../lib/types'
import { spacedAgo } from '../lib/devices'

/** The sessions a step can be pointed at by hand: those that run or can be written to, newest first. */
export function pickable(sessions: Record<string, ApiSession>): ApiSession[] {
  return Object.values(sessions)
    .filter((s) => s.status !== 'ended' && !isReadOnly(s) && s.setup == null)
    .sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0))
}

export function targetOf(session: ApiSession): HoustonSession {
  return {
    id: session.id,
    title: session.title,
    cwd: session.cwd,
    ...(session.machine ? { machine: { id: session.machine.id, name: session.machine.name } } : {}),
  }
}

/** What a session is doing, as the quiet words beside its name. */
export function stateWords(session: Pick<ApiSession, 'status' | 'lastAt' | 'pendingDecision' | 'harnessGate' | 'loginWait'>, now: number): string {
  switch (session.status) {
    case 'working':
      return 'working'
    case 'needs_input':
      return asksForHuman(session) ? 'waiting for your answer' : 'done, waiting for you'
    case 'ended':
      return 'ended'
    case 'idle': {
      const age = session.lastAt === null || session.lastAt === undefined ? '' : spacedAgo(session.lastAt, now)
      // Older than a month, the age is a date.
      return /^\d/.test(age) && /[mhd]$/.test(age) ? `idle for ${age}` : 'idle'
    }
  }
}
