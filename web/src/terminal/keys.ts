import { keyContext, onlyPrimaryHeld, primaryHeld, type KeyContext, type KeyboardEventLike } from '../lib/keymap'

/**
 * The keys a focused terminal hands back to Orbital (spec
 * 2026-10-05-embedded-terminal-design § Keys). The same names travel from
 * Electron's main process, which catches them ahead of the menu
 * (`desktop/src/lib/terminalKeys.ts` decides the same chords there).
 */
export type TerminalChord = 'new-tab' | 'close-tab' | `tab-${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`

const TAB_CHORD = /^tab-([1-9])$/

/** A chord name that came over IPC, or null for anything else. */
export function parseTerminalChord(value: unknown): TerminalChord | null {
  if (value === 'new-tab' || value === 'close-tab') return value
  if (typeof value === 'string' && TAB_CHORD.test(value)) return value as TerminalChord
  return null
}

/** The 1-based tab a `tab-N` chord picks, or null for the other chords. */
export function chordTabIndex(chord: TerminalChord): number | null {
  const match = TAB_CHORD.exec(chord)
  return match ? Number(match[1]) : null
}

/**
 * ⌘⇧T, ⌘W and ⌘1–9 as a focused terminal reads them in a browser, where no
 * main process catches them first. Letters by character, digits by position,
 * as the keymap binds them (its rule 2). Plain ⌘T is not one of them: it is
 * the toggle, which hides the terminal from inside it.
 *
 * Off the Mac ⌘ is the Shortcut modifier. In Ctrl mode the shell keeps every
 * Ctrl+key, so the three take Shift on top: Ctrl+Shift+T, W and 1–9 (spec
 * 2026-12-12-windows-and-linux-desktop-design § Shortcuts off the Mac).
 */
export function terminalChordOf(e: KeyboardEventLike, ctx: Partial<KeyContext> = {}): TerminalChord | null {
  const context = keyContext(ctx)
  const shifted = context.platform !== 'darwin' && context.mode === 'ctrl'
  if (!onlyPrimaryHeld(e, context)) return null
  const key = e.key.toLowerCase()
  if (key === 't') return e.shiftKey ? 'new-tab' : null
  if (e.shiftKey !== shifted) return null
  if (key === 'w') return 'close-tab'
  const digit = /^Digit([1-9])$/.exec(e.code)
  return digit ? (`tab-${digit[1]}` as TerminalChord) : null
}

/** Copy and paste in a focused terminal in Ctrl mode, where Ctrl+C and Ctrl+V are the shell's: Ctrl+Shift+C / V. */
export type TerminalClipboardKey = 'copy' | 'paste'

export function terminalClipboardKeyOf(e: KeyboardEventLike, ctx: Partial<KeyContext> = {}): TerminalClipboardKey | null {
  const context = keyContext(ctx)
  if (context.platform === 'darwin' || context.mode !== 'ctrl') return null
  if (!onlyPrimaryHeld(e, context) || !e.shiftKey) return null
  const key = e.key.toLowerCase()
  if (key === 'c') return 'copy'
  if (key === 'v') return 'paste'
  return null
}

/**
 * Whether a focused terminal hands this key to the page rather than to the
 * shell. On the Mac and in Alt mode, every key with the Shortcut modifier
 * goes to Orbital and everything else to the shell, so Ctrl+C stays an
 * interrupt. In Ctrl mode only the tab chords and copy/paste leave it.
 */
export function terminalHandsToPage(e: KeyboardEventLike, ctx: Partial<KeyContext> = {}): boolean {
  const context = keyContext(ctx)
  if (context.platform !== 'darwin' && context.mode === 'ctrl') {
    return terminalChordOf(e, context) !== null || terminalClipboardKeyOf(e, context) !== null
  }
  return primaryHeld(e, context)
}
