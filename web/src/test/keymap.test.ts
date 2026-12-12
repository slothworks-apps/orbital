import { describe, it, expect } from 'vitest'
import type { KeyboardEventLike } from '../lib/keymap'
import {
  COMMANDS,
  SCOPES,
  accelerator,
  bindingCount,
  chordGlyphs,
  chordLabel,
  command,
  digitFromEvent,
  editKeyLabel,
  elsewhereHeld,
  gestureLabel,
  isTypingTarget,
  keymapGroups,
  matches,
  menuCommands,
  parseChord,
  primaryHeld,
  scopeCount,
  shortcutLabel,
} from '../lib/keymap'

const MAC = { platform: 'darwin' } as const

/** A forbidden punctuation key per rule 3 — no default chord may use these. */
const FORBIDDEN_KEYS = ['/', '[', ']', '-', '=', ';', "'"]

function event(overrides: Partial<KeyboardEventLike>): KeyboardEventLike {
  return {
    key: '',
    code: '',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...overrides,
  }
}

describe('parseChord', () => {
  it('splits modifiers from the key part', () => {
    expect(parseChord('meta+shift+n')).toEqual({ mods: new Set(['meta', 'shift']), key: 'n' })
    expect(parseChord('Escape')).toEqual({ mods: new Set(), key: 'Escape' })
    expect(parseChord('meta+,')).toEqual({ mods: new Set(['meta']), key: ',' })
  })

  it('parses every COMMANDS chord', () => {
    for (const cmd of COMMANDS) {
      for (const chord of cmd.chords) {
        expect(() => parseChord(chord)).not.toThrow()
      }
    }
  })
})

describe('matches', () => {
  it('matches a QWERTZ-style event where the physical key differs from the letter', () => {
    // code: 'KeyY' but the layout prints 'z' — meta+z matches on e.key, not e.code.
    const e = event({ key: 'z', code: 'KeyY', metaKey: true })
    expect(matches('meta+z', e, MAC)).toBe(true)
  })

  it('matches a digit chord by e.code even when e.key prints a different character', () => {
    // Czech layout: the "1" key prints '+' without Shift.
    const e = event({ key: '+', code: 'Digit1', metaKey: true })
    expect(matches('meta+Digit1', e, MAC)).toBe(true)
  })

  it('matches the backquote chord on either key a Mac ISO keyboard may report', () => {
    // The terminal's ⌃` on a Czech layout, where the key prints a dead accent.
    for (const code of ['Backquote', 'IntlBackslash']) {
      expect(matches('ctrl+Backquote', event({ key: 'Dead', code, ctrlKey: true }), MAC)).toBe(true)
    }
    expect(matches('ctrl+Backquote', event({ key: '`', code: 'Quote', ctrlKey: true }), MAC)).toBe(false)
    expect(chordLabel('ctrl+Backquote')).toBe('⌃`')
  })

  it('matches shift+letter arriving as the upper-case key', () => {
    const e = event({ key: 'N', code: 'KeyN', metaKey: true, shiftKey: true })
    expect(matches('meta+shift+n', e, MAC)).toBe(true)
  })

  it('misses when an extra modifier is held', () => {
    const e = event({ key: 'n', code: 'KeyN', metaKey: true, altKey: true })
    expect(matches('meta+n', e, MAC)).toBe(false)
  })

  it('ctrl+shift+Tab matches only ctrlKey, not metaKey', () => {
    const withCtrl = event({ key: 'Tab', code: 'Tab', ctrlKey: true, shiftKey: true })
    expect(matches('ctrl+shift+Tab', withCtrl, MAC)).toBe(true)

    const withMetaToo = event({ key: 'Tab', code: 'Tab', ctrlKey: true, shiftKey: true, metaKey: true })
    expect(matches('ctrl+shift+Tab', withMetaToo, MAC)).toBe(false)
  })

  it('on macOS a bare Ctrl+N is never Cmd+N', () => {
    const e = event({ key: 'n', code: 'KeyN', ctrlKey: true })
    expect(matches('meta+n', e, MAC)).toBe(false)
  })
})

