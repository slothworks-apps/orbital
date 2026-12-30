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

/**
 * Stop a server a crashed shell left behind; its pid is the one its health
 * named, inside WSL. Signal `0` sends nothing: `kill -0` exits 0 while the
 * process is still there.
 */
export function killArgv(distro: string, pid: number, signal: 'TERM' | 'KILL' | '0'): string[] {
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
  /** `claude` resolves for the default user, as the server will look for it. */
  claude: boolean;
  /** Orbital's server package is installed there. */
  orbital: boolean;
  /** dpkg is there: the server package can be installed. */
  dpkg: boolean;
  /** The default user's name; null when it did not say. */
  user: string | null;
  /** The default user's home; null when it did not say. */
  home: string | null;
  /** Where Windows drives are mounted (`DriveRoot`); null when it did not say. */
  driveRoot: DriveRoot;
};

/**
 * One probe's outcome: what it found, or `no-answer` when it timed out or
 * could not run — never read as "found nothing", since a cold WSL boots each
 * distribution on its first call.
 */
export type ProbeOutcome = DistroProbe | 'no-answer';

/** A distribution Orbital could run in, with what is known of it. */
export type DistroCandidate = {
  name: string;
  isDefault: boolean;
  /** Its probe answered; false: it is shown as not having answered, nothing known. */
  answered: boolean;
  claude: boolean;
  orbital: boolean;
  /** Its default user is root: the server and every session would run as root. */
  root: boolean;
};

/** Why a distribution was used: a choice remembered or just made, or the evidence below. */
export type DistroReason = 'remembered' | 'chosen' | 'claude' | 'orbital-installed' | 'default' | 'only';

/**
 * The launch states `decideWslStart` can end in; `ready` with the
 * distribution to use; `choose` to ask; or `probe` — it needs these
 * distributions probed before it can say.
 */
export type WslStart =
  | { kind: 'wsl-missing' }
  | { kind: 'no-distro' }
  | { kind: 'needs-ubuntu' }
  | { kind: 'wsl1'; distro: string }
  | { kind: 'ready'; distro: string; why: DistroReason }
  | { kind: 'choose'; candidates: DistroCandidate[] }
  | { kind: 'probe'; names: string[] };

/**
 * Answer, without reading any profile, what choosing a distribution needs:
 * the default user and home; whether `claude` resolves the way the server
 * resolves it (`server/src/env/loginPath.ts`, `runner/claudeCli.ts`) — the
 * login shell's `command -v claude`, its failure tolerated, then the
 * server's fallback directories; whether Orbital's server and dpkg are
 * installed; and where the Windows drives are mounted, from `/proc/mounts`
 * (a drive's mount point, `C:\` → `/mnt/c`), not from whether a directory
 * exists. One `key=value` line each. Run with plain `sh -c`; an empty `IFS`
 * and `set -f` keep the unquoted expansions whole, without double quotes.
 */
export const PROBE_SCRIPT = [
  'set -f; IFS=',
  'u=$(id -un); echo user=$u; echo home=$HOME',
  's=${SHELL:-}; if [ -z $s ]; then s=$(getent passwd $u | cut -d: -f7); fi; if [ -z $s ]; then s=/bin/sh; fi',
  'c=no',
  "if command -v timeout >/dev/null 2>&1; then timeout 10 $s -lc 'command -v claude' </dev/null >/dev/null 2>&1 && c=yes; " +
    "else $s -lc 'command -v claude' </dev/null >/dev/null 2>&1 && c=yes; fi",
  'for d in /opt/homebrew/bin /usr/local/bin $HOME/.local/bin $HOME/.claude/local; do if [ -x $d/claude ]; then c=yes; fi; done',
  'echo claude=$c',
  `if [ -f ${PACKAGE_VERSION_FILE} ]; then echo orbital=yes; else echo orbital=no; fi`,
  'if command -v dpkg >/dev/null 2>&1 || [ -x /usr/bin/dpkg ]; then echo dpkg=yes; else echo dpkg=no; fi',
  "m=$(awk '$3 ~ /^(9p|drvfs)$/ && ($1 ~ /^[A-Za-z]:/ || $4 ~ /path=[A-Za-z]:/) {print $2; exit}' /proc/mounts 2>/dev/null)",
  // A drive mounted under a file system the line above does not name
  // (virtiofs, say) is still a drive: anything mounted at `/mnt/c` counts.
  "if [ -z $m ]; then m=$(awk -v p=/mnt/c '$2 == p {print $2; exit}' /proc/mounts 2>/dev/null); fi",
  'echo drive=${m:-none}',
].join('; ');

