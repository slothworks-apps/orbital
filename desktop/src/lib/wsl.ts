/**
 * Everything the Windows shell knows about WSL, as pure functions (spec
 * 2026-12-12-windows-and-linux-desktop-design § Windows: the shell and WSL):
 * the argv of every `wsl.exe` call, reading what it prints, the launch
 * states, and translating paths between Windows and the distribution.
 * `main.ts` only runs what these return.
 *
 * `path.win32` and `path.posix` are named explicitly, never `path`, so every
 * function gives the same answer on the Mac, on Linux and on Windows, and so
 * do its tests.
 *
 * Nothing here may import electron (spec 2026-09-16-electron-wrapper-design
 * § 4 "Testing").
 */
import path from 'node:path';
import {
  PACKAGE_MIGRATIONS_DIR,
  PACKAGE_NODE,
  PACKAGE_SERVER_ENTRY,
  PACKAGE_VERSION_FILE,
  PACKAGE_WEB_DIR,
} from './linuxPackage';

const { posix, win32 } = path;

export const WSL_EXE = 'wsl.exe';

/**
 * Set on every `wsl.exe` call: newer WSL then prints its own messages as
 * UTF-8. Older builds ignore it and print UTF-16LE, which
 * `decodeWslOutput` reads as well.
 */
export const WSL_CALL_ENV = { WSL_UTF8: '1' } as const;

/**
 * A distribution's name as WSL accepts it. Anything else is refused before it
 * reaches an argv or a `\\wsl.localhost\` path.
 */
const DISTRO_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function isDistroName(name: unknown): name is string {
  return typeof name === 'string' && DISTRO_NAME.test(name);
}

function requireDistro(distro: string): string {
  if (!isDistroName(distro)) throw new Error(`not a WSL distribution name: ${JSON.stringify(distro)}`);
  return distro;
}

/**
 * One value as a POSIX shell single-quoted word: everything literal, and a
 * single quote closed, escaped and reopened (`'\''`).
 */
export function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Run a program in the distribution. `--exec`, not `--`: `--` hands the rest
 * to the user's login shell (which may be fish, or print a banner), `--exec`
 * runs the program itself with these arguments.
 */
function inDistro(distro: string, user?: 'root'): string[] {
  return ['-d', requireDistro(distro), ...(user ? ['-u', user] : []), '--exec'];
}

/** `wsl.exe --status`: exits 0 when WSL itself is installed and working. */
export function statusArgv(): string[] {
  return ['--status'];
}

/** `wsl.exe --list --verbose`: the distributions, their state and WSL version. */
export function listArgv(): string[] {
  return ['--list', '--verbose'];
}

/** The installed server package's version, from the file it ships. */
export function versionArgv(distro: string): string[] {
  return [...inDistro(distro), 'cat', PACKAGE_VERSION_FILE];
}

/**
 * Install the `.deb` the installer carries, as root. `wsl.exe -u root` asks
 * for no password, and no apt repository is involved.
 */
export function installArgv(distro: string, debPath: string): string[] {
  if (!posix.isAbsolute(debPath)) throw new Error(`not an absolute path in WSL: ${debPath}`);
  return [...inDistro(distro, 'root'), 'dpkg', '-i', debPath];
}

/**
 * Print the local API's token. The same data dir as `shared/src/dataDir.ts`
 * off the Mac: `ORBITAL_DATA_DIR`, else `$XDG_DATA_HOME/orbital` when that
 * is absolute, else `~/.local/share/orbital`.
 *
 * Written without double quotes, which would have to survive Windows'
 * command-line quoting on the way into `wsl.exe`: an empty `IFS` and `set -f`
 * keep the unquoted expansions whole instead.
 */
export const TOKEN_SCRIPT =
  'set -f; IFS=; case $XDG_DATA_HOME in /*) b=$XDG_DATA_HOME ;; *) b=$HOME/.local/share ;; esac; ' +
  'exec cat -- ${ORBITAL_DATA_DIR:-$b/orbital}/api-token';

export function tokenArgv(distro: string): string[] {
  return [...inDistro(distro), 'sh', '-c', TOKEN_SCRIPT];
}

