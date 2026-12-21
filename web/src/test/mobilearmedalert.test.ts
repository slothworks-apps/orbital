import { describe, expect, it } from 'vitest'
import { shouldRing } from '../mobile/alert/ring'

const ring = { sessionId: 's1' }

describe('shouldRing (spec 2026-12-21-armed-alert-design § 6)', () => {
  it('rings in the background, whatever is on screen', () => {
    expect(shouldRing(ring, { active: false, viewing: 's1', played: false })).toBe(true)
  })

  it('rings in the foreground for a session that is not on screen', () => {
    expect(shouldRing(ring, { active: true, viewing: 's2', played: false })).toBe(true)
    expect(shouldRing(ring, { active: true, viewing: null, played: false })).toBe(true)
  })

  it('stays quiet while the session is on the screen of the app in front', () => {
    expect(shouldRing(ring, { active: true, viewing: 's1', played: false })).toBe(false)
  })

  it('plays one ring once', () => {
    expect(shouldRing(ring, { active: false, viewing: null, played: true })).toBe(false)
  })
})
