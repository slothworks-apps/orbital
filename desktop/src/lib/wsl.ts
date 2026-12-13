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
import { PACKAGE_NODE, PACKAGE_SERVER_ENTRY, PACKAGE_VERSION_FILE, packageServerEnv } from './linuxPackage';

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
 * Install the `.deb` the installer carries, as root, from this call's stdin:
 * main pipes the file in as raw bytes. The package never goes through a
 * Windows path inside WSL, so it does not depend on the drives being mounted
 * (`[automount]`), on where they are mounted, or on the install being on a
 * lettered drive at all. `wsl.exe -u root` asks for no password, and no apt
 * repository is involved.
 *
 * The script writes stdin to a fresh `mktemp` file (root writing to a fixed
 * name in /tmp could be pointed elsewhere by a link), refuses a copy that is
 * not exactly `byteCount` long, installs it and removes it, exiting with
 * dpkg's status. `--exec` gives no login environment; dpkg and its
 * maintainer scripts need the sbin directories (ldconfig, start-stop-daemon)
 * on PATH. No double quotes, which would have to survive Windows'
 * command-line quoting.
 */
export function installArgv(distro: string, byteCount: number): string[] {
  if (!Number.isInteger(byteCount) || byteCount <= 0) throw new Error(`not a package size: ${byteCount}`);
  const script = [
    'f=$(mktemp) || exit 71',
    'cat > $f || { rm -f $f; exit 71; }',
    'n=$(wc -c < $f)',
    `if [ $n -ne ${byteCount} ]; then echo the server package arrived as $n of ${byteCount} bytes >&2; rm -f $f; exit 72; fi`,
    'dpkg -i $f',
    's=$?',
    'rm -f $f',
    'exit $s',
  ].join('; ');
  return [...inDistro(distro, 'root'), 'env', `PATH=${ROOT_PATH}`, 'sh', '-c', script];
}

/** A root PATH, as Debian's login gives one. */
export const ROOT_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';

/**
 * Whether the distribution has dpkg at all: without it the carried package
 * cannot be installed, and Try again would never help.
 */
export function dpkgCheckArgv(distro: string): string[] {
  return [...inDistro(distro), 'env', `PATH=${ROOT_PATH}`, 'sh', '-c', 'command -v dpkg'];
}

/**
 * dpkg refused because another package manager holds its lock — apt
 * running in the background, an unattended upgrade. Worth one automatic
 * retry after a wait, before the install counts as failed.
 */
