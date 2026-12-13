import { describe, expect, it } from 'vitest';
import { pickerStartPath, wslPickedPath, wslPickerStart } from '../src/lib/chooseDirectory';
import type { DriveRoot } from '../src/lib/wsl';

const HOME = '/Users/me';

describe('pickerStartPath', () => {
  it('keeps an absolute path, trimmed', () => {
    expect(pickerStartPath('  /Users/me/work/orbital ', HOME)).toBe('/Users/me/work/orbital');
  });

  it('expands a leading tilde', () => {
    expect(pickerStartPath('~', HOME)).toBe(HOME);
    expect(pickerStartPath('~/work', HOME)).toBe('/Users/me/work');
  });

  it('opens on home for anything that is not an absolute path', () => {
    expect(pickerStartPath('', HOME)).toBe(HOME);
    expect(pickerStartPath('work/orbital', HOME)).toBe(HOME);
    expect(pickerStartPath('~other/x', HOME)).toBe(HOME);
    expect(pickerStartPath(undefined, HOME)).toBe(HOME);
    expect(pickerStartPath(42, HOME)).toBe(HOME);
  });
});

describe('the Windows folder dialog under WSL', () => {
  const ctx = { distro: 'Ubuntu', home: '/home/jan', driveRoot: '/mnt' as DriveRoot };

  it('opens at the field’s folder, translated for Explorer', () => {
    expect(wslPickerStart('/home/jan/repo', ctx)).toBe('\\\\wsl.localhost\\Ubuntu\\home\\jan\\repo');
    expect(wslPickerStart('/mnt/c/Users/jan/Projects ', ctx)).toBe('C:\\Users\\jan\\Projects');
    expect(wslPickerStart('~/repo', ctx)).toBe('\\\\wsl.localhost\\Ubuntu\\home\\jan\\repo');
    expect(wslPickerStart('~', ctx)).toBe('\\\\wsl.localhost\\Ubuntu\\home\\jan');
  });

  it('leaves the start to the Windows home when the field names nothing it can translate', () => {
    for (const payload of ['', '   ', 'relative/x', 'C:\\Users\\jan', 42, null]) expect(wslPickerStart(payload, ctx)).toBeNull();
    // `~` without a known home.
    expect(wslPickerStart('~/repo', { ...ctx, home: null })).toBeNull();
  });

  it('hands the server the Linux path of what was chosen', () => {
    expect(wslPickedPath('C:\\Users\\jan\\Projects', ctx)).toEqual({ kind: 'chosen', path: '/mnt/c/Users/jan/Projects' });
    expect(wslPickedPath('\\\\wsl.localhost\\Ubuntu\\home\\jan\\repo', ctx)).toEqual({ kind: 'chosen', path: '/home/jan/repo' });
    expect(wslPickedPath('\\\\wsl$\\Ubuntu\\home\\jan', ctx)).toEqual({ kind: 'chosen', path: '/home/jan' });
  });

  it('never hands on a Windows path WSL cannot reach', () => {
    expect(wslPickedPath('\\\\wsl.localhost\\Other\\home\\jan', ctx)).toEqual({ kind: 'unreachable' });
    expect(wslPickedPath('\\\\server\\share\\repo', ctx)).toEqual({ kind: 'unreachable' });
    // Drives not mounted at /mnt in this distribution: a drive path has no Linux path.
    expect(wslPickedPath('D:\\work', { ...ctx, driveRoot: false })).toEqual({ kind: 'unreachable' });
    expect(wslPickedPath('\\\\wsl.localhost\\Ubuntu\\home\\jan', { ...ctx, driveRoot: false })).toEqual({
      kind: 'chosen',
      path: '/home/jan',
    });
    // Not known: as mounted.
    expect(wslPickedPath('D:\\work', { ...ctx, driveRoot: null })).toEqual({ kind: 'chosen', path: '/mnt/d/work' });
    // A custom [automount] root.
    expect(wslPickedPath('D:\\work', { ...ctx, driveRoot: '/mnt/host' })).toEqual({ kind: 'chosen', path: '/mnt/host/d/work' });
  });
});
