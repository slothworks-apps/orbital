/**
 * The keymap: every keyboard shortcut Orbital knows, declared once (spec:
 * 2026-09-23-shortcuts-design § 2, § 3). Pure module, no React, no DOM
 * beyond `KeyboardEvent`'s shape — the dispatcher, the Electron menu and the
 * Settings pane (later tasks) all read from `COMMANDS` rather than each
 * hard-coding its own chords.
 *
 * Rule 2 (letters bind by character, digits by position): ⌘ does not change
 * the character a key produces, so a letter chord is matched on `e.key`
 * (lower-cased) and a digit chord on `e.code`, which is what keeps ⌘1 on
 * the physical "1" key on a Czech layout, where Shift-less digits print
 * `+ ě š č ř ž ý á í é`.
 */

import type { MenuCommand } from './desktop'
import { harnessEnabled, houstonEnabled, progressListEnabled, terminalEnabled } from './experimental'
import { phoneReadsCtrlAsCmd, platform, type Platform } from './platform'

export type Scope = 'global' | 'map' | 'session' | 'composer' | 'dialogs' | 'files' | 'terminal'

/** 'meta+shift+n', 'ctrl+shift+Tab', 'meta+Digit2', 'meta+,', 'Enter', 'alt+Enter' */
export type Chord = string

export type Modifier = 'meta' | 'shift' | 'alt' | 'ctrl'

/**
 * Off the Mac, the key that stands in for ⌘: Alt (the default) or Ctrl.
 * Per device; the Mac ignores it (adr alt-stands-in-for-cmd-off-the-mac).
 */
export type ShortcutModifier = 'alt' | 'ctrl'
export const SHORTCUT_MODIFIER_KEY = 'shortcut_modifier'

export function shortcutModifierOf(settings: Record<string, string | undefined>): ShortcutModifier {
  return rememberedShortcutModifier(settings[SHORTCUT_MODIFIER_KEY])
}

/** Where a window remembers the mode for the windows that load no settings (a detached session's). */
export const SHORTCUT_MODIFIER_STORAGE_KEY = 'orbital.shortcutModifier'

export function rememberedShortcutModifier(value: string | null | undefined): ShortcutModifier {
  return value === 'ctrl' ? 'ctrl' : 'alt'
}

export type KeyboardEventLike = Pick<
  KeyboardEvent,
  'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'
> & { getModifierState?: (key: 'AltGraph') => boolean }

/** A click with a modifier held, in the chords' terms. */
export type Gesture = { modifier: Modifier; action: 'click' }

export interface Command {
  id: string
  label: string
  scope: Scope
  /** [0] is primary; any further chord prints muted after `/` in the pane. */
  chords: Chord[]
  /** The caps to print instead of the chords, one string per cap (rule: `dialogs.pick`'s nine digits). */
  display?: string[]
  /** The key part to print in place of the primary chord's, keeping its modifiers (`terminal.pick-tab`'s '1–9'). */
  displayKey?: string
  /** The pane's small line under the label. */
  note?: string
  whileTyping: boolean
  /** Where it appears in the Electron menu, if anywhere. */
  menu?: { menu: 'File' | 'Session' | 'View' | 'Window'; order: number }
  /**
   * Display-only rows: the key is handled by a component with `matches` or
   * `digitFromEvent` directly (composer ⏎, dialog ⏎, question digits) or by
   * the escape layer. The dispatcher never fires these.
   */
  local?: true
  /** A pointer gesture drawn as a dashed cap, e.g. '⌥-click' (`gestureLabel`). */
  gesture?: Gesture
  /**
   * The feature switch the command belongs to. While it is off the command is
   * left out of the menu, where it would do nothing, but stays in the
   * Shortcuts pane marked as off, so the feature can be found. Experimental
   * features get no command at all: they show nowhere outside their switch.
   */
  feature?: 'harness' | 'terminal' | 'progress' | 'houston'
}

type Settings = Record<string, string | undefined>

/**
 * Whether `cmd`'s feature is switched on. Without `settings` every command
 * counts — the keymap read as a whole, as its own tests read it.
 */
function available(cmd: Command, settings?: Settings): boolean {
  if (!settings || !cmd.feature) return true
  switch (cmd.feature) {
    case 'harness':
      return harnessEnabled(settings)
    case 'terminal':
      return terminalEnabled(settings)
    case 'progress':
      return progressListEnabled(settings)
    case 'houston':
      return houstonEnabled(settings)
  }
}

