import { describe, expect, it } from 'vitest';
import { parseTerminalFocused, terminalIgnoresMenu, terminalKeyDecision, type KeyInput } from '../src/lib/terminalKeys';

function key(overrides: Partial<KeyInput>): KeyInput {
  return { type: 'keyDown', key: '', code: '', meta: true, control: false, alt: false, shift: false, ...overrides };
}

describe('terminalKeyDecision', () => {
  it('takes ⌘⇧T, ⌘W and ⌘1–9 from the menu while a terminal has focus', () => {
    expect(terminalKeyDecision(key({ key: 'T', code: 'KeyT', shift: true }), true)).toEqual({ action: 'forward', chord: 'new-tab' });
    expect(terminalKeyDecision(key({ key: 'w', code: 'KeyW' }), true)).toEqual({ action: 'forward', chord: 'close-tab' });
    expect(terminalKeyDecision(key({ key: '9', code: 'Digit9' }), true)).toEqual({ action: 'forward', chord: 'tab-9' });
  });

  it('leaves every key to the menu while no terminal has focus', () => {
    expect(terminalKeyDecision(key({ key: 'w', code: 'KeyW' }), false)).toEqual({ action: 'pass' });
  });

  it('reads a Czech layout: the letter by character, the digit by position', () => {
    // The 1 key prints `+` without Shift.
    expect(terminalKeyDecision(key({ key: '+', code: 'Digit1' }), true)).toEqual({ action: 'forward', chord: 'tab-1' });
    // Caps Lock on: still W.
    expect(terminalKeyDecision(key({ key: 'W', code: 'KeyW' }), true)).toEqual({ action: 'forward', chord: 'close-tab' });
  });

  it('passes the chords with another modifier, and keys other than these', () => {
    for (const input of [
      // Plain ⌘T is the terminal's toggle: the page has it, to hide the terminal.
      key({ key: 't', code: 'KeyT' }),
      key({ key: 'w', code: 'KeyW', shift: true }),
      key({ key: 't', code: 'KeyT', alt: true }),
      key({ key: 'w', code: 'KeyW', control: true }),
      key({ key: 'w', code: 'KeyW', meta: false }),
      key({ key: 'k', code: 'KeyK' }),
      key({ key: '0', code: 'Digit0' }),
      key({ key: 'c', code: 'KeyC' }),
    ]) {
      expect(terminalKeyDecision(input, true)).toEqual({ action: 'pass' });
    }
  });

  it('passes the key going up', () => {
    expect(terminalKeyDecision(key({ type: 'keyUp', key: 'w', code: 'KeyW' }), true)).toEqual({ action: 'pass' });
  });

  it('swallows a held chord after its first press, so a held ⌘W never reaches the window', () => {
    expect(terminalKeyDecision(key({ key: 'w', code: 'KeyW', isAutoRepeat: true }), true)).toEqual({ action: 'swallow' });
  });
});

describe('terminalKeyDecision off the Mac', () => {
  const alt = (overrides: Partial<KeyInput>) => key({ meta: false, alt: true, ...overrides });
  const ctrl = (overrides: Partial<KeyInput>) => key({ meta: false, control: true, shift: true, ...overrides });

  it('Alt mode: Alt stands where ⌘ does', () => {
    expect(terminalKeyDecision(alt({ key: 'T', code: 'KeyT', shift: true }), true, 'alt')).toEqual({ action: 'forward', chord: 'new-tab' });
    expect(terminalKeyDecision(alt({ key: 'w', code: 'KeyW' }), true, 'alt')).toEqual({ action: 'forward', chord: 'close-tab' });
    expect(terminalKeyDecision(alt({ key: '+', code: 'Digit1' }), true, 'alt')).toEqual({ action: 'forward', chord: 'tab-1' });
  });

  it('Alt mode: Ctrl keys, AltGr and the numpad stay the shell’s', () => {
    for (const input of [
      key({ meta: false, control: true, key: 'w', code: 'KeyW' }),
      // AltGr is Ctrl+Alt on Windows.
      alt({ control: true, key: 'w', code: 'KeyW' }),
      alt({ key: '1', code: 'Numpad1' }),
      alt({ key: 't', code: 'KeyT' }),
      key({ key: 'w', code: 'KeyW' }),
    ]) {
      expect(terminalKeyDecision(input, true, 'alt')).toEqual({ action: 'pass' });
    }
  });

  it('Ctrl mode: the tab chords are on Ctrl+Shift, and plain Ctrl keys are the shell’s', () => {
    expect(terminalKeyDecision(ctrl({ key: 'T', code: 'KeyT' }), true, 'ctrl')).toEqual({ action: 'forward', chord: 'new-tab' });
    expect(terminalKeyDecision(ctrl({ key: 'W', code: 'KeyW' }), true, 'ctrl')).toEqual({ action: 'forward', chord: 'close-tab' });
    expect(terminalKeyDecision(ctrl({ key: '!', code: 'Digit1' }), true, 'ctrl')).toEqual({ action: 'forward', chord: 'tab-1' });
    for (const input of [
      ctrl({ shift: false, key: 'w', code: 'KeyW' }),
      ctrl({ shift: false, key: 'c', code: 'KeyC' }),
      ctrl({ key: 'C', code: 'KeyC' }),
      ctrl({ alt: true, key: 'T', code: 'KeyT' }),
      alt({ key: 'w', code: 'KeyW' }),
    ]) {
      expect(terminalKeyDecision(input, true, 'ctrl')).toEqual({ action: 'pass' });
    }
  });

  it('swallows a held chord in either mode', () => {
    expect(terminalKeyDecision(alt({ key: 'w', code: 'KeyW', isAutoRepeat: true }), true, 'alt')).toEqual({ action: 'swallow' });
    expect(terminalKeyDecision(ctrl({ key: 'W', code: 'KeyW', isAutoRepeat: true }), true, 'ctrl')).toEqual({ action: 'swallow' });
  });

  it('reads ⌘ chords as before when the mode is the Mac’s', () => {
    expect(terminalKeyDecision(key({ key: 'w', code: 'KeyW' }), true, 'meta')).toEqual({ action: 'forward', chord: 'close-tab' });
    expect(terminalKeyDecision(alt({ key: 'w', code: 'KeyW' }), true, 'meta')).toEqual({ action: 'pass' });
  });
});

describe('terminalIgnoresMenu', () => {
  it('stands the menu down only in Ctrl mode with a terminal focused', () => {
    expect(terminalIgnoresMenu(true, 'ctrl')).toBe(true);
    expect(terminalIgnoresMenu(false, 'ctrl')).toBe(false);
    expect(terminalIgnoresMenu(true, 'alt')).toBe(false);
    expect(terminalIgnoresMenu(true, 'meta')).toBe(false);
  });
});

describe('parseTerminalFocused', () => {
  it('takes only a boolean', () => {
    expect(parseTerminalFocused(true)).toBe(true);
    expect(parseTerminalFocused(false)).toBe(false);
    expect(parseTerminalFocused('true')).toBeNull();
    expect(parseTerminalFocused(1)).toBeNull();
  });
});
