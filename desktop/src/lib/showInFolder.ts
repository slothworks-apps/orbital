import path from 'node:path';

/**
 * Which kind of absolute path a reveal accepts: this machine's own, or a
 * Linux path from a server in WSL, which main translates for Explorer
 * (`lib/wsl`) before it reveals it.
 */
export type RevealPathStyle = 'native' | 'posix' | 'win32';

/**
 * The path the media viewer's Show in Finder asks main to reveal (spec
 * 2026-10-26-media-viewer-context-menu-design), or null for anything that is
 * not one. It comes from a page, so only an absolute path gets through:
 * `shell.showItemInFolder` resolves nothing on its own, and a relative path
 * would be resolved against wherever main happens to run.
 */
export function parseRevealPath(payload: unknown, style: RevealPathStyle = 'native'): string | null {
  if (typeof payload !== 'string' || payload.includes('\0')) return null;
  const isAbsolute = style === 'posix' ? path.posix.isAbsolute : style === 'win32' ? path.win32.isAbsolute : path.isAbsolute;
  return isAbsolute(payload) ? payload : null;
}