export const SCOPES: readonly { scope: Scope; title: string; when: string }[] = [
  { scope: 'global', title: 'GLOBAL', when: 'anywhere in the app' },
  { scope: 'map', title: 'MAP', when: 'nothing selected, focus on the canvas' },
  { scope: 'session', title: 'SESSION', when: 'a session is selected' },
  { scope: 'composer', title: 'COMPOSER', when: 'caret in the input' },
  { scope: 'dialogs', title: 'DIALOGS & CARDS', when: 'a dialog or a question is up' },
  { scope: 'files', title: 'FILES', when: 'a file is open' },
  { scope: 'terminal', title: 'TERMINAL', when: 'the terminal has focus' },
]

export const COMMANDS: readonly Command[] = [
  {
    id: 'global.new-session',
    label: 'New session',
    scope: 'global',
    chords: ['meta+n'],
    whileTyping: true,
    menu: { menu: 'File', order: 1 },
  },
  {
    id: 'global.search',
    label: 'Search sessions',
    scope: 'global',
    chords: ['meta+k'],
    whileTyping: true,
    menu: { menu: 'View', order: 3 },
  },
  {
    // ⌘⇧K, not 88b's ⌘J, which has been Next session needing input since the
    // shortcuts spec; beside Search's ⌘K, as the two buttons sit beside each other.
    id: 'global.houston',
    label: 'Houston',
    scope: 'global',
    chords: ['meta+shift+k'],
    whileTyping: true,
    menu: { menu: 'View', order: 5 },
    note: 'opens or closes it',
    feature: 'houston',
  },
  {
    id: 'global.sidebar',
    label: 'Toggle sidebar',
    scope: 'global',
    chords: ['meta+b'],
    whileTyping: true,
    menu: { menu: 'View', order: 2 },
  },
  {
    id: 'global.settings',
    label: 'Settings',
    scope: 'global',
    chords: ['meta+,'],
    whileTyping: true,
  },
  {
    id: 'global.errors',
    label: 'Error log',
    scope: 'global',
    chords: ['meta+shift+e'],
    whileTyping: true,
    menu: { menu: 'View', order: 4 },
  },
  {
    id: 'global.map',
    label: 'Map',
    scope: 'global',
    chords: ['meta+Digit1'],
    whileTyping: true,
    menu: { menu: 'Window', order: 1 },
  },
  {
    id: 'global.stats',
    label: 'Stats',
    scope: 'global',
    chords: ['meta+Digit2'],
    whileTyping: true,
    menu: { menu: 'Window', order: 2 },
  },
  {
    id: 'global.up',
    label: 'Up one level',
    scope: 'global',
    chords: ['meta+ArrowUp'],
    whileTyping: false,
    note: 'the parent crumb of the page bar',
  },
  {
    id: 'global.next-session',
    label: 'Next session',
    scope: 'global',
    chords: ['ctrl+Tab'],
    whileTyping: true,
    menu: { menu: 'Window', order: 3 },
    note: 'sidebar order, wraps',
  },
  {
    id: 'global.previous-session',
    label: 'Previous session',
    scope: 'global',
    chords: ['ctrl+shift+Tab'],
    whileTyping: true,
    menu: { menu: 'Window', order: 4 },
  },
  {
    id: 'global.next-needs-input',
    label: 'Next session needing input',
    scope: 'global',
    chords: ['meta+j'],
    whileTyping: true,
    menu: { menu: 'Window', order: 5 },
    note: 'wraps · nothing when none is waiting',
  },
  {
    id: 'map.fit',
    label: 'Fit the map',
    scope: 'map',
    chords: ['meta+f'],
    whileTyping: true,
    menu: { menu: 'View', order: 1 },
  },
  {
    id: 'map.deselect',
    label: 'Deselect',
    scope: 'map',
    chords: ['Escape'],
    whileTyping: false,
    local: true,
  },
  {
    id: 'session.interrupt',
    label: 'Interrupt the run',
    scope: 'session',
    chords: ['meta+.'],
    whileTyping: false,
    menu: { menu: 'Session', order: 1 },
  },
  {
    id: 'session.clear',
    label: 'Clear and start over',
    scope: 'session',
    chords: ['meta+shift+n'],
    whileTyping: true,
    menu: { menu: 'Session', order: 2 },
    note: 'asks first unless Confirm before Clear is off',
  },
  {
    id: 'session.end',
    label: 'End session',
    scope: 'session',
    chords: ['meta+Backspace'],
    whileTyping: false,
    menu: { menu: 'Session', order: 3 },
    note: 'asks first',
  },
  {
    id: 'session.pin',
    label: 'Pin / unpin',
    scope: 'session',
    chords: ['meta+p'],
    whileTyping: true,
    menu: { menu: 'Session', order: 4 },
  },
  {
    // Canvas `Feature - Jump to bottom` 43e, Triggers: the indicator's
    // action, from the transcript or the composer.
    id: 'session.latest',
    label: 'Jump to latest',
    scope: 'session',
    chords: ['meta+ArrowDown'],
    whileTyping: true,
    note: 'while the transcript is scrolled up',
  },
  {
    id: 'session.model',
    label: 'Switch model',
    scope: 'session',
    chords: ['meta+shift+m'],
    whileTyping: true,
    menu: { menu: 'Session', order: 6 },
  },
  {
    id: 'session.detach',
    label: 'Open in new window',
    scope: 'session',
    chords: ['meta+shift+d'],
    whileTyping: true,
    menu: { menu: 'Session', order: 7 },
    note: 'desktop app only',
  },
  {
    // ⌘⇧H, not 30a-d's ⌥H: ⌥ with a letter types a character on the Czech
    // layout, and ⌘H is macOS's Hide (spec 2026-10-02-harness-redesign-design
    // § Overruled).
    id: 'session.harness',
    label: 'Harness panel',
    scope: 'session',
    chords: ['meta+shift+h'],
    whileTyping: true,
    menu: { menu: 'Session', order: 8 },
    note: 'opens or closes it',
    feature: 'harness',
  },
  {
    // ⌘⇧P, not 67a's ⌥P, for ⌘⇧H's reason: ⌥ with a letter types a
    // character on the Czech layout (spec 2026-11-09-progress-list-design).
    id: 'session.progress',
    label: 'Progress list',
    scope: 'session',
    chords: ['meta+shift+p'],
    whileTyping: true,
    menu: { menu: 'Session', order: 9 },
    note: 'opens or closes it · only with a list',
    feature: 'progress',
  },
  {
    // Canvas `Feature - Media` 24b draws ⇧⌘M, but that has been Switch model
    // since the shortcuts spec; G for gallery instead. A letter, so it binds
    // by character, which holds on the Czech layout (rule 2).
    id: 'session.media',
    label: 'Media gallery',
    scope: 'session',
    chords: ['meta+shift+g'],
    whileTyping: true,
    note: 'opens or closes it · only with media',
  },
  {
    // Spec 2026-10-05-embedded-terminal-design § Keys. ⌘T rather than the
    // original ⌃`, whose key is a dead accent on the Czech layout; changing a
    // tag gave the chord up. A focused terminal hands it back to the page.
    id: 'terminal.toggle',
    label: 'Show or hide the terminal',
    scope: 'session',
    chords: ['meta+t'],
    whileTyping: true,
    note: 'the first press starts a shell',
    feature: 'terminal',
  },
  {
    id: 'composer.send',
    label: 'Send',
    scope: 'composer',
    chords: ['Enter'],
    whileTyping: true,
    local: true,
  },
  {
    id: 'composer.newline',
    label: 'Newline',
    scope: 'composer',
    chords: ['shift+Enter'],
    whileTyping: true,
    local: true,
  },
  {
    id: 'composer.start',
    label: 'Start session',
    scope: 'composer',
    chords: ['meta+Enter'],
    whileTyping: true,
    local: true,
    note: 'new-session dialog',
  },
  {
    // Canvas 44f "Keyboard": one shortcut that steps through the Claude
    // directories, never one per directory — the monogram is a label, not a
    // key. A letter, so it binds by character (adr
    // cmd-is-orbitals-modifier-and-digits-bind-by-position).
    id: 'composer.next-claude-dir',
    label: 'Next profile',
    scope: 'composer',
    chords: ['meta+d'],
    whileTyping: true,
    local: true,
    note: 'new-session dialog · two or more profiles',
  },
  {
    id: 'dialogs.confirm',
    label: 'Confirm',
    scope: 'dialogs',
    chords: ['Enter'],
    whileTyping: true,
    local: true,
  },
  {
    id: 'dialogs.close',
    label: 'Close · step back',
    scope: 'dialogs',
    chords: ['Escape'],
    whileTyping: true,
    local: true,
    note: 'never ends a running session',
  },
  {
    id: 'dialogs.pick',
    label: 'Pick an answer',
    scope: 'dialogs',
    chords: [
      'Digit1',
      'Digit2',
      'Digit3',
      'Digit4',
      'Digit5',
      'Digit6',
      'Digit7',
      'Digit8',
      'Digit9',
    ],
    display: ['1–9'],
    whileTyping: true,
    local: true,
  },
  {
    id: 'dialogs.move',
    label: 'Move between answers',
    scope: 'dialogs',
    chords: ['ArrowUp', 'ArrowDown'],
    display: ['↑ ↓'],
    whileTyping: true,
    local: true,
  },
  {
    id: 'files.open-in-ide',
    label: 'Open in IDE',
    scope: 'files',
    chords: ['alt+Enter'],
    whileTyping: true,
    local: true,
    note: 'file viewer',
  },
  // A focused terminal's own keys (spec § Keys). They shadow the window's ⌘W
  // and ⌘1 only while the terminal has focus, which the desktop's main
  // process decides ahead of the menu (`desktop/src/lib/terminalKeys.ts`), so
  // the dispatcher never matches them: display-only rows.
  {
    id: 'terminal.new-tab',
    label: 'New terminal tab',
    scope: 'terminal',
    chords: ['meta+shift+t'],
    whileTyping: true,
    local: true,
    feature: 'terminal',
  },
  {
    id: 'terminal.close-tab',
    label: 'Close terminal tab',
    scope: 'terminal',
    chords: ['meta+w'],
    whileTyping: true,
    local: true,
    feature: 'terminal',
    note: 'asks first while something runs in it',
  },
  {
    id: 'terminal.pick-tab',
    label: 'Pick a terminal tab',
    scope: 'terminal',
    chords: [
      'meta+Digit1',
      'meta+Digit2',
      'meta+Digit3',
      'meta+Digit4',
      'meta+Digit5',
      'meta+Digit6',
      'meta+Digit7',
      'meta+Digit8',
      'meta+Digit9',
    ],
    displayKey: '1–9',
    whileTyping: true,
    local: true,
    feature: 'terminal',
  },
  {
    id: 'files.open-path-in-ide',
    label: 'Open path in IDE',
    scope: 'files',
    chords: [],
    whileTyping: true,
    local: true,
    gesture: { modifier: 'alt', action: 'click' },
  },
]

