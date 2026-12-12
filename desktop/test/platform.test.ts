import { describe, expect, it } from 'vitest';
import {
  desktopPlatform,
  parseDesktopInfo,
  parseShortcutModifier,
  platformTraits,
  shortcutMode,
} from '../src/lib/platform';

describe('desktopPlatform', () => {
  it('gives other Unixes the Linux answers', () => {
    expect(desktopPlatform('darwin')).toBe('darwin');
    expect(desktopPlatform('win32')).toBe('win32');
    expect(desktopPlatform('linux')).toBe('linux');
    expect(desktopPlatform('freebsd')).toBe('linux');
  });
});

describe('shortcutMode', () => {
  it('keeps ⌘ on the Mac whatever the setting says', () => {
    expect(shortcutMode(platformTraits('darwin'), 'ctrl')).toBe('meta');
    expect(shortcutMode(platformTraits('darwin'), null)).toBe('meta');
  });

  it('is Alt off the Mac until the setting says Ctrl', () => {
    for (const platform of ['win32', 'linux']) {
      expect(shortcutMode(platformTraits(platform), null)).toBe('alt');
      expect(shortcutMode(platformTraits(platform), 'ctrl')).toBe('ctrl');
      expect(shortcutMode(platformTraits(platform), 'alt')).toBe('alt');
    }
  });
});

describe('parseShortcutModifier', () => {
  it('takes only the two names', () => {
    expect(parseShortcutModifier('alt')).toBe('alt');
    expect(parseShortcutModifier('ctrl')).toBe('ctrl');
    for (const raw of ['meta', 'Alt', '', null, 1, { mode: 'alt' }]) expect(parseShortcutModifier(raw)).toBeNull();
  });
});

describe('parseDesktopInfo', () => {
  it('passes the known values through', () => {
    expect(parseDesktopInfo({ platform: 'win32', serverHost: 'wsl', wslDistro: 'Ubuntu' })).toEqual({
      platform: 'win32',
      serverHost: 'wsl',
      wslDistro: 'Ubuntu',
    });
    expect(parseDesktopInfo({ platform: 'linux', serverHost: 'package' })).toEqual({ platform: 'linux', serverHost: 'package' });
  });

  it('reads anything malformed as the Mac', () => {
    expect(parseDesktopInfo(undefined)).toEqual({ platform: 'darwin', serverHost: 'bundled' });
    expect(parseDesktopInfo({ platform: 'beos', serverHost: 'cloud', wslDistro: 7 })).toEqual({
      platform: 'darwin',
      serverHost: 'bundled',
    });
  });
});