/** Stop a server a crashed shell left behind; its pid is the one its health named, inside WSL. */
export function killArgv(distro: string, pid: number, signal: 'TERM' | 'KILL'): string[] {
  if (!Number.isInteger(pid) || pid <= 0) throw new Error(`not a pid: ${pid}`);
  return [...inDistro(distro), 'kill', `-${signal}`, String(pid)];
}

const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;

/**
 * The environment of a server the Windows shell starts (spec § Environment
 * the shell passes to a server it starts), less `ORBITAL_PARENT_PID`, which
 * only the shell inside WSL can know.
 */
export function wslServerEnv(input: { appVersion: string; port?: string }): Record<string, string> {
  return {
    ORBITAL_STATIC_DIR: PACKAGE_WEB_DIR,
    ORBITAL_MIGRATIONS_DIR: PACKAGE_MIGRATIONS_DIR,
    ORBITAL_RESOLVE_PATH: '1',
    ORBITAL_VERSION: input.appVersion,
    ORBITAL_HOST_OS: 'windows',
    ...(input.port ? { ORBITAL_PORT: input.port } : {}),
  };
}

/**
 * Start the packaged server inside WSL. A Windows pid means nothing there, so
 * the parent the server watches is `$PPID` of this `sh`: the WSL process that
 * lives exactly as long as this `wsl.exe` call. `exec` keeps the pid, so that
 * stays the server's parent; `env` sets every value, each single-quoted.
 */
export function serverArgv(distro: string, env: Record<string, string>): string[] {
  const assignments = Object.entries(env).map(([name, value]) => {
    if (!ENV_NAME.test(name)) throw new Error(`not an environment variable name: ${name}`);
    return `${name}=${shQuote(value)}`;
  });
  const script = [
    'exec env ORBITAL_PARENT_PID=$PPID',
    ...assignments,
    shQuote(PACKAGE_NODE),
    shQuote(PACKAGE_SERVER_ENTRY),
  ].join(' ');
  return [...inDistro(distro), 'sh', '-c', script];
}

/**
 * Bytes `wsl.exe` printed, as text. Its own messages are UTF-16LE on builds
 * that ignore `WSL_UTF8`, often without a BOM; what a Linux program printed
 * through it is UTF-8. NULs and carriage returns are dropped either way.
 */
export function decodeWslOutput(bytes: Uint8Array): string {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let text: string;
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    text = buf.subarray(2).toString('utf16le');
  } else if (looksUtf16le(buf)) {
    text = buf.toString('utf16le');
  } else {
    text = buf.toString('utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  }
  return text.replace(/\0/g, '').replace(/\r/g, '');
}

/** Mostly NULs in the odd bytes: ASCII written as UTF-16LE. */
function looksUtf16le(buf: Buffer): boolean {
  if (buf.length < 2) return false;
  let pairs = 0;
  let nulHigh = 0;
  for (let i = 1; i < buf.length; i += 2) {
    pairs++;
    if (buf[i] === 0) nulHigh++;
  }
  return nulHigh / pairs > 0.5;
}

export type WslDistro = { name: string; state: string; version: 1 | 2; isDefault: boolean };

/**
 * `wsl.exe --list --verbose`, decoded:
 *
 * ```
 *   NAME            STATE           VERSION
 * * Ubuntu-24.04    Running         2
 *   docker-desktop  Stopped         2
 * ```
 *
 * The header and the state are localised, so a row is read by its shape: an
 * optional `*`, a name without spaces, the state, and the version last. The
 * header ends in a word, never a 1 or a 2, so it is no row.
 */
export function parseDistroList(text: string): WslDistro[] {
  const rows: WslDistro[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(\*)?\s*(\S+)\s+(.+?)\s+([12])\s*$/.exec(line);
    if (!m || !isDistroName(m[2])) continue;
    rows.push({ name: m[2], state: m[3], version: Number(m[4]) as 1 | 2, isDefault: m[1] === '*' });
  }
  return rows;
}

/** How one `wsl.exe` call went: `missing` when there is no `wsl.exe` to run. */
export type WslCall = { spawn: 'ok' | 'missing' | 'failed'; code: number | null; stdout: string };

/** The launch states `decideWslStart` can end in, and `ready` with the distribution to use. */
export type WslStart =
  | { kind: 'wsl-missing' }
  | { kind: 'no-distro' }
  | { kind: 'wsl1'; distro: string }
  | { kind: 'ready'; distro: string };

/**
 * What the shell does with WSL before it starts the server (spec § Launch
 * states), from `--status` and `--list --verbose`. The default distribution
 * is used; without a `*` (older output), the first.
 *
 * With no distribution listed, a `--status` that failed reads as WSL not
 * installed. The two are hard to tell apart on every Windows build, and the
 * command offered for the first (`wsl --install`) installs Ubuntu as well, so
 * mistaking one for the other still leads somewhere.
 */
export function decideWslStart(input: { status: WslCall; list: WslCall }): WslStart {
  const distros = input.list.spawn === 'ok' ? parseDistroList(input.list.stdout) : [];
  if (distros.length === 0) {
    const statusOk = input.status.spawn === 'ok' && input.status.code === 0;
    return statusOk ? { kind: 'no-distro' } : { kind: 'wsl-missing' };
  }
  const chosen = distros.find((d) => d.isDefault) ?? distros[0];
  return chosen.version === 1 ? { kind: 'wsl1', distro: chosen.name } : { kind: 'ready', distro: chosen.name };
}

/**
 * Whether the carried `.deb` has to be installed: when the package's version
 * file is missing (`null`: the `cat` failed) or names another version than
 * the shell's. The server is always exactly the shell's version.
 */
export function serverPackageStep(versionFile: string | null, appVersion: string): 'ready' | 'install' {
  return versionFile !== null && versionFile.trim() === appVersion ? 'ready' : 'install';
}

/** The last `count` non-empty lines of some output, for a launch state to show. */
export function lastLines(output: string, count = 12): string {
  return output
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line !== '')
    .slice(-count)
    .join('\n');
}

