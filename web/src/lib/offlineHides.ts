import { deviceChips, deviceOf, machineOffline } from './devices'
import { isListable } from './harnessSession'
import type { ApiSession, GroupMember } from './types'

/**
 * Sessions of an offline device hidden until it is back (spec
 * 2026-12-30-hide-offline-sessions-design). A hide is only the time it was
 * made: it holds while the device is offline and was last heard from before
 * then, so a device that came back and left again shows its sessions without
 * anything having had to clear the hide meanwhile (ADR
 * a-hide-of-an-offline-device-is-a-timestamp).
 */

/** The setting that holds the hides, per device: JSON of `OfflineHides`. */
export const OFFLINE_HIDES_KEY = 'hidden_offline_sessions'

export interface OfflineHides {
  /** When each session was hidden on its own, by session id. */
  sessions: Record<string, number>
  /** When all of a device's sessions were hidden, by device id. */
  devices: Record<string, number>
}

type Settings = Record<string, string>
type Hideable = Pick<ApiSession, 'id' | 'machine'>
type Sessions = Readonly<Record<string, ApiSession>>

const NONE: OfflineHides = { sessions: {}, devices: {} }

function times(value: unknown): Record<string, number> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).filter((e): e is [string, number] => Number.isFinite(e[1])))
}

function parse(raw: string): OfflineHides {
  try {
    const value = JSON.parse(raw) as { sessions?: unknown; devices?: unknown } | null
    return { sessions: times(value?.sessions), devices: times(value?.devices) }
  } catch {
    return NONE
  }
}

let last: { raw: string; hides: OfflineHides } | null = null

/** The stored hides. The last value read is kept: list selectors ask on every store change. */
export function offlineHides(settings: Settings | undefined): OfflineHides {
  const raw = settings?.[OFFLINE_HIDES_KEY]
  if (!raw) return NONE
  if (last?.raw !== raw) last = { raw, hides: parse(raw) }
  return last.hides
}

/** Whether a hide made `at` still holds for the session: its device has not been back since. */
function holds(session: Hideable, at: number | undefined): boolean {
  return at !== undefined && machineOffline(session) && (session.machine?.asOf ?? 0) <= at
}

/** Whether the session is hidden now, on its own or with its whole device. */
export function isHiddenOffline(session: Hideable, hides: OfflineHides): boolean {
  if (!session.machine) return false
  return holds(session, hides.sessions[session.id]) || holds(session, hides.devices[session.machine.id])
}

/** Every session hidden now. Free while nothing is: list selectors ask on every store change. */
export function hiddenSessions(sessions: Sessions, hides: OfflineHides): ApiSession[] {
  if (Object.keys(hides.sessions).length === 0 && Object.keys(hides.devices).length === 0) return []
  return Object.values(sessions).filter((s) => isHiddenOffline(s, hides))
}

/**
 * Whether Hide is offered: a session that has not ended, on a device that is
 * offline and has a chip, since the chip is the way to bring it back early.
 */
export function offersHide(
  session: Pick<ApiSession, 'machine' | 'status'>,
  members: GroupMember[] | undefined,
): boolean {
  const machine = session.machine
  if (!machine || !machineOffline(session) || session.status === 'ended') return false
  return deviceChips(members).some((chip) => chip.id === machine.id)
}

/** The sessions of a device Hide could still take away: what the dialog counts. */
export function hideableOn(sessions: Sessions, deviceId: string, hides: OfflineHides): ApiSession[] {
  return Object.values(sessions).filter(
    (s) => s.machine?.id === deviceId && machineOffline(s) && s.status !== 'ended' && isListable(s) && !isHiddenOffline(s, hides),
  )
}

/** What a device's chip says of its hides (canvas 87e). */
export interface DeviceHides {
  /** How many sessions that have not ended are hidden; the ended ones Hide all takes along are not counted. */
  count: number
  /** Nothing that has not ended is left to see, whether hidden one by one or with the whole device. */
  all: boolean
}

/** `DeviceHides` of every device that hides anything. */
export function hidesByDevice(sessions: Sessions, hides: OfflineHides): Record<string, DeviceHides> {
  const out: Record<string, DeviceHides> = {}
  for (const session of hiddenSessions(sessions, hides)) {
    if (session.status === 'ended' || !isListable(session)) continue
    const id = deviceOf(session)
    out[id] = { count: (out[id]?.count ?? 0) + 1, all: false }
  }
  for (const [id, device] of Object.entries(out)) device.all = hideableOn(sessions, id, hides).length === 0
  return out
}

/** How long a hide is kept whose session this window does not know. */
const UNKNOWN_KEPT_MS = 90 * 24 * 60 * 60 * 1000

/**
 * The hides that are not over; the rest are dropped at the next write. A
 * session missing here says nothing of its device (its provider may be switched
 * off), so its hide stays, until it is `UNKNOWN_KEPT_MS` old.
 */
function current(hides: OfflineHides, sessions: Sessions, now: number): OfflineHides {
  const keep = (at: number, known: ApiSession[]) =>
    known.length > 0 ? known.some((s) => holds(s, at)) : now - at < UNKNOWN_KEPT_MS
  const all = Object.values(sessions)
  return {
    sessions: Object.fromEntries(
      Object.entries(hides.sessions).filter(([id, at]) => keep(at, sessions[id] ? [sessions[id]] : [])),
    ),
    devices: Object.fromEntries(
      Object.entries(hides.devices).filter(([id, at]) => keep(at, all.filter((s) => s.machine?.id === id))),
    ),
  }
}

/** What is hidden or shown again: one session, or everything of a device. */
export type HideTarget = { session: string } | { device: string }

/** The setting's value with `target` hidden `now`. */
export function withHidden(settings: Settings, sessions: Sessions, target: HideTarget, now: number): string {
  const { sessions: ids, devices } = current(offlineHides(settings), sessions, now)
  // Never before the device was last heard from, or the hide would not hold.
  const heard = Object.values(sessions)
    .filter((s) => ('session' in target ? s.id === target.session : s.machine?.id === target.device))
    .map((s) => s.machine?.asOf ?? 0)
  const at = Math.max(now, ...heard)
  if ('session' in target) ids[target.session] = at
  else devices[target.device] = at
  return JSON.stringify({ sessions: ids, devices })
}

/** The setting's value with one hide taken back; sessions of the device hidden on their own stay so. */
export function withHideUndone(settings: Settings, sessions: Sessions, target: HideTarget, now = Date.now()): string {
  const hides = current(offlineHides(settings), sessions, now)
  if ('session' in target) delete hides.sessions[target.session]
  else delete hides.devices[target.device]
  return JSON.stringify(hides)
}

/** The setting's value with everything of a device shown again, however it was hidden. */
export function withDeviceShown(settings: Settings, sessions: Sessions, deviceId: string, now = Date.now()): string {
  const hides = current(offlineHides(settings), sessions, now)
  delete hides.devices[deviceId]
  for (const id of Object.keys(hides.sessions)) if (sessions[id]?.machine?.id === deviceId) delete hides.sessions[id]
  return JSON.stringify(hides)
}