const MODIFIERS: readonly Modifier[] = ['meta', 'shift', 'alt', 'ctrl']

/** Splits a chord string into its modifier set and key part; order in the string does not matter. */
export function parseChord(chord: Chord): { mods: Set<Modifier>; key: string } {
  const parts = chord.split('+')
  const key = parts[parts.length - 1]
  const mods = new Set<Modifier>()
  for (const part of parts.slice(0, -1)) {
    if (!(MODIFIERS as readonly string[]).includes(part)) {
      throw new Error(`Unknown modifier "${part}" in chord "${chord}"`)
    }
    mods.add(part as Modifier)
  }
  return { mods, key }
}

/**
 * What a key event's modifiers mean depends on the platform and, off the Mac,
 * on the Shortcut modifier setting (spec 2026-12-12-windows-and-linux-desktop
 * -design § Shortcuts off the Mac, adr alt-stands-in-for-cmd-off-the-mac).
 * The pure functions below take it as an argument; their defaults read the
 * page's platform and the mode `setShortcutModifier` last set.
 */
export type KeyContext = {
  platform: Platform
  mode: ShortcutModifier
  /**
   * The phone's hardware keyboard, read as before Windows and Linux: its
   * screens print the Mac's glyphs (`platform` is `darwin` there), but on a
   * phone that is no Mac ⌘ is read from Ctrl, as the keymap always did
   * off macOS (`phoneReadsCtrlAsCmd`).
   */
  ctrlIsMeta?: boolean
}

