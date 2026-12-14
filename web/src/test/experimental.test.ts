import { describe, expect, it } from 'vitest'
import { SESSION_NOTES_ENABLED_KEY, isRevealChord, sessionNotesShown } from '../lib/experimental'

const base = { metaKey: true, shiftKey: true, altKey: false, ctrlKey: false }

describe('isRevealChord', () => {
  it('matches ⌘⇧. by position, whatever the layout prints', () => {
    expect(isRevealChord({ ...base, key: '>', code: 'Period' })).toBe(true)
    // Czech QWERTZ: Shift+. prints a colon.
    expect(isRevealChord({ ...base, key: ':', code: 'Period' })).toBe(true)
  })

  it('ignores the key without both modifiers, or with extra ones', () => {
    expect(isRevealChord({ ...base, shiftKey: false, key: '.', code: 'Period' })).toBe(false)
    expect(isRevealChord({ ...base, metaKey: false, key: ':', code: 'Period' })).toBe(false)
    expect(isRevealChord({ ...base, altKey: true, key: ':', code: 'Period' })).toBe(false)
    expect(isRevealChord({ ...base, key: ':', code: 'Semicolon' })).toBe(false)
  })
})

describe('sessionNotesShown', () => {
  it('follows a stored switch, and without one any count the Mac sends, 0 included', () => {
    expect(sessionNotesShown({ [SESSION_NOTES_ENABLED_KEY]: 'true' }, null)).toBe(true)
    expect(sessionNotesShown({ [SESSION_NOTES_ENABLED_KEY]: 'false' }, 3)).toBe(false)
    // The last note deleted on a phone that never stored the switch: still shown, Undo stays.
    expect(sessionNotesShown({}, 0)).toBe(true)
    expect(sessionNotesShown({}, null)).toBe(false)
    expect(sessionNotesShown({}, undefined)).toBe(false)
  })
})