export function probeArgv(distro: string): string[] {
  return [...inDistro(distro), 'sh', '-c', PROBE_SCRIPT];
}

/** A drive's mount point (`/mnt/c`) as the root that holds the drives (`/mnt`); `false` for none. */
export function driveRootFromMount(mount: string | undefined): DriveRoot {
  if (mount === undefined) return null;
  if (mount === 'none' || mount === '') return false;
  const normal = posix.normalize(mount);
  if (!posix.isAbsolute(normal) || !/^[A-Za-z]$/.test(posix.basename(normal))) return null;
  return posix.dirname(normal);
}

/** A probe's output; what it did not say counts as no, or as unknown where unknown is safer. */
export function parseProbe(stdout: string): DistroProbe {
  const said = new Map<string, string>();
  for (const line of stdout.split('\n')) {
    const m = /^(claude|orbital|dpkg|user|home|drive)=(.*)$/.exec(line.trim());
    if (m) said.set(m[1], m[2]);
  }
  const user = said.get('user');
  const home = said.get('home');
  return {
    claude: said.get('claude') === 'yes',
    orbital: said.get('orbital') === 'yes',
    dpkg: said.get('dpkg') === 'yes',
    user: user ? user : null,
    home: home && posix.isAbsolute(home) ? home : null,
    driveRoot: driveRootFromMount(said.get('drive')),
  };
}

/** The file in the app's data where the distribution in use is kept, chosen or picked by evidence. */
export const REMEMBERED_DISTRO_FILE = 'wsl-distribution.json';
/** The file where the distribution the last server was started in is kept: its pid means something only there. */
export const SERVER_DISTRO_FILE = 'wsl-server-distribution.json';

/** A remembered distribution from its file; null for none, or anything that is not a distribution name. */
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

/**
 * Distributions other tools install for themselves, which are never a place
 * for Orbital's server: no dpkg, no user, not the user's own Linux.
 */
const TOOL_DISTRO = /^(?:docker-desktop(?:-data)?|rancher-desktop.*|podman-machine.*)$/i;

export function isUsableDistro(name: string): boolean {
  return !TOOL_DISTRO.test(name);
}

/**
 * Which distribution Orbital runs in (spec § Which distribution), by
 * evidence, never by the list's order (WSL lists the default first, so the
 * order moves with it). Called again with more probes until it stops asking
 * for them (`probe`), so a remembered distribution is the only one probed.
 *
 * 1. The remembered one, while it is listed, usable and has dpkg (or did not
 *    answer: it is used, and the install says what is wrong). On WSL 1 now:
 *    the `wsl1` state for it, never a silent move elsewhere.
 * 2. Otherwise every usable WSL 2 distribution is probed; one without dpkg
 *    is no candidate. One that did not answer (after main's one retry)
 *    stops the evidence: the user is asked, with it marked.
 * 3. The only candidate where Claude Code resolves for the default user.
 * 4. The only one with Orbital's server installed.
 * 5. The WSL default. 6. The only candidate. 7. Otherwise ask.
 *
 * `forceChoice` ("Choose Linux distribution…", "Use another distribution")
 * skips the remembered one and asks whenever there is more than one.
 */