const MNT_DRIVE = /^\/mnt\/([A-Za-z])(?:\/(.*))?$/;

/**
 * A Linux path in the distribution as Explorer reaches it: `/mnt/c/a/b` is
 * `C:\a\b`, anything else is under `\\wsl.localhost\<distro>\`. Null for
 * what is not an absolute Linux path, or holds a backslash, which Windows
 * would read as a separator.
 */
export function wslToWindows(linuxPath: string, distro: string): string | null {
  if (typeof linuxPath !== 'string' || linuxPath.includes('\0') || linuxPath.includes('\\')) return null;
  if (!posix.isAbsolute(linuxPath) || !isDistroName(distro)) return null;
  const normal = posix.normalize(linuxPath);
  const segments = normal.split('/').filter((s) => s !== '');
  const drive = MNT_DRIVE.exec(normal);
  if (drive) {
    const rest = segments.slice(2);
    return `${drive[1].toUpperCase()}:\\${rest.join('\\')}`;
  }
  return `\\\\wsl.localhost\\${distro}\\${segments.join('\\')}`;
}

const WSL_UNC = /^\\\\(?:wsl\.localhost|wsl\$)\\([^\\]+)(?:\\(.*))?$/i;

/**
 * A Windows path as the distribution reaches it: `C:\a\b` is `/mnt/c/a/b`,
 * `\\wsl.localhost\<distro>\…` and `\\wsl$\<distro>\…` are the Linux path
 * itself. Null for anything else — a network share, another distribution, a
 * relative or drive-relative path — which WSL cannot reach.
 */
export function windowsToWsl(windowsPath: string, distro: string): string | null {
  if (typeof windowsPath !== 'string' || windowsPath.includes('\0') || !isDistroName(distro)) return null;
  let p = windowsPath.replace(/\//g, '\\');
  // Win32 file namespace: `\\?\C:\…` and `\\?\UNC\server\…`.
  if (/^\\\\\?\\UNC\\/i.test(p)) p = `\\\\${p.slice(8)}`;
  else if (p.startsWith('\\\\?\\')) p = p.slice(4);

  const drive = /^([A-Za-z]):\\/.exec(p);
  if (drive) {
    const segments = win32.normalize(p).slice(3).split('\\').filter((s) => s !== '');
    return posix.join('/mnt', drive[1].toLowerCase(), ...segments);
  }
  const unc = WSL_UNC.exec(p);
  if (unc) {
    if (unc[1].toLowerCase() !== distro.toLowerCase()) return null;
    const segments = (unc[2] ?? '').split('\\').filter((s) => s !== '');
    return posix.normalize(`/${segments.join('/')}`);
  }
  return null;
}