let currentMode: ShortcutModifier = 'alt'

/** Follows the setting; `main.tsx` calls it at startup and whenever it changes. */
export function setShortcutModifier(mode: ShortcutModifier): void {
  currentMode = mode
}

/** The page's own context, with any field a caller (a test) overrides. */
export function keyContext(over: Partial<KeyContext> = {}): KeyContext {
  return {
    platform: over.platform ?? platform(),
    mode: over.mode ?? currentMode,
    ctrlIsMeta: over.ctrlIsMeta ?? (over.platform === undefined && phoneReadsCtrlAsCmd()),
  }
}

/** A physical modifier key, as a `KeyboardEvent` reports it. */
type Physical = 'Meta' | 'Control' | 'Alt' | 'Shift'

/**
 * The physical key each chord modifier stands for. On the Mac they are what
 * they say (rule 2: Ctrl+N is caret-down in a macOS text field, so ⌃ never
 * stands in for ⌘ there). Off it `meta` is Orbital's modifier (Alt, or Ctrl
 * by the setting), `alt` — "open this somewhere else" — is the other of the
 * two, and `ctrl` (only `ctrl+Tab` uses it) stays Ctrl: no `alt+Tab` chord
 * exists, so the two never meet.
 */
function physicalOf(mod: Modifier, ctx: KeyContext): Physical {
  if (mod === 'shift') return 'Shift'
  if (ctx.platform === 'darwin') {
    if (mod === 'meta') return ctx.ctrlIsMeta ? 'Control' : 'Meta'
    return mod === 'ctrl' ? 'Control' : 'Alt'
  }
  if (mod === 'ctrl') return 'Control'
  const primary: Physical = ctx.mode === 'ctrl' ? 'Control' : 'Alt'
  const elsewhere: Physical = ctx.mode === 'ctrl' ? 'Alt' : 'Control'
  return mod === 'meta' ? primary : elsewhere
}