describe('matches off the Mac', () => {
  const ALT = { platform: 'linux', mode: 'alt' } as const
  const CTRL = { platform: 'linux', mode: 'ctrl' } as const

  // The spec's table: meta is the Shortcut modifier, alt the other of the two,
  // ctrl stays Ctrl, shift stays Shift.
  it.each([
    ['meta+k', { key: 'k', code: 'KeyK', altKey: true }, ALT, true],
    ['meta+k', { key: 'k', code: 'KeyK', ctrlKey: true }, ALT, false],
    ['meta+k', { key: 'k', code: 'KeyK', ctrlKey: true }, CTRL, true],
    ['meta+k', { key: 'k', code: 'KeyK', altKey: true }, CTRL, false],
    ['alt+Enter', { key: 'Enter', code: 'Enter', ctrlKey: true }, ALT, true],
    ['alt+Enter', { key: 'Enter', code: 'Enter', altKey: true }, ALT, false],
    ['alt+Enter', { key: 'Enter', code: 'Enter', altKey: true }, CTRL, true],
    ['ctrl+Tab', { key: 'Tab', code: 'Tab', ctrlKey: true }, ALT, true],
    ['ctrl+Tab', { key: 'Tab', code: 'Tab', ctrlKey: true }, CTRL, true],
    ['ctrl+shift+Tab', { key: 'Tab', code: 'Tab', ctrlKey: true, shiftKey: true }, ALT, true],
    ['meta+shift+n', { key: 'N', code: 'KeyN', altKey: true, shiftKey: true }, ALT, true],
    ['meta+shift+n', { key: 'N', code: 'KeyN', ctrlKey: true, shiftKey: true }, CTRL, true],
    ['meta+Digit1', { key: '+', code: 'Digit1', altKey: true }, ALT, true],
    ['meta+Enter', { key: 'Enter', code: 'Enter', ctrlKey: true }, CTRL, true],
  ] as const)('%s on %o in %o is %s', (chord, overrides, ctx, expected) => {
    expect(matches(chord, event(overrides), ctx)).toBe(expected)
  })

  it('never matches with the Windows key held', () => {
    expect(matches('meta+k', event({ key: 'k', code: 'KeyK', metaKey: true }), ALT)).toBe(false)
    expect(matches('meta+k', event({ key: 'k', code: 'KeyK', metaKey: true, altKey: true }), ALT)).toBe(false)
  })

  it('takes AltGr for a character, never a chord', () => {
    // Windows reports AltGr as Ctrl and Alt together; a Czech layout types @ with it.
    const winAltGr = event({ key: 'v', code: 'KeyV', ctrlKey: true, altKey: true })
    expect(matches('meta+v', winAltGr, ALT)).toBe(false)
    expect(matches('alt+v', winAltGr, ALT)).toBe(false)
    expect(matches('meta+v', winAltGr, CTRL)).toBe(false)
    // Linux reports its own AltGraph state, with Alt alone.
    const altGraph = event({ key: '@', code: 'KeyV', altKey: true, getModifierState: (k) => k === 'AltGraph' })
    expect(matches('meta+v', altGraph, ALT)).toBe(false)
    expect(primaryHeld(altGraph, ALT)).toBe(false)
    expect(elsewhereHeld(winAltGr, CTRL)).toBe(false)
  })

  it('primaryHeld and elsewhereHeld follow the platform and the mode', () => {
    const alt = event({ altKey: true })
    const ctrl = event({ ctrlKey: true })
    const meta = event({ metaKey: true })
    expect([primaryHeld(meta, MAC), elsewhereHeld(alt, MAC), primaryHeld(ctrl, MAC)]).toEqual([true, true, false])
    expect([primaryHeld(alt, ALT), elsewhereHeld(ctrl, ALT), primaryHeld(ctrl, ALT)]).toEqual([true, true, false])
    expect([primaryHeld(ctrl, CTRL), elsewhereHeld(alt, CTRL), primaryHeld(alt, CTRL)]).toEqual([true, true, false])
    expect(primaryHeld(meta, ALT)).toBe(false)
  })
})

