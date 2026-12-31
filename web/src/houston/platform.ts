import type { HoustonMachine, HoustonView } from '@orbital/shared/houston'
import type { NewSessionPrefill } from '../lib/setup'

/** A device a session can start on. `machine` is absent on the device the window itself is on; the phone names every one. */
export type HoustonDevice = {
  machine?: HoustonMachine
  /** As New session knows it. */
  id: string
  label: string
}

/**
 * What only the window does for Houston, and does differently on the desktop
 * and on the phone: moving around, New session, the composer. Everything
 * else a step does goes through the routes both share (`run.ts`).
 */
export interface HoustonPlatform {
  /** The session on screen: "this session". */
  currentSession(): string | null
  openSession(id: string): void
  /** Why the view cannot be shown here, in words; null when it is. */
  openView(view: HoustonView): string | null
  /** New session with everything the form holds. */
  newSession(prefill: NewSessionPrefill): void
  newSessionWithPrompt(prompt: string): void
  /** The session's composer gets this text, unsent. */
  putInComposer(sessionId: string, text: string): void
  /** The machine Houston asks, as an error names it. */
  hostName(): string
  /** The devices a session can start on now, the one that answers first. */
  devices(): HoustonDevice[]
  /** Whether a notice can be shown while the field is closed. Without one the result waits in the field. */
  notices: boolean
}

let current: HoustonPlatform | null = null

export function setHoustonPlatform(platform: HoustonPlatform): void {
  current = platform
}

export function houstonPlatform(): HoustonPlatform {
  if (!current) throw new Error('Houston has no platform')
  return current
}