/** The physical keys a chord asks for, or null when two of its modifiers land on one key. */
function chordPhysical(mods: Set<Modifier>, ctx: KeyContext): Set<Physical> | null {
  const keys = new Set<Physical>()
  for (const mod of mods) keys.add(physicalOf(mod, ctx))
  return keys.size === mods.size ? keys : null
}

/** The part of an event the modifier helpers read; a mouse event has it too. */
export type ModifierEventLike = Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'altKey'> & {
  getModifierState?: (key: 'AltGraph') => boolean
}

/**
 * AltGr, which types `@ [ ] { }` on a Czech layout. Browsers report it as
 * its own state, and Windows as Ctrl and Alt together; either way it is a
 * character, never a chord. Only asked off the Mac, whose ⌥ has no AltGr.
 */
function altGraph(e: ModifierEventLike): boolean {
  if (e.ctrlKey && e.altKey) return true
  try {
    return e.getModifierState?.('AltGraph') === true
  } catch {
    return false
  }
}

/** The physical modifiers held, or null for AltGr off the Mac. */
function eventPhysical(e: KeyboardEventLike, ctx: KeyContext): Set<Physical> | null {
  if (ctx.platform !== 'darwin' && altGraph(e)) return null
  const keys = new Set<Physical>()
  if (e.metaKey) keys.add('Meta')
  if (e.ctrlKey) keys.add('Control')
  if (e.altKey) keys.add('Alt')
  if (e.shiftKey) keys.add('Shift')
  return keys
}

function held(e: ModifierEventLike, mod: Modifier, ctx: KeyContext): boolean {
  if (ctx.platform !== 'darwin' && altGraph(e)) return false
  switch (physicalOf(mod, ctx)) {
    case 'Meta':
      return e.metaKey
    case 'Control':
      return e.ctrlKey
    case 'Alt':
      return e.altKey
    case 'Shift':
      return false
  }
}

/**
 * Whether Orbital's modifier is held — ⌘ on the Mac, Alt or Ctrl by the
 * setting elsewhere — for a call site that reads a key or a click itself
 * rather than through `matches`. Other modifiers are not checked: the caller
 * decides. AltGr is never it.
 */
export function primaryHeld(e: ModifierEventLike, ctx: Partial<KeyContext> = {}): boolean {
  return held(e, 'meta', keyContext(ctx))
}

/** Whether the "open this somewhere else" modifier is held: ⌥ on the Mac, the other of Alt and Ctrl elsewhere. */
export function elsewhereHeld(e: ModifierEventLike, ctx: Partial<KeyContext> = {}): boolean {
  return held(e, 'alt', keyContext(ctx))
}

/** Orbital's modifier and no other of ⌘/Win, Ctrl and Alt (Shift is the caller's to check). */
export function onlyPrimaryHeld(e: ModifierEventLike, ctx: Partial<KeyContext> = {}): boolean {
  return primaryHeld(e, ctx) && [e.metaKey, e.ctrlKey, e.altKey].filter(Boolean).length === 1
}

/** A `DigitN` key part. */
const DIGIT_KEY = /^Digit([0-9])$/

/** The digit `DigitN` names, or null when the key part isn't one. */
function digitOf(key: string): string | null {
  const match = DIGIT_KEY.exec(key)
  return match ? match[1] : null
}

/** A single letter upper-cased; `,` and `.` print as themselves. */
function letterOrPunctuation(key: string): string {
  return /[a-z]/i.test(key) ? key.toUpperCase() : key
}

/**
 * Keys bound by position whose position moves. On a Mac ISO keyboard
 * Chromium reports the key left of 1 as `IntlBackslash` and the one beside
 * the left Shift as `Backquote` — swapped against ANSI — so a chord on
 * either answers to both.
 */
const POSITION_KEYS: Record<string, readonly string[]> = {
  Backquote: ['Backquote', 'IntlBackslash'],
}

/** How a position key prints in a keycap and in an accelerator. */
const POSITION_KEY_GLYPHS: Record<string, string> = { Backquote: '`' }

function keyMatches(key: string, e: KeyboardEventLike): boolean {
  const codes = POSITION_KEYS[key]
  if (codes) return codes.includes(e.code)
  if (DIGIT_KEY.test(key)) return e.code === key
  if (key.length === 1) return e.key.toLowerCase() === key.toLowerCase()
  return e.key === key
}

