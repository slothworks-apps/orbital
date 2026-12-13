import path, { isAbsolute } from 'node:path';
import { windowsToWsl, wslToWindows } from './wsl';

/**
 * Where the New session dialog's Browse… opens the native folder picker: the
 * directory already typed in the field, so Browse… starts next to what the
 * user was looking at. The field may hold `~/…` (the server expands it at the
 * API boundary, decision tilde-expands-at-the-api-boundary), which the picker
 * does not, so it is expanded here. Anything else that is not an absolute
 * path — empty, relative, not a string — opens on the home directory.
 */
export function pickerStartPath(payload: unknown, home: string): string {
  if (typeof payload !== 'string') return home;
  const typed = payload.trim();
  if (typed === '~') return home;
  if (typed.startsWith('~/')) return home + typed.slice(1);
  return isAbsolute(typed) ? typed : home;
}

/**
 * What the shell knows of the WSL distribution for the folder dialog: its
 * name, the default user's home (for a `~` in the field) and whether Windows
 * drives are mounted at `/mnt/<letter>` — null where a probe did not say.
 */
export type WslPickerContext = { distro: string; home: string | null; drives: boolean | null };

/**
 * Under WSL, where the Windows folder dialog opens (spec
 * 2026-12-12-windows-and-linux-desktop-design § Files and folders on Windows):
 * the field holds a Linux path, translated for Explorer — `/mnt/c/a` is
 * `C:\a`, anything else `\\wsl.localhost\<distro>\…`; `~` is the default
 * user's home. Null when the field is empty or names nothing translatable:
 * main then opens at the Windows home, where a Windows user's projects are.
 * Whether the path exists is main's to check.
 */
export function wslPickerStart(payload: unknown, ctx: WslPickerContext): string | null {
  if (typeof payload !== 'string') return null;
  let typed = payload.trim();
  if (typed === '~' || typed.startsWith('~/')) {
    if (!ctx.home) return null;
    typed = ctx.home + typed.slice(1);
  }
  if (!path.posix.isAbsolute(typed)) return null;
  return wslToWindows(typed, ctx.distro);
}

/** What the Windows folder dialog's answer is, for the server in WSL. */
export type WslPick = { kind: 'chosen'; path: string } | { kind: 'unreachable' };

/**
 * The dialog's answer as the server in WSL reaches it: a drive path as
 * `/mnt/<letter>/…`, `\\wsl.localhost\<distro>\…` or `\\wsl$\<distro>\…` as
 * the Linux path. Unreachable — never a Windows path in the field — for a
 * network share, another distribution, or a drive when this distribution
 * does not mount drives at `/mnt` (`drives` false; unknown counts as mounted).
 */
export function wslPickedPath(windowsPath: string, ctx: WslPickerContext): WslPick {
  const linux = windowsToWsl(windowsPath, ctx.distro);
  if (linux === null) return { kind: 'unreachable' };
  if (ctx.drives === false && /^\/mnt\/[a-z](?:\/|$)/.test(linux)) return { kind: 'unreachable' };
  return { kind: 'chosen', path: linux };
}