export function decideWslStart(input: {
  status: WslCall;
  list: WslCall;
  remembered: string | null;
  probes: Readonly<Record<string, ProbeOutcome | undefined>>;
  forceChoice?: boolean;
}): WslStart {
  const distros = input.list.spawn === 'ok' ? parseDistroList(input.list.stdout) : [];
  if (distros.length === 0) return wslCallOk(input.status) ? { kind: 'no-distro' } : { kind: 'wsl-missing' };
  const usable = distros.filter((d) => isUsableDistro(d.name));
  if (usable.length === 0) return { kind: 'needs-ubuntu' };
  const ready = (distro: string, why: DistroReason): WslStart => ({ kind: 'ready', distro, why });

  const remembered = input.forceChoice ? undefined : usable.find((d) => d.name === input.remembered);
  if (remembered) {
    if (remembered.version === 1) return { kind: 'wsl1', distro: remembered.name };
    const probe = input.probes[remembered.name];
    if (probe === undefined) return { kind: 'probe', names: [remembered.name] };
    if (probe === 'no-answer' || probe.dpkg) return ready(remembered.name, 'remembered');
    // It has lost dpkg: the evidence below, without it.
  }

  const wsl2 = usable.filter((d) => d.version === 2);
  if (wsl2.length === 0) return { kind: 'wsl1', distro: (usable.find((d) => d.isDefault) ?? usable[0]).name };
  const unprobed = wsl2.filter((d) => input.probes[d.name] === undefined).map((d) => d.name);
  if (unprobed.length > 0) return { kind: 'probe', names: unprobed };

  const candidates: DistroCandidate[] = [];
  for (const d of wsl2) {
    const probe = input.probes[d.name];
    if (probe === 'no-answer') {
      candidates.push({ name: d.name, isDefault: d.isDefault, answered: false, claude: false, orbital: false, root: false });
    } else if (probe?.dpkg) {
      candidates.push({ name: d.name, isDefault: d.isDefault, answered: true, claude: probe.claude, orbital: probe.orbital, root: probe.user === 'root' });
    }
  }
  if (candidates.length === 0) return { kind: 'needs-ubuntu' };
  if (input.forceChoice) return candidates.length > 1 ? { kind: 'choose', candidates } : ready(candidates[0].name, 'only');
  if (candidates.some((c) => !c.answered)) return { kind: 'choose', candidates };

  const only = (matching: DistroCandidate[]) => (matching.length === 1 ? matching[0].name : null);
  const withClaude = only(candidates.filter((c) => c.claude));
  if (withClaude) return ready(withClaude, 'claude');
  const withOrbital = only(candidates.filter((c) => c.orbital));
  if (withOrbital) return ready(withOrbital, 'orbital-installed');
  const byDefault = candidates.find((c) => c.isDefault);
  if (byDefault) return ready(byDefault.name, 'default');
  if (candidates.length === 1) return ready(candidates[0].name, 'only');
  return { kind: 'choose', candidates };
}

/** How many distributions there are to choose between: usable, WSL 2. */
export function usableDistroCount(list: WslCall): number {
  const distros = list.spawn === 'ok' ? parseDistroList(list.stdout) : [];
  return distros.filter((d) => isUsableDistro(d.name) && d.version === 2).length;
}

