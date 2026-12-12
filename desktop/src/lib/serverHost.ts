/**
 * The three ways the shell runs its server, as one seam (spec
 * 2026-12-12-windows-and-linux-desktop-design § The shape):
 *
 * | host      | platform | the server                                              |
 * |-----------|----------|---------------------------------------------------------|
 * | `bundled` | macOS    | the one in the app, `utilityProcess.fork`, as always    |
 * | `package` | Linux    | the `orbital` package's, spawned                        |
 * | `wsl`     | Windows  | the `orbital` package's inside WSL, spawned via wsl.exe |
 *
 * Pure descriptions: `main.ts` forks or spawns what `serverLaunch` returns
 * and acts on `hostBehaviour`. Nothing here may import electron.
 */
import type { DesktopPlatform, ServerHost } from './platform';
import {
  PACKAGE_MIGRATIONS_DIR,
  PACKAGE_NODE,
  PACKAGE_REQUIRED_FILES,
  PACKAGE_SERVER_ENTRY,
  PACKAGE_WEB_DIR,
} from './linuxPackage';
import { killArgv, serverArgv, tokenArgv, WSL_EXE, wslServerEnv } from './wsl';

export type { ServerHost } from './platform';

export function serverHostFor(platform: DesktopPlatform): ServerHost {
  switch (platform) {
    case 'darwin':
      return 'bundled';
    case 'linux':
      return 'package';
    case 'win32':
      return 'wsl';
  }
}

/**
 * Where the shell probes the server and loads the window from. WSL 2 forwards
 * `localhost` to Windows; `127.0.0.1` is not forwarded on older builds.
 */
export function serverBaseUrl(host: ServerHost, port: number): string {
  return host === 'wsl' ? `http://localhost:${port}` : `http://127.0.0.1:${port}`;
}

export interface HostBehaviour {
  /** The server listens to `child.postMessage` (`process.parentPort` exists only in a utility process). */
  messages: boolean;
  /** How long a started server gets to answer health. */
  healthTimeoutMs: number;
  /**
   * How a desktop-owned server found at launch is judged: by whether its
   * parent pid is alive, or always as an orphan — across WSL a pid cannot be
   * checked, and the single-instance lock means no other shell owns it.
   */
  ownerAlive: 'pid' | 'never';
  /** Where the token comes from: the data dir on this machine, or a `wsl.exe` call (cached). */
  token: 'file' | 'wsl';
  /** How an orphan is stopped: a signal from here, or `kill` inside WSL. */
  orphan: 'signal' | 'wsl';
  /** The missing-CLI dialog's file picker returns a path the server can use. */
  cliPrompt: boolean;
  /** The system folder dialog returns a path the server can use. */
  chooseDirectory: boolean;
  /** Paths the server sends are this machine's own, or Linux paths in WSL that need translating. */
  paths: 'native' | 'wsl';
  /** A server that does not start: the app's dialog, or a launch window with its output. */
  startFailure: 'dialog' | 'launch-window';
}

/** What the Mac has always given a server to answer: its login shell's PATH and the CLI probe come first. */
export const HEALTH_TIMEOUT_MS = 15_000;
/** WSL adds a VM, a login shell in it and a cold filesystem. */
export const WSL_HEALTH_TIMEOUT_MS = 30_000;

const BEHAVIOUR: Record<ServerHost, HostBehaviour> = {
  bundled: {
    messages: true,
    healthTimeoutMs: HEALTH_TIMEOUT_MS,
    ownerAlive: 'pid',
    token: 'file',
    orphan: 'signal',
    cliPrompt: true,
    chooseDirectory: true,
    paths: 'native',
    startFailure: 'dialog',
  },
  package: {
    messages: false,
    healthTimeoutMs: HEALTH_TIMEOUT_MS,
    ownerAlive: 'pid',
    token: 'file',
    orphan: 'signal',
    cliPrompt: true,
    chooseDirectory: true,
    paths: 'native',
    startFailure: 'launch-window',
  },
  wsl: {
    messages: false,
    healthTimeoutMs: WSL_HEALTH_TIMEOUT_MS,
    ownerAlive: 'never',
    token: 'wsl',
    orphan: 'wsl',
    // The picker would return a Windows path; the web app's own `missing`
    // state names the CLI inside WSL instead.
    cliPrompt: false,
    chooseDirectory: false,
    paths: 'wsl',
    startFailure: 'launch-window',
  },
};