/**
 * Whether `e` fires `chord`. The event's physical modifiers must equal the
 * ones the chord stands for exactly — an extra modifier held down is a miss,
 * which is also what makes rule 2's macOS `ctrl` requirement (`!e.metaKey`)
 * true without a special case: holding Cmd too adds Meta to the event's set,
 * and a chord asking only for `ctrl` no longer matches it. Off the Mac the
 * Windows key matches no chord, and neither does AltGr.
 */
export function matches(chord: Chord, e: KeyboardEventLike, ctx: Partial<KeyContext> = {}): boolean {
  const context = keyContext(ctx)
  const { mods, key } = parseChord(chord)
  const wanted = chordPhysical(mods, context)
  const pressed = eventPhysical(e, context)
  if (!wanted || !pressed || wanted.size !== pressed.size) return false
  for (const k of wanted) {
    if (!pressed.has(k)) return false
  }
  return keyMatches(key, e)
}

/**
 * `e.code` `Digit1`…`Digit9` or `Numpad1`…`Numpad9` → 1…9, else null. The
 * numpad's keys are positions too, and they print digits on every layout —
 * except with Alt held on Windows in Alt mode, where Alt+numpad types a
 * character code and so binds nothing. Modifiers are not checked otherwise:
 * the caller decides.
 */
export function digitFromEvent(e: KeyboardEventLike, ctx: Partial<KeyContext> = {}): number | null {
  const match = /^(?:Digit|Numpad)([1-9])$/.exec(e.code)
  if (!match) return null
  if (e.code.startsWith('Numpad') && e.altKey) {
    const context = keyContext(ctx)
    if (context.platform === 'win32' && context.mode === 'alt') return null
  }
  return Number(match[1])
}

/** True while focus sits in a text input/textarea/contenteditable — global shortcuts should not fire there. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable
}

/**
 * Modifier print order, macOS convention: Control, Option, Command, Shift
 * (`⌘⇧N`, not `⇧⌘N`) — spec § 2's own table (⌘⇧N, ⌘⇧E, ⌘⇧M, ⌘⇧D) and the
 * design canvas ("⌘ ⇧ N" as one cap) are the authority for this order.
 */
const GLYPH_MODIFIER_ORDER: readonly Modifier[] = ['ctrl', 'alt', 'meta', 'shift']

const MODIFIER_GLYPHS: Record<Modifier, string> = {
  ctrl: '⌃',
  alt: '⌥',
  shift: '⇧',
  meta: '⌘',
}

const NAMED_KEY_GLYPHS: Record<string, string> = {
  Enter: '⏎',
  Backspace: '⌫',
  Tab: '⇥',
  ' ': '␣',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Escape: 'esc',
}

function keyGlyph(key: string): string {
  const named = NAMED_KEY_GLYPHS[key] ?? POSITION_KEY_GLYPHS[key]
  if (named) return named
  const digit = digitOf(key)
  if (digit) return digit
  if (key.length === 1) return letterOrPunctuation(key)
  return key
}

/**
 * Off the Mac a label is words joined by `+`, in the order Windows and Linux
 * print them: Ctrl, Alt, Shift, then the key (`Ctrl+Shift+Tab`).
 */
const WORD_ORDER: readonly Physical[] = ['Control', 'Alt', 'Shift']

const PHYSICAL_WORDS: Record<Physical, string> = {
  Meta: 'Win',
  Control: 'Ctrl',
  Alt: 'Alt',
  Shift: 'Shift',
}

const NAMED_KEY_WORDS: Record<string, string> = {
  Enter: 'Enter',
  Backspace: 'Backspace',
  Tab: 'Tab',
  ' ': 'Space',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Escape: 'Esc',
}

function keyWord(key: string): string {
  return NAMED_KEY_WORDS[key] ?? keyGlyph(key)
}

/** A modifier as this platform prints it: '⌘' on the Mac, 'Alt' or 'Ctrl' by the mode elsewhere. */
export function modifierLabel(mod: Modifier, ctx: Partial<KeyContext> = {}): string {
  const context = keyContext(ctx)
  if (context.platform === 'darwin') return MODIFIER_GLYPHS[mod]
  return PHYSICAL_WORDS[physicalOf(mod, context)]
}

/**
 * The printed parts of a chord: 'meta+shift+n' → ['⌘','⇧','N'] on the Mac,
 * ['Alt','Shift','N'] off it in Alt mode.
 */
export function chordGlyphs(chord: Chord, ctx: Partial<KeyContext> = {}): string[] {
  const context = keyContext(ctx)
  const { mods, key } = parseChord(chord)
  const glyphs: string[] = []
  if (context.platform === 'darwin') {
    for (const mod of GLYPH_MODIFIER_ORDER) {
      if (mods.has(mod)) glyphs.push(MODIFIER_GLYPHS[mod])
    }
    glyphs.push(keyGlyph(key))
    return glyphs
  }
  const physical = new Set([...mods].map((mod) => physicalOf(mod, context)))
  for (const k of WORD_ORDER) {
    if (physical.has(k)) glyphs.push(PHYSICAL_WORDS[k])
  }
  glyphs.push(keyWord(key))
  return glyphs
}