describe('digitFromEvent', () => {
  it('reads Digit1..Digit9 from e.code', () => {
    expect(digitFromEvent(event({ code: 'Digit1' }))).toBe(1)
    expect(digitFromEvent(event({ code: 'Digit9' }))).toBe(9)
  })

  it('reads Numpad1..Numpad9 as the same digits', () => {
    expect(digitFromEvent(event({ code: 'Numpad1' }))).toBe(1)
    expect(digitFromEvent(event({ code: 'Numpad9' }))).toBe(9)
    expect(digitFromEvent(event({ code: 'Numpad0' }))).toBeNull()
  })

  it('is null for anything else', () => {
    expect(digitFromEvent(event({ code: 'Digit0' }))).toBeNull()
    expect(digitFromEvent(event({ code: 'KeyN' }))).toBeNull()
    expect(digitFromEvent(event({ code: '' }))).toBeNull()
  })
})

describe('isTypingTarget', () => {
  it('is true for INPUT, TEXTAREA and contentEditable', () => {
    expect(isTypingTarget(document.createElement('input'))).toBe(true)
    expect(isTypingTarget(document.createElement('textarea'))).toBe(true)
    const div = document.createElement('div')
    Object.defineProperty(div, 'isContentEditable', { value: true })
    expect(isTypingTarget(div)).toBe(true)
  })

  it('is false for a plain element or null', () => {
    // jsdom leaves `isContentEditable` `undefined` rather than `false` on a
    // plain element, so this checks falsiness, not strict `false`.
    expect(isTypingTarget(document.createElement('div'))).toBeFalsy()
    expect(isTypingTarget(null)).toBe(false)
  })
})

describe('chordGlyphs / chordLabel / accelerator', () => {
  it.each([
    ['meta+shift+n', ['⌘', '⇧', 'N'], '⌘⇧N', 'CmdOrCtrl+Shift+N'],
    ['ctrl+shift+Tab', ['⌃', '⇧', '⇥'], '⌃⇧⇥', 'Ctrl+Shift+Tab'],
    ['meta+Digit2', ['⌘', '2'], '⌘2', 'CmdOrCtrl+2'],
    ['meta+,', ['⌘', ','], '⌘,', 'CmdOrCtrl+,'],
    ['Escape', ['esc'], 'esc', 'Escape'],
  ] as const)('%s', (chord, glyphs, label, accel) => {
    expect(chordGlyphs(chord)).toEqual(glyphs)
    expect(chordLabel(chord)).toBe(label)
    expect(accelerator(chord)).toBe(accel)
  })
})

describe('keymapGroups', () => {
  it('yields every scope in SCOPES order for an empty query', () => {
    const groups = keymapGroups('')
    expect(groups.map((g) => g.scope)).toEqual(SCOPES.map((s) => s.scope))
    expect(groups).toHaveLength(7)
  })

  it('narrows to one group with one row for a label match', () => {
    const groups = keymapGroups('fit')
    expect(groups).toHaveLength(1)
    expect(groups[0].scope).toBe('map')
    expect(groups[0].rows).toHaveLength(1)
    expect(groups[0].rows[0].id).toBe('map.fit')
  })

  it('matches a glyph query against the cycling rows', () => {
    const groups = keymapGroups('⌃')
    const ids = groups.flatMap((g) => g.rows.map((r) => r.id))
    expect(ids).toContain('global.next-session')
    expect(ids).toContain('global.previous-session')
  })

  it('yields no groups for a query that matches nothing', () => {
    expect(keymapGroups('zzzzzz-no-match')).toEqual([])
  })
  it('lists the keys of a switched-off feature, marked as off', () => {
    const note = (settings: Record<string, string>, id: string) =>
      keymapGroups('', settings).flatMap((g) => g.rows).find((r) => r.id === id)?.note
    expect(note({}, 'terminal.toggle')).toBe('the first press starts a shell · off in Settings')
    expect(note({}, 'session.harness')).toBe('opens or closes it · off in Settings')
    expect(keymapGroups('', {}).map((g) => g.scope)).toContain('terminal')
    expect(scopeCount()).toBe(SCOPES.length)
    expect(bindingCount()).toBe(COMMANDS.length)
    expect(note({ terminal_enabled: 'true' }, 'terminal.toggle')).toBe('the first press starts a shell')
    expect(keymapGroups('off in settings', {}).flatMap((g) => g.rows).length).toBeGreaterThan(0)
  })

  it('drops a switched-off feature from the desktop menu', () => {
    expect(menuCommands({}).map((item) => item.id)).not.toContain('session.harness')
    expect(menuCommands({ harness_enabled: 'true' }).map((item) => item.id)).toContain('session.harness')
  })
})

