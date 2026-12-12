import { describe, expect, it } from 'vitest'
import { activeAfterClose, tabLabels, terminalChipTitle } from '../terminal/tabs'
import { parseTerminalChord, terminalChordOf, terminalClipboardKeyOf, terminalHandsToPage } from '../terminal/keys'
import { parseTerminalControl } from '../terminal/types'

const tab = (label: string, busy = false, exitCode: number | null = null) => ({ label, busy, exitCode })

describe('tabLabels', () => {
  it('numbers the second and later of equal labels, in tab order', () => {
    expect(tabLabels([tab('orbital'), tab('npm run dev'), tab('orbital'), tab('orbital')])).toEqual([
      'orbital',
      'npm run dev',
      'orbital 2',
      'orbital 3',
    ])
  })

  it('gives the number up when a tab stops sharing its label', () => {
    expect(tabLabels([tab('web'), tab('orbital')])).toEqual(['web', 'orbital'])
  })
})

describe('terminalChipTitle', () => {
  it('names what runs, never an exited tab', () => {
    const tabs = [tab('npm run dev', true), tab('orbital'), tab('vitest', true, 1)]
    expect(terminalChipTitle(tabs, '⌘T')).toBe('3 terminals · npm run dev running · ⌘T')
  })

  it('says one terminal in the singular, and nothing about running when nothing runs', () => {
    expect(terminalChipTitle([tab('orbital')], '⌘T')).toBe('1 terminal · ⌘T')
  })

  it('names a running tab by its numbered label', () => {
    expect(terminalChipTitle([tab('orbital'), tab('orbital', true)], '⌘T')).toBe(
      '2 terminals · orbital 2 running · ⌘T',
    )
  })
})

describe('activeAfterClose', () => {
  const ids = ['a', 'b', 'c']

  it('moves to the tab after the closed active one', () => {
    expect(activeAfterClose(ids, 'b', 'b')).toBe('c')
  })

  it('moves to the one before when the last tab closes', () => {
    expect(activeAfterClose(ids, 'c', 'c')).toBe('b')
  })

  it('keeps the active tab when another one closes', () => {
    expect(activeAfterClose(ids, 'a', 'c')).toBe('a')
  })

  it('leaves nothing active when the only tab closes', () => {
    expect(activeAfterClose(['a'], 'a', 'a')).toBeNull()
  })
})

