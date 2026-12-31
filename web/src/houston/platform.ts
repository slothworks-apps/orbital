import type { HoustonMachine, HoustonView } from '@orbital/shared/houston'
import type { NewSessionPrefill } from '../lib/setup'

/** A device a session can start on. `machine` is absent on the one that answers Houston. */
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
  openView(view: HoustonView): void
  /** New session with everything the form holds. */
  newSession(prefill: NewSessionPrefill): void
  newSessionWithPrompt(prompt: string): void
  /** The text into the session's composer, unsent. */
  putInComposer(sessionId: string, text: string): void
  /** The machine Houston asks, as an error names it. */
  hostName(): string
  /** The devices a session can start on now, the one that answers first. */
  devices(): HoustonDevice[]
}

let current: HoustonPlatform | null = null

export function setHoustonPlatform(platform: HoustonPlatform): void {
  current = platform
}

export function houstonPlatform(): HoustonPlatform {
  if (!current) throw new Error('Houston has no platform')
  return current
}