/** How a chord's parts join on this platform: glyphs run together on the Mac, words take `+`. */
export function joinGlyphs(glyphs: readonly string[], ctx: Partial<KeyContext> = {}): string {
  return glyphs.join(keyContext(ctx).platform === 'darwin' ? '' : '+')
}

/** '⌘⇧N' on the Mac, 'Alt+Shift+N' off it — for keycap hints in the UI. */
export function chordLabel(chord: Chord, ctx: Partial<KeyContext> = {}): string {
  return joinGlyphs(chordGlyphs(chord, ctx), ctx)
}

/**
 * The primary chord of a command as a keycap hint ('⌘⇧N'), for the tooltip
 * or title of the control that triggers it. Going through `command` means a
 * hint can only name a binding the app listens for.
 */
export function shortcutLabel(id: string, ctx: Partial<KeyContext> = {}): string {
  const context = keyContext(ctx)
  const cmd = command(id)
  return chordLabel(shownChord(cmd, cmd.chords[0], context), context)
}

/**
 * The chord a command answers to on this device. A focused terminal's own
 * keys take Shift on top in Ctrl mode, since the shell keeps every Ctrl+key
 * (spec § Shortcuts off the Mac): ⌘W is Ctrl+Shift+W there.
 */
function shownChord(cmd: Command, chord: Chord, ctx: KeyContext): Chord {
  if (cmd.scope !== 'terminal' || ctx.platform === 'darwin' || ctx.mode !== 'ctrl') return chord
  return parseChord(chord).mods.has('shift') ? chord : `shift+${chord}`
}

/** A pointer gesture with a modifier: '⌥-click' on the Mac, 'Ctrl-click' off it in Alt mode. */
export function gestureLabel(gesture: Gesture, ctx: Partial<KeyContext> = {}): string {
  return `${modifierLabel(gesture.modifier, ctx)}-${gesture.action}`
}

/**
 * The text-editing keys (copy, cut, paste, select all) as their hint prints
 * them: ⌘ on the Mac, and Ctrl off it in either mode — the system's own keys,
 * which every text field answers to (spec § Shortcuts off the Mac).
 */
export function editKeyLabel(letter: string, ctx: Partial<KeyContext> = {}): string {
  const context = keyContext(ctx)
  return context.platform === 'darwin' ? `⌘${letter.toUpperCase()}` : `Ctrl+${letter.toUpperCase()}`
}

/**
 * The composer hint's closing ` · ⌘V paste image`, on the Mac only: off it the
 * word labels are longer, and the hint keeps to one line by leaving it out.
 */
export function pasteImageHint(ctx: Partial<KeyContext> = {}): string {
  return keyContext(ctx).platform === 'darwin' ? ` · ${editKeyLabel('v', ctx)} paste image` : ''
}

/** Electron accelerator modifier order: CmdOrCtrl/Ctrl, then Alt, then Shift, then the key. */
const ACCELERATOR_ORDER: readonly Physical[] = ['Meta', 'Control', 'Alt', 'Shift']

const ACCELERATOR_MODIFIERS: Record<Physical, string> = {
  Meta: 'CmdOrCtrl',
  Control: 'Ctrl',
  Alt: 'Alt',
  Shift: 'Shift',
}

const NAMED_ACCELERATOR_KEYS: Record<string, string> = {
  Enter: 'Enter',
  Backspace: 'Backspace',
  Tab: 'Tab',
  Escape: 'Escape',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
}

function acceleratorKey(key: string): string {
  const named = NAMED_ACCELERATOR_KEYS[key] ?? POSITION_KEY_GLYPHS[key]
  if (named) return named
  const digit = digitOf(key)
  if (digit) return digit
  if (key.length === 1) return letterOrPunctuation(key)
  return key
}

/**
 * 'meta+shift+n' → 'CmdOrCtrl+Shift+N' — Electron accelerator syntax. Off the
 * Mac the modifiers follow the mode: 'Alt+Shift+N' in Alt mode,
 * 'Ctrl+Shift+N' in Ctrl mode.
 */
export function accelerator(chord: Chord, ctx: Partial<KeyContext> = {}): string {
  const context = keyContext(ctx)
  const { mods, key } = parseChord(chord)
  const physical = new Set([...mods].map((mod) => physicalOf(mod, context)))
  const parts: string[] = []
  for (const k of ACCELERATOR_ORDER) {
    if (physical.has(k)) parts.push(ACCELERATOR_MODIFIERS[k])
  }
  parts.push(acceleratorKey(key))
  return parts.join('+')
}

