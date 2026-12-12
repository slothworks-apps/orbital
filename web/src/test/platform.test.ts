import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ThisDevice,
  isMac,
  markPhone,
  noClaudeExecutableLine,
  phoneReadsCtrlAsCmd,
  platform,
  platformAnswer,
  setPlatformForTests,
  showInFolderLabel,
  systemName,
  thisDevice,
} from '../lib/platform'
import { markDemo } from '../lib/demo'
import { chordLabel, editKeyLabel, matches, pasteImageHint, primaryHeld, shortcutLabel } from '../lib/keymap'
import { deviceOnlyLabel } from '../lib/settingsScope'

/**
 * The phone and the website's demos answer as the Mac, whatever their browser
 * reports: the phone's screens speak of the Mac they drive, and the demos show
 * the Mac app (spec 2026-12-12-windows-and-linux-desktop-design).
 */
describe('platformAnswer', () => {
  const linux = () => 'linux' as const

  it('is the Mac on the phone and in a demo, whatever the browser says', () => {
    expect(platformAnswer({ phone: true, demo: false }, undefined, linux)).toBe('darwin')
    expect(platformAnswer({ phone: false, demo: true }, undefined, linux)).toBe('darwin')
    expect(platformAnswer({ phone: false, demo: true }, { platform: 'win32' }, linux)).toBe('darwin')
  })

  it('asks the shell, then the browser, anywhere else', () => {
    expect(platformAnswer({ phone: false, demo: false }, { platform: 'win32' }, linux)).toBe('win32')
    expect(platformAnswer({ phone: false, demo: false }, undefined, linux)).toBe('linux')
  })
})

describe('the phone, on an Android browser', () => {
  const original = navigator.platform
  beforeEach(() => {
    Object.defineProperty(window.navigator, 'platform', { value: 'Linux armv8l', configurable: true })
    setPlatformForTests(null)
    markPhone()
  })
  afterEach(() => {
    markPhone(false)
    Object.defineProperty(window.navigator, 'platform', { value: original, configurable: true })
    setPlatformForTests(null)
  })

  it('answers as the Mac, so its words and glyphs are what they were before Windows and Linux', () => {
    expect(platform()).toBe('darwin')
    expect(isMac()).toBe(true)
    expect([thisDevice(), ThisDevice(), systemName(), showInFolderLabel(), deviceOnlyLabel()]).toEqual([
      'this Mac',
      'This Mac',
      'macOS',
      'Show in Finder',
      'THIS MAC ONLY',
    ])
    expect(noClaudeExecutableLine()).toBe('Orbital knows no Claude Code executable on this Mac.')
    expect([chordLabel('shift+Enter'), editKeyLabel('v'), pasteImageHint(), shortcutLabel('global.search')]).toEqual([
      '⇧⏎',
      '⌘V',
      ' · ⌘V paste image',
      '⌘K',
    ])
  })

  it('reads ⌘ from a hardware keyboard’s Ctrl, as the keymap always did off macOS', () => {
    expect(phoneReadsCtrlAsCmd()).toBe(true)
    const ctrlK = { key: 'k', code: 'KeyK', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false }
    expect(matches('meta+k', ctrlK)).toBe(true)
    expect(primaryHeld(ctrlK)).toBe(true)
    expect(primaryHeld({ metaKey: false, ctrlKey: false, altKey: true })).toBe(false)
  })
})

describe('a demo on the website, in a Windows browser', () => {
  const original = navigator.platform
  beforeEach(() => {
    Object.defineProperty(window.navigator, 'platform', { value: 'Win32', configurable: true })
    setPlatformForTests(null)
    markDemo()
  })
  afterEach(() => {
    markDemo(false)
    Object.defineProperty(window.navigator, 'platform', { value: original, configurable: true })
    setPlatformForTests(null)
  })

  it('renders as the Mac', () => {
    expect(platform()).toBe('darwin')
    expect(shortcutLabel('global.new-session')).toBe('⌘N')
    expect(thisDevice()).toBe('this Mac')
  })
})