export function hostBehaviour(host: ServerHost): HostBehaviour {
  return BEHAVIOUR[host];
}

export type ServerLaunch =
  | { kind: 'fork'; entry: string; env: NodeJS.ProcessEnv }
  | {
      kind: 'spawn';
      command: string;
      args: string[];
      env: NodeJS.ProcessEnv;
      /** Files on this machine that must exist first; missing ones mean the package is gone. */
      requires: readonly string[];
    };

export type LaunchContext = {
  /** This process's environment, which a local server inherits. */
  env: NodeJS.ProcessEnv;
  appVersion: string;
  /** This process's pid, which a local server watches. */
  parentPid: number;
  /** The server inside the app, for `bundled`. */
  bundled: { entry: string; staticDir: string; migrationsDir: string };
  /** The distribution, for `wsl`. */
  wslDistro?: string;
};

/**
 * How to start the server on this host (spec § Environment the shell passes
 * to a server it starts). `ORBITAL_HEADLESS` is never passed on, so the
 * server is a member of kind `desktop`; `ORBITAL_PORT` is passed through.
 */
export function serverLaunch(host: ServerHost, ctx: LaunchContext): ServerLaunch {
  switch (host) {
    case 'bundled':
      return {
        kind: 'fork',
        entry: ctx.bundled.entry,
        env: {
          ...ctx.env,
          // An app launched from Finder inherits a bare PATH; the server rebuilds
          // it from the login shell so the CLI and the tools sessions run can be
          // found (spec 2026-09-16-electron-wrapper-design § 3).
          ORBITAL_RESOLVE_PATH: '1',
          ORBITAL_STATIC_DIR: ctx.bundled.staticDir,
          // The bundle's own default migrations path is relative to its source
          // module, so it is wrong by construction once bundled — always pass this.
          ORBITAL_MIGRATIONS_DIR: ctx.bundled.migrationsDir,
          // What the phone's `hello` and the health payload report as this build
          // (spec 2026-10-07-version-compatibility-design); unset, it says 'dev'.
          ORBITAL_VERSION: ctx.appVersion,
          // The server stops itself once this process is gone, so a crash leaves
          // no orphan, and health names it, so a next launch can tell one apart.
          ORBITAL_PARENT_PID: String(ctx.parentPid),
        },
      };
    case 'package': {
      const env: NodeJS.ProcessEnv = {
        ...ctx.env,
        ORBITAL_STATIC_DIR: PACKAGE_WEB_DIR,
        ORBITAL_MIGRATIONS_DIR: PACKAGE_MIGRATIONS_DIR,
        ORBITAL_RESOLVE_PATH: '1',
        ORBITAL_VERSION: ctx.appVersion,
        ORBITAL_PARENT_PID: String(ctx.parentPid),
      };
      delete env.ORBITAL_HEADLESS;
      delete env.ORBITAL_HOST_OS;
      return { kind: 'spawn', command: PACKAGE_NODE, args: [PACKAGE_SERVER_ENTRY], env, requires: PACKAGE_REQUIRED_FILES };
    }
    case 'wsl': {
      if (!ctx.wslDistro) throw new Error('no WSL distribution to start the server in');
      return {
        kind: 'spawn',
        command: WSL_EXE,
        args: serverArgv(ctx.wslDistro, wslServerEnv({ appVersion: ctx.appVersion, port: ctx.env.ORBITAL_PORT })),
        // wsl.exe's own environment; the server's is set inside WSL by the argv.
        env: ctx.env,
        requires: [],
      };
    }
  }
}

/** The `wsl.exe` argv that prints the token; null where the token is a file on this machine. */
export function tokenCommand(host: ServerHost, distro: string | null): string[] | null {
  return host === 'wsl' && distro ? tokenArgv(distro) : null;
}

/** The `wsl.exe` argv that stops an orphan; null where a signal from here does. */
export function orphanStopCommand(host: ServerHost, distro: string | null, pid: number, signal: 'TERM' | 'KILL'): string[] | null {
  return host === 'wsl' && distro ? killArgv(distro, pid, signal) : null;
}