/** Menu-bar order, which is also the order `menuCommands` sorts by. */
const MENU_ORDER: readonly MenuCommand['menu'][] = ['File', 'Session', 'View', 'Window']

/**
 * The commands the desktop app's menu lists, as the main window sends them to
 * main (spec: 2026-09-23-shortcuts-design § 5): every command with a `menu`,
 * on its primary chord, sorted by menu and then by `order`. A command that
 * must not fire while typing asks main not to claim its key.
 */
export function menuCommands(settings?: Settings, ctx: Partial<KeyContext> = {}): MenuCommand[] {
  return COMMANDS.flatMap((cmd) =>
    cmd.menu && available(cmd, settings)
      ? [
          {
            id: cmd.id,
            label: cmd.label,
            accelerator: accelerator(cmd.chords[0], ctx),
            menu: cmd.menu.menu,
            order: cmd.menu.order,
            registerAccelerator: cmd.whileTyping,
          },
        ]
      : []
  ).sort((a, b) => MENU_ORDER.indexOf(a.menu) - MENU_ORDER.indexOf(b.menu) || a.order - b.order)
}

/** One row of the Settings → Shortcuts pane, or a matched search result. */
export interface Row {
  id: string
  label: string
  note?: string
  /** One glyph array per printed cap — from `display` when present, else the primary chord's glyphs. */
  caps: string[][]
  /** The glyphs of a further chord, printed muted after `/`. Never set alongside `display`. */
  muted?: string[]
  gesture?: string
}

export interface Group {
  scope: Scope
  title: string
  when: string
  rows: Row[]
}

function commandCaps(cmd: Command, ctx: KeyContext): string[][] {
  if (cmd.display) return cmd.display.map((cap) => [cap])
  if (cmd.chords.length === 0) return []
  const glyphs = chordGlyphs(shownChord(cmd, cmd.chords[0], ctx), ctx)
  if (cmd.displayKey === undefined) return [glyphs]
  return [[joinGlyphs([...glyphs.slice(0, -1), cmd.displayKey], ctx)]]
}

/** Appended to the note of a command whose feature is switched off. */
const FEATURE_OFF_NOTE = 'off in Settings'

function commandRow(cmd: Command, ctx: KeyContext, settings?: Settings): Row {
  return {
    id: cmd.id,
    label: cmd.label,
    note: available(cmd, settings) ? cmd.note : [cmd.note, FEATURE_OFF_NOTE].filter(Boolean).join(' · '),
    caps: commandCaps(cmd, ctx),
    muted:
      !cmd.display && cmd.displayKey === undefined && cmd.chords.length > 1
        ? chordGlyphs(shownChord(cmd, cmd.chords[1], ctx), ctx)
        : undefined,
    gesture: cmd.gesture ? gestureLabel(cmd.gesture, ctx) : undefined,
  }
}

/** The label, the note and every cap's glyphs (joined by a space), lower-cased, as one search haystack. */
function rowHaystack(row: Row): string {
  const capsText = row.caps.map((cap) => cap.join(' ')).join(' ')
  return [row.label, row.note ?? '', capsText].join(' ').toLowerCase()
}

/**
 * The pane's data (§ 6): `SCOPES` order, filtered by `query`; scopes with no
 * matching row drop out. Every command is listed, a switched-off feature's one
 * with a note saying so.
 */
export function keymapGroups(query = '', settings?: Settings, ctx: Partial<KeyContext> = {}): Group[] {
  const context = keyContext(ctx)
  const q = query.trim().toLowerCase()
  const groups: Group[] = []
  for (const { scope, title, when } of SCOPES) {
    const rows = COMMANDS.filter((cmd) => cmd.scope === scope)
      .map((cmd) => commandRow(cmd, context, settings))
      .filter((row) => q === '' || rowHaystack(row).includes(q))
    if (rows.length > 0) groups.push({ scope, title, when, rows })
  }
  return groups
}

/** The pane header's `{N} bindings` count. */
export function bindingCount(): number {
  return COMMANDS.length
}

/** The scopes with a binding to show — the pane header's `{N} scopes`. */
export function scopeCount(): number {
  return SCOPES.filter(({ scope }) => COMMANDS.some((cmd) => cmd.scope === scope)).length
}

/** The command by id — throws on an unknown one, so a typo fails loudly in tests rather than silently at runtime. */
export function command(id: string): Command {
  const cmd = COMMANDS.find((c) => c.id === id)
  if (!cmd) throw new Error(`Unknown command "${id}"`)
  return cmd
}