describe('COMMANDS', () => {
  it('has unique ids', () => {
    const ids = COMMANDS.map((c) => c.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('uses no forbidden punctuation key', () => {
    for (const cmd of COMMANDS) {
      for (const chord of cmd.chords) {
        const { key } = parseChord(chord)
        expect(FORBIDDEN_KEYS).not.toContain(key)
      }
    }
  })
})

describe('menuCommands', () => {
  const items = menuCommands()
  const MENU_ORDER = ['File', 'Session', 'View', 'Window']

  it('holds exactly the commands with a menu', () => {
    expect(new Set(items.map((item) => item.id))).toEqual(
      new Set(COMMANDS.filter((c) => c.menu).map((c) => c.id))
    )
    expect(items).toHaveLength(COMMANDS.filter((c) => c.menu).length)
  })

  it('is sorted by menu, then by order', () => {
    const sorted = [...items].sort(
      (a, b) => MENU_ORDER.indexOf(a.menu) - MENU_ORDER.indexOf(b.menu) || a.order - b.order
    )
    expect(items).toEqual(sorted)
  })

  it('gives every item an accelerator, an id main accepts, and whileTyping as registerAccelerator', () => {
    for (const item of items) {
      const cmd = command(item.id)
      expect(item.accelerator).not.toBe('')
      expect(item.accelerator).toBe(accelerator(cmd.chords[0]))
      // desktop/src/lib/appMenu.ts's parseMenuCommands drops any other id.
      expect(item.id).toMatch(/^[a-z]+\.[a-z-]+$/)
      expect(item.registerAccelerator).toBe(cmd.whileTyping)
      expect({ menu: item.menu, order: item.order }).toEqual(cmd.menu)
    }
  })
})

describe('command', () => {
  it('returns the command by id', () => {
    expect(command('map.fit').label).toBe('Fit the map')
  })

  it('throws on an unknown id', () => {
    expect(() => command('nope')).toThrow()
  })
})

describe('digitFromEvent off the Mac', () => {
  it('drops numpad digits with Alt on Windows in Alt mode, where Alt+numpad types a character code', () => {
    const numpad = event({ code: 'Numpad3', altKey: true })
    expect(digitFromEvent(numpad, { platform: 'win32', mode: 'alt' })).toBeNull()
    expect(digitFromEvent(numpad, { platform: 'win32', mode: 'ctrl' })).toBe(3)
    expect(digitFromEvent(numpad, { platform: 'linux', mode: 'alt' })).toBe(3)
    expect(digitFromEvent(event({ code: 'Digit3', altKey: true }), { platform: 'win32', mode: 'alt' })).toBe(3)
    expect(digitFromEvent(event({ code: 'Numpad3' }), { platform: 'win32', mode: 'alt' })).toBe(3)
  })
})

describe('labels and accelerators off the Mac', () => {
  const ALT = { platform: 'win32', mode: 'alt' } as const
  const CTRL = { platform: 'linux', mode: 'ctrl' } as const

  it.each([
    ['meta+k', 'Alt+K', 'Ctrl+K'],
    ['meta+shift+n', 'Alt+Shift+N', 'Ctrl+Shift+N'],
    ['alt+Enter', 'Ctrl+Enter', 'Alt+Enter'],
    ['ctrl+shift+Tab', 'Ctrl+Shift+Tab', 'Ctrl+Shift+Tab'],
    ['shift+Tab', 'Shift+Tab', 'Shift+Tab'],
    ['meta+Backspace', 'Alt+Backspace', 'Ctrl+Backspace'],
    ['Enter', 'Enter', 'Enter'],
  ] as const)('%s reads %s in Alt mode, %s in Ctrl mode', (chord, alt, ctrl) => {
    expect(chordLabel(chord, ALT)).toBe(alt)
    expect(chordLabel(chord, CTRL)).toBe(ctrl)
  })

  it.each([
    ['meta+shift+n', 'Alt+Shift+N', 'Ctrl+Shift+N'],
    ['meta+Digit2', 'Alt+2', 'Ctrl+2'],
    ['ctrl+Tab', 'Ctrl+Tab', 'Ctrl+Tab'],
    ['alt+Enter', 'Ctrl+Enter', 'Alt+Enter'],
  ] as const)('accelerator %s is %s / %s', (chord, alt, ctrl) => {
    expect(accelerator(chord, ALT)).toBe(alt)
    expect(accelerator(chord, CTRL)).toBe(ctrl)
  })

  it('builds the menu with the mode', () => {
    const search = (ctx: typeof ALT | typeof CTRL) => menuCommands(undefined, ctx).find((i) => i.id === 'global.search')
    expect(search(ALT)?.accelerator).toBe('Alt+K')
    expect(search(CTRL)?.accelerator).toBe('Ctrl+K')
  })

  it('names the gesture and the editing keys', () => {
    expect(gestureLabel({ modifier: 'alt', action: 'click' }, MAC)).toBe('⌥-click')
    expect(gestureLabel({ modifier: 'alt', action: 'click' }, ALT)).toBe('Ctrl-click')
    expect(gestureLabel({ modifier: 'alt', action: 'click' }, CTRL)).toBe('Alt-click')
    // The system's own editing keys: Ctrl in both modes.
    expect([editKeyLabel('c', MAC), editKeyLabel('c', ALT), editKeyLabel('c', CTRL)]).toEqual(['⌘C', 'Ctrl+C', 'Ctrl+C'])
  })

  it('gives the keys of a focused terminal Shift on top in Ctrl mode only', () => {
    expect(shortcutLabel('terminal.close-tab', MAC)).toBe('⌘W')
    expect(shortcutLabel('terminal.close-tab', ALT)).toBe('Alt+W')
    expect(shortcutLabel('terminal.close-tab', CTRL)).toBe('Ctrl+Shift+W')
    const pick = (ctx: object) =>
      keymapGroups('', undefined, ctx).flatMap((g) => g.rows).find((r) => r.id === 'terminal.pick-tab')?.caps
    expect(pick(MAC)).toEqual([['⌘1–9']])
    expect(pick(ALT)).toEqual([['Alt+1–9']])
    expect(pick(CTRL)).toEqual([['Ctrl+Shift+1–9']])
  })

  it('leaves the Mac exactly as it was', () => {
    expect(chordLabel('meta+shift+n', MAC)).toBe('⌘⇧N')
    expect(accelerator('meta+shift+n', MAC)).toBe('CmdOrCtrl+Shift+N')
    expect(accelerator('alt+Enter', MAC)).toBe('Alt+Enter')
    const row = keymapGroups('', undefined, MAC).flatMap((g) => g.rows).find((r) => r.id === 'files.open-path-in-ide')
    expect(row?.gesture).toBe('⌥-click')
  })
})
