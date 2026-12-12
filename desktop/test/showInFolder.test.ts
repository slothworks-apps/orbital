import { describe, expect, it } from 'vitest';
import { parseRevealPath } from '../src/lib/showInFolder';

describe('parseRevealPath', () => {
  it('takes a Linux path from a server in WSL, whatever this machine is', () => {
    expect(parseRevealPath('/home/jan/shot.png', 'posix')).toBe('/home/jan/shot.png');
    expect(parseRevealPath('/mnt/c/Users/jan/a b.png', 'posix')).toBe('/mnt/c/Users/jan/a b.png');
    expect(parseRevealPath('C:\\Users\\jan', 'posix')).toBeNull();
    expect(parseRevealPath('relative/x', 'posix')).toBeNull();
  });

  it('takes a Windows path as Windows reads it', () => {
    expect(parseRevealPath('C:\\Users\\jan\\a.png', 'win32')).toBe('C:\\Users\\jan\\a.png');
    expect(parseRevealPath('relative\\x', 'win32')).toBeNull();
  });

  it('refuses anything that is not a string, or holds a NUL', () => {
    for (const style of ['native', 'posix', 'win32'] as const) {
      expect(parseRevealPath(42, style)).toBeNull();
      expect(parseRevealPath('/a\0b', style)).toBeNull();
    }
  });
});