/** The one log line saying which distribution was used, and why. */
export function describeDistroChoice(distro: string, why: DistroReason): string {
  const because: Record<DistroReason, string> = {
    remembered: 'the distribution used before',
    chosen: 'chosen just now',
    claude: 'the only one where Claude Code is installed',
    'orbital-installed': 'the only one with Orbital’s server installed',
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

/** Where WSL mounts Windows drives unless `[automount] root` says otherwise. */
export const DEFAULT_DRIVE_ROOT = '/mnt';

/**
 * Where this distribution's Windows drives are: the directory holding the
 * per-letter mount points (`/mnt`, or a custom `[automount] root`), `false`
 * when no drive is mounted at all, `null` when it is not known (no probe
 * answered) — read as the default.
 */
export type DriveRoot = string | false | null;

function driveRootOf(root: DriveRoot): string | null {
  if (root === false) return null;
  return root ?? DEFAULT_DRIVE_ROOT;
}

/** `<root>/<letter>[/…]` → the letter and the rest; null for any other path. */
function driveOf(normal: string, root: string): { letter: string; rest: string[] } | null {
  const prefix = root === '/' ? '/' : `${root}/`;
  if (!normal.startsWith(prefix)) return null;
  const segments = normal.slice(prefix.length).split('/').filter((s) => s !== '');
  if (segments.length === 0 || !/^[A-Za-z]$/.test(segments[0])) return null;
  return { letter: segments[0], rest: segments.slice(1) };
}

/**
 * A Linux path in the distribution as Explorer reaches it: a path under the
 * drive root (`/mnt/c/a/b`) is the drive's (`C:\a\b`), anything else is under
 * `\\wsl.localhost\<distro>\`. Null for what is not an absolute Linux path,
 * or holds a backslash, which Windows would read as a separator.
 */
export function wslToWindows(linuxPath: string, distro: string, driveRoot: DriveRoot = null): string | null {
  if (typeof linuxPath !== 'string' || linuxPath.includes('\0') || linuxPath.includes('\\')) return null;
  if (!posix.isAbsolute(linuxPath) || !isDistroName(distro)) return null;
  const normal = posix.normalize(linuxPath);
  const root = driveRootOf(driveRoot);
  const drive = root ? driveOf(normal, root) : null;
  if (drive) return `${drive.letter.toUpperCase()}:\\${drive.rest.join('\\')}`;
  const segments = normal.split('/').filter((s) => s !== '');
  return `\\\\wsl.localhost\\${distro}\\${segments.join('\\')}`;
}

/**
 * The same `\\wsl.localhost\…` path as `\\wsl$\…`, which is all some
 * Windows 10 builds resolve; empty for a path that is not one.
 */
export function wslUncAlternatives(windowsPath: string): string[] {
  const m = /^\\\\wsl\.localhost\\(.*)$/i.exec(windowsPath);
  return m ? [windowsPath, `\\\\wsl$\\${m[1]}`] : [windowsPath];
}

const WSL_UNC = /^\\\\(?:wsl\.localhost|wsl\$)\\([^\\]+)(?:\\(.*))?$/i;

/**
 * A Windows path as the distribution reaches it: `C:\a\b` is `<root>/c/a/b`
 * (`/mnt/c/a/b` by default), `\\wsl.localhost\<distro>\…` and
 * `\\wsl$\<distro>\…` are the Linux path itself. Null for anything else — a
 * network share, another distribution, a relative or drive-relative path,
 * a drive where this distribution mounts none — which WSL cannot reach.
 */
export function windowsToWsl(windowsPath: string, distro: string, driveRoot: DriveRoot = null): string | null {
  if (typeof windowsPath !== 'string' || windowsPath.includes('\0') || !isDistroName(distro)) return null;
  let p = windowsPath.replace(/\//g, '\\');
  // Win32 file namespace: `\\?\C:\…` and `\\?\UNC\server\…`.
  if (/^\\\\\?\\UNC\\/i.test(p)) p = `\\\\${p.slice(8)}`;
  else if (p.startsWith('\\\\?\\')) p = p.slice(4);

  const drive = /^([A-Za-z]):\\/.exec(p);
  if (drive) {
    const root = driveRootOf(driveRoot);
    if (!root) return null;
    const segments = win32.normalize(p).slice(3).split('\\').filter((s) => s !== '');
    return posix.join(root, drive[1].toLowerCase(), ...segments);
  }
  const unc = WSL_UNC.exec(p);
  if (unc) {
    if (unc[1].toLowerCase() !== distro.toLowerCase()) return null;
    const segments = (unc[2] ?? '').split('\\').filter((s) => s !== '');
    return posix.normalize(`/${segments.join('/')}`);
  }
  return null;
}