export function isDpkgLockError(output: string): boolean {
  return /frontend lock|could not get lock|database (?:area )?is locked/i.test(output);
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
    ...packageServerEnv(input.appVersion),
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

/**
 * How one `wsl.exe` call went: `missing` when there is no `wsl.exe` to run,
 * `timeout` when it was killed for taking too long.
 */
export type WslCall = { spawn: 'ok' | 'missing' | 'timeout' | 'failed'; code: number | null; stdout: string };

/** Whether a call ran and exited 0. */
export function wslCallOk(call: WslCall): boolean {
  return call.spawn === 'ok' && call.code === 0;
}

/** One log line for a call that did not succeed: what ran, how it ended, what it said. */
export function describeWslFailure(args: readonly string[], call: WslCall & { stderr?: string }): string {
  const how =
    call.spawn === 'missing'
      ? 'wsl.exe was not found'
      : call.spawn === 'timeout'
        ? 'it timed out'
        : call.spawn === 'failed'
          ? 'it could not be started'
          : `it exited with code ${call.code}`;
  const said = lastLines(`${call.stderr ?? ''}\n${call.stdout}`, 4).replace(/\n/g, ' | ');
  return `wsl.exe ${args.join(' ')}: ${how}${said ? ` — ${said}` : ''}`;
}

/** What a probe of one distribution found (`probeArgv`). */
export type DistroProbe = {
  /** `claude` resolves for the default user. */
  claude: boolean;
  /** Orbital's server package is installed there. */
  orbital: boolean;
  /** The default user's name; null when it did not say. */
  user: string | null;
  /** The default user's home; null when it did not say. */
  home: string | null;
  /**
   * Windows drives are where WSL mounts them by default (`/mnt/c` exists);
   * null when it did not say. With them elsewhere (`[automount] root`) or
   * not mounted at all, a `C:\…` path has no Linux path here.
   */
  drives: boolean | null;
};

/** A distribution Orbital could run in, with what is known of it. */
export type DistroCandidate = {
  name: string;
  isDefault: boolean;
  claude: boolean;
  orbital: boolean;
  /** Its default user is root: the server and every session would run as root. */
  root: boolean;
};

/** Why a distribution was used: a choice remembered or just made, or the evidence below. */
export type DistroReason = 'remembered' | 'chosen' | 'orbital-installed' | 'claude' | 'default' | 'only';

/** The launch states `decideWslStart` can end in, `ready` with the distribution to use, or `choose` to ask. */
export type WslStart =
  | { kind: 'wsl-missing' }
  | { kind: 'no-distro' }
  | { kind: 'needs-ubuntu' }
  | { kind: 'wsl1'; distro: string }
  | { kind: 'ready'; distro: string; why: DistroReason }
  | { kind: 'choose'; candidates: DistroCandidate[] };

/**
 * Answer, from the distribution's own login environment, what choosing it
 * needs: whether `claude` resolves for the default user — on the login PATH,
 * or at `~/.local/bin/claude`, where the native installer puts it and a
 * login `sh` may not look — whether Orbital's server is installed, and who
 * the default user is. One line each, `key=value`. An empty `IFS` and
 * `set -f` keep the unquoted expansions whole, without double quotes.
 */
export const PROBE_SCRIPT =
  'set -f; IFS=; ' +
  'if command -v claude >/dev/null 2>&1 || [ -x $HOME/.local/bin/claude ]; then echo claude=yes; else echo claude=no; fi; ' +
  `if [ -f ${PACKAGE_VERSION_FILE} ]; then echo orbital=yes; else echo orbital=no; fi; ` +
  'echo user=$(id -un); echo home=$HOME; ' +
  'if [ -d /mnt/c ]; then echo drives=yes; else echo drives=no; fi';

export function probeArgv(distro: string): string[] {
  return [...inDistro(distro), 'sh', '-lc', PROBE_SCRIPT];
}

/**
 * A probe's output. Anything it did not say counts as "no": a probe that
 * failed or timed out is passed as null by the caller, and found nothing.
 */
export function parseProbe(stdout: string): DistroProbe {
  const said = new Map<string, string>();
  for (const line of stdout.split('\n')) {
    const m = /^(claude|orbital|user|home|drives)=(.*)$/.exec(line.trim());
    if (m) said.set(m[1], m[2]);
  }
  const user = said.get('user');
  const home = said.get('home');
  const drives = said.get('drives');
  return {
    claude: said.get('claude') === 'yes',
    orbital: said.get('orbital') === 'yes',
    user: user ? user : null,
    home: home && posix.isAbsolute(home) ? home : null,
    drives: drives === 'yes' ? true : drives === 'no' ? false : null,
  };
}

/** The file in the app's data where the distribution the user chose is kept. */
export const REMEMBERED_DISTRO_FILE = 'wsl-distribution.json';

/** The remembered choice from its file; null for none, or anything that is not a distribution name. */
export function parseRememberedDistro(text: string | null): string | null {
  if (!text) return null;
  try {
    const value: unknown = (JSON.parse(text) as { distro?: unknown }).distro;
    return isDistroName(value) ? value : null;
  } catch {
    return null;
  }
}

export function serializeRememberedDistro(distro: string): string {
  return `${JSON.stringify({ distro: requireDistro(distro) })}\n`;
}

/** What the WSL list leaves to choose from, before any probe: an outcome already, or the candidates. */
export type WslCandidates = Exclude<WslStart, { kind: 'ready' } | { kind: 'choose' }> | { kind: 'candidates'; candidates: WslDistro[] };

/**
 * The distributions Orbital could run in: listed, not another tool's own
 * (Docker Desktop's, say), and on WSL 2. With none, why: WSL missing, no
 * distribution, only WSL 1 ones (the default first), only tools'.
 *
 * With no distribution listed, a `--status` that failed reads as WSL not
 * installed. The two are hard to tell apart on every Windows build, and the
 * command offered for the first (`wsl --install`) installs Ubuntu as well, so
 * mistaking one for the other still leads somewhere.
 */
export function wslCandidates(input: { status: WslCall; list: WslCall }): WslCandidates {
  const distros = input.list.spawn === 'ok' ? parseDistroList(input.list.stdout) : [];
  if (distros.length === 0) return wslCallOk(input.status) ? { kind: 'no-distro' } : { kind: 'wsl-missing' };
  const usable = distros.filter((d) => isUsableDistro(d.name));
  if (usable.length === 0) return { kind: 'needs-ubuntu' };
  const candidates = usable.filter((d) => d.version === 2);
  if (candidates.length === 0) return { kind: 'wsl1', distro: (usable.find((d) => d.isDefault) ?? usable[0]).name };
  return { kind: 'candidates', candidates };
}

/**
 * Distributions other tools install for themselves, which are never a place
 * for Orbital's server: no dpkg, no user, not the user's own Linux.
 */
const TOOL_DISTRO = /^(?:docker-desktop(?:-data)?|rancher-desktop.*|podman-machine.*)$/i;

export function isUsableDistro(name: string): boolean {
  return !TOOL_DISTRO.test(name);
}

/**
 * Which distribution Orbital runs in (spec § Launch states), by evidence,
 * never by the list's order (WSL lists the default first, so the order
 * moves with it). Among the candidates (`wslCandidates`):
 *
 * 1. the one the user chose before, while it is still a candidate;
 * 2. the only one with Orbital's server installed — someone who already
 *    runs Orbital in a distribution keeps it;
 * 3. the only one where Claude Code resolves for the default user;
 * 4. the WSL default;
 * 5. the only candidate;
 * 6. otherwise the user is asked (`choose`), as they are with `forceChoice`
 *    ("Use another distribution") whenever there is more than one.
 *
 * `probes` holds a probe per candidate by name; a missing or null one (it
 * failed, or timed out) found nothing. They are not needed when the
 * remembered choice decides.
 */
export function decideWslStart(input: {
  status: WslCall;
  list: WslCall;
  remembered: string | null;
  probes: Readonly<Record<string, DistroProbe | null>>;
  forceChoice?: boolean;
}): WslStart {
  const found = wslCandidates(input);
  if (found.kind !== 'candidates') return found;
  const candidates: DistroCandidate[] = found.candidates.map((d) => {
    const probe = input.probes[d.name] ?? null;
    return {
      name: d.name,
      isDefault: d.isDefault,
      claude: probe?.claude ?? false,
      orbital: probe?.orbital ?? false,
      root: probe?.user === 'root',
    };
  });
  const ready = (distro: string, why: DistroReason): WslStart => ({ kind: 'ready', distro, why });
  const only = (matching: DistroCandidate[]) => (matching.length === 1 ? matching[0].name : null);

  if (input.forceChoice && candidates.length > 1) return { kind: 'choose', candidates };
  if (input.remembered && candidates.some((c) => c.name === input.remembered)) return ready(input.remembered, 'remembered');
  const withOrbital = only(candidates.filter((c) => c.orbital));
  if (withOrbital) return ready(withOrbital, 'orbital-installed');
  const withClaude = only(candidates.filter((c) => c.claude));
  if (withClaude) return ready(withClaude, 'claude');
  const byDefault = candidates.find((c) => c.isDefault);
  if (byDefault) return ready(byDefault.name, 'default');
  if (candidates.length === 1) return ready(candidates[0].name, 'only');
  return { kind: 'choose', candidates };
}

/** The one log line saying which distribution was used, and why. */
export function describeDistroChoice(distro: string, why: DistroReason): string {
  const because: Record<DistroReason, string> = {
    remembered: 'the distribution chosen before',
    chosen: 'chosen just now',
    'orbital-installed': 'the only one with Orbital’s server installed',
    claude: 'the only one where Claude Code is installed',
    default: 'the WSL default',
    only: 'the only usable one',
  };
  return `Orbital runs its server in the WSL distribution ${distro}: ${because[why]}.`;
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