describe('terminal chords', () => {
  const key = (k: string, code: string, mods: Partial<KeyboardEvent> = {}) => ({
    key: k,
    code,
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...mods,
  })

  it('reads ⌘⇧T and ⌘W by character and ⌘1–9 by position', () => {
    // Czech QWERTZ: the 1 key prints `+`.
    expect(terminalChordOf(key('T', 'KeyT', { shiftKey: true }))).toBe('new-tab')
    // Plain ⌘T is the toggle, left to the keymap.
    expect(terminalChordOf(key('t', 'KeyT'))).toBeNull()
    expect(terminalChordOf(key('w', 'KeyW'))).toBe('close-tab')
    expect(terminalChordOf(key('+', 'Digit1'))).toBe('tab-1')
    expect(terminalChordOf(key('W', 'KeyW', { shiftKey: true }))).toBeNull()
    expect(terminalChordOf(key('0', 'Digit0'))).toBeNull()
  })

  const plain = (k: string, code: string, mods: Partial<KeyboardEvent> = {}) => key(k, code, { metaKey: false, ...mods })

  it('reads Alt like ⌘ in Alt mode, and leaves everything else to the shell', () => {
    const ALT = { platform: 'win32', mode: 'alt' } as const
    expect(terminalChordOf(plain('T', 'KeyT', { altKey: true, shiftKey: true }), ALT)).toBe('new-tab')
    expect(terminalChordOf(plain('w', 'KeyW', { altKey: true }), ALT)).toBe('close-tab')
    expect(terminalChordOf(plain('+', 'Digit1', { altKey: true }), ALT)).toBe('tab-1')
    expect(terminalChordOf(plain('w', 'KeyW', { ctrlKey: true }), ALT)).toBeNull()
    // Alt+K goes to the page; Ctrl+C stays an interrupt; AltGr types a character.
    expect(terminalHandsToPage(plain('k', 'KeyK', { altKey: true }), ALT)).toBe(true)
    expect(terminalHandsToPage(plain('c', 'KeyC', { ctrlKey: true }), ALT)).toBe(false)
    expect(terminalHandsToPage(plain('@', 'KeyV', { ctrlKey: true, altKey: true }), ALT)).toBe(false)
    expect(terminalClipboardKeyOf(plain('C', 'KeyC', { ctrlKey: true, shiftKey: true }), ALT)).toBeNull()
  })

  it('keeps every Ctrl key for the shell in Ctrl mode, but the tab chords and copy/paste on Ctrl+Shift', () => {
    const CTRL = { platform: 'linux', mode: 'ctrl' } as const
    expect(terminalChordOf(plain('T', 'KeyT', { ctrlKey: true, shiftKey: true }), CTRL)).toBe('new-tab')
    expect(terminalChordOf(plain('W', 'KeyW', { ctrlKey: true, shiftKey: true }), CTRL)).toBe('close-tab')
    expect(terminalChordOf(plain('!', 'Digit1', { ctrlKey: true, shiftKey: true }), CTRL)).toBe('tab-1')
    expect(terminalChordOf(plain('w', 'KeyW', { ctrlKey: true }), CTRL)).toBeNull()
    expect(terminalHandsToPage(plain('w', 'KeyW', { ctrlKey: true }), CTRL)).toBe(false)
    expect(terminalHandsToPage(plain('k', 'KeyK', { ctrlKey: true }), CTRL)).toBe(false)
    expect(terminalHandsToPage(plain('W', 'KeyW', { ctrlKey: true, shiftKey: true }), CTRL)).toBe(true)
    expect(terminalClipboardKeyOf(plain('C', 'KeyC', { ctrlKey: true, shiftKey: true }), CTRL)).toBe('copy')
    expect(terminalClipboardKeyOf(plain('V', 'KeyV', { ctrlKey: true, shiftKey: true }), CTRL)).toBe('paste')
    expect(terminalHandsToPage(plain('C', 'KeyC', { ctrlKey: true, shiftKey: true }), CTRL)).toBe(true)
    expect(terminalHandsToPage(plain('c', 'KeyC', { ctrlKey: true }), CTRL)).toBe(false)
  })

  it('on the Mac hands every ⌘ key to the page, as before', () => {
    const MAC = { platform: 'darwin' } as const
    expect(terminalHandsToPage(key('k', 'KeyK'), MAC)).toBe(true)
    expect(terminalHandsToPage(plain('c', 'KeyC', { ctrlKey: true }), MAC)).toBe(false)
    expect(terminalClipboardKeyOf(key('C', 'KeyC', { shiftKey: true }), MAC)).toBeNull()
  })

  it('accepts only the chord names main sends', () => {
    expect(parseTerminalChord('tab-9')).toBe('tab-9')
    expect(parseTerminalChord('tab-0')).toBeNull()
    expect(parseTerminalChord('close-window')).toBeNull()
    expect(parseTerminalChord(3)).toBeNull()
  })
})

describe('parseTerminalControl', () => {
  it('reads the three control messages', () => {
    expect(parseTerminalControl('{"type":"exit","exitCode":137}')).toEqual({ type: 'exit', exitCode: 137 })
    expect(parseTerminalControl('{"type":"status","label":"vitest","busy":true}')).toEqual({
      type: 'status',
      label: 'vitest',
      busy: true,
    })
    expect(parseTerminalControl('{"type":"restart"}')).toEqual({ type: 'restart' })
  })

  it('drops anything else', () => {
    expect(parseTerminalControl('not json')).toBeNull()
    expect(parseTerminalControl('{"type":"exit"}')).toBeNull()
    expect(parseTerminalControl('null')).toBeNull()
  })
})
