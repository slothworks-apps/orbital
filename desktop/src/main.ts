import {
  app,
  autoUpdater as nativeUpdater,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  powerMonitor,
  screen,
  session,
  shell,
  Tray,
  utilityProcess,
  type BrowserWindowConstructorOptions,
  type UtilityProcess,
  type WebContents,
} from 'electron';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { access } from 'node:fs/promises';
import { pipeline } from 'node:stream';
import { createReadStream, existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { autoUpdater } from 'electron-updater';
import { parseServerMessage, type MainMessage } from '@orbital/shared/remote/serverUpdate';
import type { UpdateChannel } from '@orbital/shared/updateChannel';
import { apiTokenPath, authCookies, bearerHeaders, parseApiToken } from './lib/apiToken';
import { appMenuTemplate, parseMenuCommands, type MenuCommand } from './lib/appMenu';
import { parseTerminalFocused, terminalIgnoresMenu, terminalKeyDecision } from './lib/terminalKeys';
import {
  parseShortcutModifier,
  platformTraits,
  shortcutMode,
  type DesktopInfo,
  type ShortcutModifier,
} from './lib/platform';
import { hostBehaviour, serverLaunch, serverStopCommand, tokenCommand } from './lib/serverHost';
import {
  decideWslStart,
  describeDistroChoice,
  decodeWslOutput,
  describeWslFailure,
  dpkgCheckArgv,
  installArgv,
  isDpkgLockError,
  lastLines,
  listArgv,
  parseProbe,
  parseRememberedDistro,
  probeArgv,
  REMEMBERED_DISTRO_FILE,
  serializeRememberedDistro,
  serverPackageStep,
  statusArgv,
  versionArgv,
  windowsToWsl,
  WSL_CALL_ENV,
  WSL_EXE,
  wslCallOk,
  SERVER_DISTRO_FILE,
  usableDistroCount,
  wslToWindows,
  wslUncAlternatives,
  type DistroReason,
  type DriveRoot,
  type ProbeOutcome,
  type WslCall,
} from './lib/wsl';
import {
  launchPageUrl,
  launchView,
  parseLaunchRequest,
  type LaunchActionResult,
  type LaunchView,
  type LaunchState,
  type StartingStep,
} from './lib/launchState';
import {
  checkSignedFeed,
  FEED_FILE,
  FEED_SIGNATURE_FILE,
  feedUrlFromAppUpdateYml,
  parseUpdateKey,
  UPDATE_KEY_RESOURCE,
  type HeldUpdateInfo,
} from './lib/updateSignature';
import { decideQuit, decideWindowClose, WorkingSessions } from './lib/background';
import { pickerStartPath, wslPickedPath, wslPickerStart, type WslPick } from './lib/chooseDirectory';
import { parseRevealPath } from './lib/showInFolder';
import { installedEditors, parseOpenInEditor } from './lib/openInEditor';
import { browserExtensionDir } from './lib/browserExtension';
import { parseEditCommand } from './lib/editCommand';
import {
  decideWindowButtons,
  mainWindowUrl,
  parseMainWindowPath,
  parseThemeBackground,
  parseWindowButtonsVisible,
} from './lib/mainWindow';
import { SessionNotifier, parseNotificationSettings, type SessionNotification } from './lib/notifications';
import {
  alertSoundName,
  parseAlertFrame,
  parseAlertSoundSetting,
  parseOpenSession,
  RungAlerts,
  shouldRing,
  soundNamesOf,
  type FocusedView,
} from './lib/armedAlert';
import { RingReplaces } from '@orbital/shared/alerts';
import { standingNotice } from './lib/standingNotice';
import { PRESENCE_IDLE_SECONDS, PRESENCE_POLL_MS, presenceReport } from './lib/presence';
import { probeNotificationPermission } from './lib/notificationPermission';
import { probeHealth, probeVite } from './lib/probe';
import { startSessionsFeed } from './lib/sessionsFeed';
import {
  decideDetach,
  decideNotificationClick,
  growForSubagent,
  isSessionId,
  parseSubagentPanelMessage,
  sessionWindowUrl,
  shrinkAfterSubagent,
  toCssPx,
  toDip,
  type Bounds,
  type SubagentGrowth,
  type SubagentPanelAnswer,
  type SubagentPanelMessage,
} from './lib/sessionWindows';
import {
  classifyChildExit,
  decideFrameNavigation,
  decideNavigation,
  decideAttach,
  decideStartup,
  decideWindowTarget,
  desktopOwner,
  needsCliPrompt,
  serverUrl,
  VITE_URL,
  type HealthInfo,
} from './lib/startup';
import {
  checkAnswerMessage,
  channelStep,
  UpdateChecks,
  checkIsDue,
  IDLE_SETTLE_MS,
  parseAutoDownload,
  parseChannelSetting,
  parseSkippedVersion,
  parseUpdateAction,
  parseUpdateReceipt,
  receiptAtLaunch,
  serializeSkippedVersion,
  serializeUpdateReceipt,
  serverStateDue,
  shouldCheckForUpdates,
  SKIPPED_VERSION_FILE,
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_RECEIPT_FILE,
  updateSize,
  UpdateFlow,
  type SentServerState,
  type UpdateCheckAnswer,
  type UpdateReceipt,
  type UpdateStep,
} from './lib/updates';
import {
  atLeast,
  cascadeFrom,
  centredIn,
  fitToDisplays,
  parseWindowFrames,
  pathOnOrigin,
  serializeWindowFrames,
  sessionFrameToRemember,
  WINDOW_FRAMES_FILE,
  withMainFrame,
  withSessionFrame,
  type WindowFrames,
} from './lib/windowFrames';

const PORT = Number(process.env.ORBITAL_PORT ?? 4737);
const DEV = process.env.ORBITAL_DESKTOP_DEV === '1';

/**
 * Every per-platform answer (`lib/platform`) and how this platform's server
 * runs (`lib/serverHost`). This file reads them and never asks
 * `process.platform` itself.
 */
const traits = platformTraits(process.platform);
const host = traits.serverHost;
const behaviour = hostBehaviour(host);
/** Where the server is probed and the window loaded from; WSL 2 forwards 127.0.0.1 too. */
const serverBase = serverUrl(PORT);
/** How messages name the server's address. */
const serverAddress = new URL(serverBase).host;
/** The WSL distribution the server runs in, once `resolveWslDistro` has chosen it: the one answer every WSL call, path and the bridge use. */
let wslDistro: string | null = null;
/** The shortcut modifier the renderer last set; null until it does (`set-shortcut-modifier`). */
let shortcutSetting: ShortcutModifier | null = null;

const HEALTH_POLL_INTERVAL_MS = 200;
// How long a started server gets to answer is the host's (`behaviour.healthTimeoutMs`):
// the server resolves the login shell's PATH and probes the CLI's version
// before it listens, which can take seconds on a cold machine.
// How long a server we stop gets to exit before it is killed outright, and
// again after that before we stop waiting for it. Its shutdown closes the
// database and every session's CLI, which is quick; this is the bound on a
// hung one, not the expected time.
const CHILD_EXIT_TIMEOUT_MS = 5_000;
// The local API requests main makes itself; the server answers them at once.
const API_REQUEST_TIMEOUT_MS = 5_000;
// The working-sessions seed after a (re)connect: the largest page
// `GET /api/sessions` gives, and how soon a failed read is tried again.
const SEED_SESSIONS_LIMIT = 200;
const SEED_RETRY_MS = 2_000;

// A detached window holds one detail panel, not the map beside it: it opens
// at the docked panel's own width until a frame is remembered, never shrinks
// below it, and has no maximum (canvas `Feature - Detached window` 22b; spec:
// 2026-09-23-detached-session-windows-design).
const SESSION_WINDOW_WIDTH = 450;
const SESSION_WINDOW_HEIGHT = 820;
const SESSION_WINDOW_MIN_HEIGHT = 520;
// The panel's own top stop, painted before the page loads so the window does
// not flash on open (22b).
const SESSION_WINDOW_BACKGROUND = '#0f1524';
// The colour theme's panel top once a page has said it (`theme-background`):
// a detached window then opens in the theme, not in Deep Field's dark.
let sessionWindowBackground = SESSION_WINDOW_BACKGROUND;
// Row 1 of the panel doubles as the title bar (22b): the lights sit centred on
// that row, and the row's left padding is sized to clear them.
const SESSION_WINDOW_TRAFFIC_LIGHTS = { x: 14, y: 20 };

// The main window has no title bar either (canvas `Feature - Main window
// chrome` 24a; spec: 2026-09-24-main-window-chrome-design): the lights sit
// centred on the expanded sidebar's row 1, whose left padding clears them.
const MAIN_WINDOW_TRAFFIC_LIGHTS = { x: 30, y: 32 };
// The main window's size before it has a remembered frame.
const MAIN_WINDOW_WIDTH = 1440;
const MAIN_WINDOW_HEIGHT = 900;

// A drag or a resize fires its events continuously; the remembered frame is
// written once they have settled for this long (spec:
// 2026-09-24-remembered-window-frames-design).
const FRAME_WRITE_DELAY_MS = 500;
// Detached windows all open from the one remembered frame, so a second one
// steps this far down and to the right of the first rather than hiding it —
// roughly the offset macOS cascades its own windows by.
const SESSION_WINDOW_CASCADE_STEP = 22;

// Packaged, the three things the forked server needs sit beside the app's
// resources; unpackaged (running `electron .` in the repo) they sit in the
// sibling workspaces.
const repoRoot = join(__dirname, '..', '..');
const serverEntry = app.isPackaged
  ? join(process.resourcesPath, 'server', 'index.mjs')
  : join(repoRoot, 'server', 'dist', 'index.mjs');
const staticDir = app.isPackaged
  ? join(process.resourcesPath, 'web')
  : join(repoRoot, 'web', 'dist');
const migrationsDir = app.isPackaged
  ? join(process.resourcesPath, 'drizzle')
  : join(repoRoot, 'server', 'drizzle');
// This one is the desktop workspace's own asset, not a sibling's, so
// unpackaged it sits beside dist/ rather than up in the repo. `nativeImage`
// finds the @2x file itself, and the `Template` in the name is what marks the
// image as one macOS may restyle (spec: 2026-09-22-desktop-background-mode-design).
// Off the Mac it is a coloured image of its own (`traits.trayIcon`).
const ownAsset = (file: string) =>
  app.isPackaged ? join(process.resourcesPath, file) : join(__dirname, '..', 'build', file);
const trayIcon = ownAsset(traits.trayIcon);
/** The window icon where the system does not take it from the bundle or the exe (Linux). */
const windowIcon = traits.windowIcon ? ownAsset(traits.windowIcon) : null;
/** The `.deb` the Windows installer carries (electron-builder.yml `win.extraResources`). */
const carriedServerDeb = app.isPackaged
  ? join(process.resourcesPath, 'server', 'orbital.deb')
  : (process.env.ORBITAL_SERVER_DEB ?? null);

/**
 * The server, however it was started: a utility process on the Mac, a
 * spawned one elsewhere (`lib/serverHost`). Only a utility process has a
 * message channel; a spawned one keeps its last output for the launch window.
 */
type ServerProc = {
  readonly pid: number | undefined;
  kill(): void;
  /** Heard once, when it exits; a spawn that failed counts as an exit. */
  onExit(listener: (code: number) => void): void;
  /** Null where the server has no `process.parentPort` to hear it. */
  postMessage: ((message: MainMessage) => void) | null;
  onMessage(listener: (raw: unknown) => void): void;
  /** What it printed lately; empty where its output goes to this app's console. */
  output(): string;
};

function wrapUtility(proc: UtilityProcess): ServerProc {
  return {
    get pid() {
      return proc.pid;
    },
    kill: () => proc.kill(),
    onExit: (listener) => proc.once('exit', listener),
    postMessage: (message) => proc.postMessage(message),
    onMessage: (listener) => proc.on('message', listener),
    output: () => '',
  };
}

/** How much of a spawned server's output is kept for a launch state. */
const SERVER_OUTPUT_KEEP = 16_384;

/** `decode` reads the child's output: plain UTF-8, or `wsl.exe`'s (`decodeWslOutput`). */
function wrapSpawned(proc: ChildProcess, decode: (chunk: Buffer) => string): ServerProc {
  let output = '';
  const keep = (chunk: Buffer, to: NodeJS.WriteStream) => {
    const text = decode(chunk);
    to.write(text);
    output = (output + text).slice(-SERVER_OUTPUT_KEEP);
  };
  proc.stdout?.on('data', (chunk: Buffer) => keep(chunk, process.stdout));
  proc.stderr?.on('data', (chunk: Buffer) => keep(chunk, process.stderr));
  const listeners: ((code: number) => void)[] = [];
  let exitCode: number | null = null;
  const exit = (code: number) => {
    if (exitCode !== null) return;
    exitCode = code;
    for (const listener of listeners.splice(0)) listener(code);
  };
  // A spawn that fails (the program is missing) emits `error`, and may never emit `exit`.
  proc.on('error', (err) => {
    output += `\n${err.message}\n`;
    exit(-1);
  });
  proc.on('exit', (code) => exit(code ?? -1));
  return {
    get pid() {
      return proc.pid;
    },
    kill: () => {
      proc.kill();
    },
    onExit: (listener) => {
      if (exitCode !== null) listener(exitCode);
      else listeners.push(listener);
    },
    postMessage: null,
    onMessage: () => {},
    output: () => output,
  };
}

let win: BrowserWindow | null = null;
/**
 * What the main window's renderer last asked of the traffic lights: shown with
 * the sidebar expanded, hidden with it collapsed (24b). Kept so leaving full
 * screen, where macOS owns the lights, can put back what the sidebar wants.
 */
let mainWindowButtonsVisible = true;
/**
 * Detached session windows, by session id. Main is the only thing that knows
 * this list (ADR: the-main-process-owns-the-detached-windows); the main
 * window hears it through `detached-changed`.
 */
const sessionWindows = new Map<string, BrowserWindow>();
let tray: Tray | null = null;
let child: ServerProc | null = null;
let feed: { close(): void } | null = null;
/** Every rule about what is worth saying lives in here, not in this file. */
const notifier = new SessionNotifier({ notify: showNotification });
/** What a quit would kill, folded off the same feed the notifier reads. */
const working = new WorkingSessions();
/** The armed alerts already rung, so one ring is one sound however the socket behaves. */
const rungAlerts = new RungAlerts();
/** One moment, one notification: a ring stands in for the session's ordinary notification. */
const ringReplaces = new RingReplaces();
/** The ordinary notification last shown per session, so a ring right after it can take it back. */
const ordinaryShown = new Map<string, Notification>();
/** Settings → Notifications → ARMED ALERT's sound on this Mac; empty is the default. */
let alertSoundSetting = '';
/** The settings as last read, for whether a standing agent's results are told. */
let settingsRead: unknown = null;
/**
 * The session the main window's panel shows, as its renderer last said
 * (`open-session`); null for none. An armed session open in the focused
 * window does not ring (spec 2026-12-21-armed-alert-design § 6).
 */
let mainOpenSession: string | null = null;
/** The Settings preview playing now, stopped by the next one. */
let alertPreview: ChildProcess | null = null;
/** An update: whether to download it, and when it may restart the app (`lib/updates`). */
const updates = new UpdateFlow({ skippedVersion: readSkippedVersion(), receipt: readUpdateReceipt() });
/** True only when this process forked the server — shutdown kills only that. */
let forked = false;
let quitting = false;
/** Set by the quit dialog, so the `app.quit()` it makes passes the guard. */
let quitConfirmed = false;
/** Where the window was sent at startup; a restarted server reloads the same. */
let windowTargetUrl = '';
/** True while a fork-and-wait is in flight; that code owns the child's fate. */
let awaitingStart = false;
/** Exit code of a child that died during a fork-and-wait, for the one dialog. */
let startExit: number | null = null;

/**
 * The remembered frames, read once at launch. Main is the file's only writer,
 * so this copy is always what the file holds, or what it is about to.
 */
let windowFrames: WindowFrames = {};
/** True when `windowFrames` holds something the file does not yet. */
let windowFramesDirty = false;
let windowFramesTimer: ReturnType<typeof setTimeout> | null = null;

function windowFramesPath(): string {
  return join(app.getPath('userData'), WINDOW_FRAMES_FILE);
}

function loadWindowFrames(): void {
  let text: string | null = null;
  try {
    text = readFileSync(windowFramesPath(), 'utf8');
  } catch {
    /* no file yet: every window opens at its default */
  }
  windowFrames = parseWindowFrames(text);
}

/**
 * Write the remembered frames now, if anything changed. Through a temporary
 * file and a rename, so a quit mid-write leaves the old file rather than half
 * of the new one. A failed write costs a remembered frame and nothing else.
 */
function flushWindowFrames(): void {
  if (windowFramesTimer) clearTimeout(windowFramesTimer);
  windowFramesTimer = null;
  if (!windowFramesDirty) return;
  windowFramesDirty = false;
  const path = windowFramesPath();
  try {
    writeFileSync(`${path}.tmp`, serializeWindowFrames(windowFrames));
    renameSync(`${path}.tmp`, path);
  } catch (err) {
    console.error('Orbital could not save the window frames:', err);
  }
}

function updateWindowFrames(next: WindowFrames | null, when: 'soon' | 'now'): void {
  if (next) {
    windowFrames = next;
    windowFramesDirty = true;
  }
  if (when === 'now') {
    flushWindowFrames();
    return;
  }
  if (windowFramesTimer) clearTimeout(windowFramesTimer);
  windowFramesTimer = setTimeout(flushWindowFrames, FRAME_WRITE_DELAY_MS);
}

/**
 * The frame a window is left at. The normal frame, not the current one: a
 * window in full screen or zoomed comes back at the size it had before.
 */
function frameOf(target: BrowserWindow) {
  return target.getNormalBounds();
}

function rememberMainWindow(when: 'soon' | 'now'): void {
  if (!win || win.isDestroyed()) return;
  const path = pathOnOrigin(win.webContents.getURL(), windowTargetUrl);
  updateWindowFrames(withMainFrame(windowFrames, frameOf(win), path), when);
}

/**
 * The frame each detached window opened at, which `sessionFrameToRemember`
 * compares against. Weak, so a closed window takes its entry with it.
 */
const sessionWindowOpenedAt = new WeakMap<BrowserWindow, Bounds>();

function rememberSessionWindow(target: BrowserWindow): void {
  if (target.isDestroyed()) return;
  const opened = sessionWindowOpenedAt.get(target);
  if (!opened) return;
  const frame = sessionFrameToRemember(
    frameOf(target),
    opened,
    subagentGrowth.get(target),
    target.getMinimumSize()[0],
  );
  if (frame) updateWindowFrames(withSessionFrame(windowFrames, frame), 'soon');
}

/** Every display's work area, the primary one first. */
function workAreas() {
  const primary = screen.getPrimaryDisplay();
  return [primary, ...screen.getAllDisplays().filter((d) => d.id !== primary.id)].map((d) => d.workArea);
}

/**
 * `startExit` read without control-flow narrowing. Every read of it follows a
 * `startExit = null` in the same function, so TypeScript narrows the variable
 * to `null` and calls the exit-code branch unreachable — it cannot see the
 * child's `exit` handler, which is the only thing that ever sets a code.
 * Reading through a function yields the declared type instead.
 */
function readStartExit(): number | null {
  return startExit;
}

/**
 * The local API's token, read from the server's data dir on every use: the
 * server mints it on its first start, and deleting the file rotates it
 * (spec 2026-10-03-api-token-and-named-files-design § 1).
 */
function readApiToken(): string | null {
  // In WSL the file is behind a `wsl.exe` call, too slow for every request:
  // `refreshApiToken` reads it whenever a server may have minted a new one.
  if (behaviour.token === 'wsl') return wslToken;
  let text: string | null = null;
  try {
    text = readFileSync(apiTokenPath({ env: process.env, home: homedir(), platform: process.platform }), 'utf8');
  } catch {
    /* not minted yet, or a server too old to have a guard */
  }
  return parseApiToken(text);
}

/** The token as last read from WSL. */
let wslToken: string | null = null;

/** How often a failed token read in WSL is tried, and how long apart. */
const TOKEN_READ_ATTEMPTS = 3;
const TOKEN_READ_RETRY_MS = 500;

/**
 * Read the token again where it is cached (`behaviour.token`); a no-op where
 * it is a file here. A failed read is tried again a couple of times (a
 * server just started may not have written it yet); every failure is logged
 * by `runWsl`, and a token that never came is logged once more here.
 */
async function refreshApiToken(): Promise<void> {
  const argv = tokenCommand(host, wslDistro);
  if (!argv) return;
  for (let attempt = 1; attempt <= TOKEN_READ_ATTEMPTS; attempt++) {
    const read = await runWsl(argv);
    const token = parseApiToken(wslCallOk(read) ? read.stdout : null);
    if (token) {
      wslToken = token;
      return;
    }
    if (attempt < TOKEN_READ_ATTEMPTS) await delay(TOKEN_READ_RETRY_MS);
  }
  console.error(`Orbital could not read the API token in WSL (${wslDistro}); the window will ask for it.`);
  wslToken = null;
}

/** What every main-process request to the server carries. */
function authHeaders(): Record<string, string> {
  return bearerHeaders(readApiToken());
}

/**
 * Hand the token to every window as the cookie the web app carries, before
 * any of them loads — so no window has to enter through `/api/auth`. The
 * windows use the default session (no partition in `webPreferences`).
 */
async function installAuthCookies(): Promise<void> {
  await refreshApiToken();
  const token = readApiToken();
  if (!token) return;
  try {
    await Promise.all(authCookies(token, PORT).map((cookie) => session.defaultSession.cookies.set(cookie)));
  } catch (err) {
    // The window then shows the web app's unauthorized screen, which names the
    // way in; a dialog here would only say the same thing less usefully.
    console.error('Orbital could not set the API token cookie:', err);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** How long one `wsl.exe` call may take; the first one boots the WSL VM. */
const WSL_CALL_TIMEOUT_MS = 60_000;
/** `dpkg -i` of the carried server package. */
const WSL_INSTALL_TIMEOUT_MS = 5 * 60_000;

/**
 * One `wsl.exe` call, its output decoded (`lib/wsl`). Never throws.
 * `stdinFile` is piped to the call's stdin as raw bytes — a read stream of
 * Buffers into the pipe, nothing decoded or re-encoded on the way.
 */
function runWsl(
  args: string[],
  opts: { timeout?: number; stdinFile?: string } = {},
): Promise<WslCall & { stderr: string }> {
  const timeout = opts.timeout ?? WSL_CALL_TIMEOUT_MS;
  return new Promise((resolve) => {
    const proc = execFile(
      WSL_EXE,
      args,
      {
        encoding: 'buffer',
        windowsHide: true,
        timeout,
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, ...WSL_CALL_ENV },
      },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === 'number' ? err.code : null) : 0;
        const spawn: WslCall['spawn'] = !err
          ? 'ok'
          : err.code === 'ENOENT'
            ? 'missing'
            : err.killed
              ? 'timeout'
              : typeof err.code === 'string'
                ? 'failed'
                : 'ok';
        const call = {
          spawn,
          code,
          stdout: decodeWslOutput(stdout ?? Buffer.alloc(0)),
          stderr: decodeWslOutput(stderr ?? Buffer.alloc(0)),
        };
        if (!wslCallOk(call)) console.error(`Orbital: ${describeWslFailure(args, call)}`);
        resolve(call);
      },
    );
    if (opts.stdinFile && proc.stdin) {
      // `pipeline` closes the file whatever ends first: the copy, a read
      // error, or a child that exits early (dpkg refusing, a timeout) and
      // breaks the pipe. The exit code says what happened, not the pipe.
      pipeline(createReadStream(opts.stdinFile), proc.stdin, (err) => {
        if (err && err.code !== 'EPIPE') {
          console.error(`Orbital could not hand ${opts.stdinFile} to WSL:`, err);
        }
      });
    } else {
      proc.stdin?.end();
    }
  });
}

/** How this host starts the server (`lib/serverHost`). */
function currentLaunch() {
  return serverLaunch(host, {
    env: process.env,
    appVersion: app.getVersion(),
    parentPid: process.pid,
    bundled: { entry: serverEntry, staticDir, migrationsDir },
    wslDistro: wslDistro ?? undefined,
  });
}

function startServerProcess(): ServerProc {
  const launch = currentLaunch();
  if (host === 'wsl' && wslDistro) setWslServerDistro(wslDistro);
  if (launch.kind === 'fork') return wrapUtility(utilityProcess.fork(launch.entry, [], { stdio: 'inherit', env: launch.env }));
  return wrapSpawned(
    spawn(launch.command, launch.args, { env: launch.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }),
    host === 'wsl' ? decodeWslOutput : (chunk) => chunk.toString('utf8'),
  );
}

function forkServer(): ServerProc {
  const proc = startServerProcess();

  // The server's messages (spec 2026-10-19-headless-server-design § A Mac,
  // too): a member asked this Mac to update, or the server gave up waiting
  // on it. Anything else is ignored.
  lastServerUpdateState = null;
  proc.onMessage((raw: unknown) => {
    const message = parseServerMessage(raw);
    if (proc !== child || !message) return;
    applyUpdateStep(message.t === 'update_start' ? updates.remoteStart(message.by?.name ?? null, message.when) : updates.remoteCancel());
  });

  proc.onExit((code) => {
    switch (classifyChildExit({ quitting, current: child === proc, awaitingStart })) {
      case 'ignore':
        return;
      case 'abort-start':
        // bringServerUp is waiting on this one; let it report the failure.
        startExit = code;
        child = null;
        return;
      case 'offer-restart':
        child = null;
        reportServerDeath(code).catch(failHard);
        return;
    }
  });

  return proc;
}

/** Poll until the server answers as Orbital, it dies, or we give up on it. */
async function waitForHealth(): Promise<HealthInfo | null> {
  const deadline = Date.now() + behaviour.healthTimeoutMs;
  for (;;) {
    if (startExit !== null) return null; // it died; there is nothing left to answer
    const outcome = await probeHealth(serverBase);
    if (outcome.kind === 'orbital') return outcome.health;
    if (Date.now() >= deadline) return null;
    await delay(HEALTH_POLL_INTERVAL_MS);
  }
}

/** Resolve when `proc` exits, or false once `ms` has passed without it doing so. */
function exited(proc: ServerProc, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    proc.onExit(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

/**
 * Kill the current child, if any, and wait for it to actually be gone — but
 * not forever: one that ignores the polite kill is killed outright, and one
 * that outlives even that is left behind rather than leaving the app hung
 * with no window. The fork after it then fails on the port and says so.
 */
async function discardChild(): Promise<void> {
  const dying = child;
  child = null; // marks the kill as deliberate for the 'exit' handler
  // Under WSL the child is only `wsl.exe`; the server is stopped inside first.
  await stopWslServer();
  if (!dying || dying.pid === undefined) return; // never started, or already gone
  const pid = dying.pid;
  const gone = exited(dying, CHILD_EXIT_TIMEOUT_MS);
  dying.kill();
  if (await gone) return;
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    return; // it went between the two checks
  }
  await exited(dying, CHILD_EXIT_TIMEOUT_MS);
}

/** True when a process with this pid exists, ours to signal or not. */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Poll until nothing answers on the port, or give up after `ms`. */
async function waitForPortFree(ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  for (;;) {
    if ((await probeHealth(serverBase)).kind === 'refused') return true;
    if (Date.now() >= deadline) return false;
    await delay(HEALTH_POLL_INTERVAL_MS);
  }
}

/**
 * Stop a server by its pid, so a fresh one can take the port: an orphan a
 * crashed copy of this app left behind, or under WSL this shell's own. Its
 * pid came from its own authenticated health.
 */
async function stopOrphan(pid: number): Promise<boolean> {
  await signalServer(pid, 'TERM');
  // The port frees before the server's close finishes (relay, federation,
  // runner, the database, the transcriber): wait for the process too, so a
  // new server does not start beside the old one's last writes.
  if ((await waitForPortFree(CHILD_EXIT_TIMEOUT_MS)) && (await waitForServerGone(pid, CHILD_EXIT_TIMEOUT_MS))) return true;
  await signalServer(pid, 'KILL');
  return waitForPortFree(CHILD_EXIT_TIMEOUT_MS);
}

/** Whether the server with this pid still runs: asked inside WSL, where its pid lives, or here. */
async function serverAlive(pid: number): Promise<boolean> {
  if (host === 'wsl') {
    if (wslServerDistro === null) return false;
    const argv = serverStopCommand(host, wslServerDistro, pid, '0');
    // A `wsl.exe` that cannot answer counts as gone: the wait never hangs on it.
    return argv !== null && wslCallOk(await runWsl(argv));
  }
  return processAlive(pid);
}

/** Poll until the server with this pid has exited, or give up after `ms`. */
async function waitForServerGone(pid: number, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  for (;;) {
    if (!(await serverAlive(pid))) return true;
    if (Date.now() >= deadline) return false;
    await delay(HEALTH_POLL_INTERVAL_MS);
  }
}

/**
 * The pid, inside WSL, of the server this shell started there — from its
 * authenticated health (`desktop.pid`). Ending `wsl.exe` does not end it, so
 * quitting, discarding and retrying stop it by this pid.
 */
let wslServerPid: number | null = null;

/**
 * Stop the server this shell started inside WSL and wait for the port to be
 * free; a no-op on other hosts, or before it ever answered. The server's
 * parent watch is the backstop for whatever this misses.
 */
async function stopWslServer(): Promise<void> {
  if (host !== 'wsl') return;
  const pid = wslServerPid;
  wslServerPid = null;
  if (pid !== null) await stopOrphan(pid);
}

/** Learn the pid of the server answering now, as its authenticated health names it. */
async function learnWslServerPid(): Promise<void> {
  if (host !== 'wsl') return;
  const outcome = await probeHealth(serverBase, readApiToken());
  const owner = outcome.kind === 'orbital' ? desktopOwner(outcome.health) : null;
  wslServerPid = owner?.pid ?? null;
}

/**
 * Before a server is started under WSL, the port must be free, so that the
 * health that answers next is the new server's and not a previous one's
 * still on its way out. A desktop-owned server still there is stopped.
 */
async function freePortForStart(): Promise<boolean> {
  if (host !== 'wsl') return true;
  const outcome = await probeHealth(serverBase, readApiToken());
  if (outcome.kind === 'refused') return true;
  const owner = outcome.kind === 'orbital' ? desktopOwner(outcome.health) : null;
  if (owner) return stopOrphan(owner.pid);
  return waitForPortFree(CHILD_EXIT_TIMEOUT_MS);
}

/** A signal to a server: from here, or by `kill` inside WSL, where its pid lives (`serverStopCommand`). */
async function signalServer(pid: number, signal: 'TERM' | 'KILL'): Promise<void> {
  if (host === 'wsl' && wslServerDistro === null) {
    // A pid means something only in its own distribution's pid namespace.
    console.error(`Orbital cannot tell which WSL distribution runs the server with pid ${pid}; it is not signalled.`);
    return;
  }
  const argv = serverStopCommand(host, wslServerDistro, pid, signal);
  if (argv) {
    await runWsl(argv);
    return;
  }
  try {
    process.kill(pid, signal === 'TERM' ? 'SIGTERM' : 'SIGKILL');
  } catch {
    /* already gone, or not ours to signal — the port tells us which */
  }
}

/**
 * Fork the server and wait for it to answer, owning its death in the meantime:
 * on failure this is the only place that reports, and the user retries or quits.
 * Returns null when they chose to quit.
 */
/**
 * `canSwitch`: the launch states may offer "Use another distribution" (WSL,
 * at startup, with more than one candidate), which ends this with
 * `'other-distro'` for the caller to choose again.
 */
async function bringServerUp(opts: { canSwitch?: boolean } = {}): Promise<HealthInfo | null | 'other-distro'> {
  for (;;) {
    // Off the Mac the server is the `orbital` package's; without it there is nothing to start.
    const launch = currentLaunch();
    if (launch.kind === 'spawn' && !launch.requires.every((file) => existsSync(file))) {
      await showLaunchState({ kind: 'package-missing' });
      return null;
    }

    // Off the Mac a launch window says what is happening — at once under
    // WSL, where it is already up, and on Linux only if the wait is noticeable.
    const stopShowing = behaviour.startFailure === 'launch-window' ? showStartingSoon('server') : () => {};
    if (!(await freePortForStart())) {
      stopShowing();
      const answer = await showLaunchState({
        kind: 'no-answer',
        output: `Another server still answers on ${serverAddress} and would not stop.`,
        canSwitch: opts.canSwitch,
      });
      if (answer.kind === 'other-distro') return 'other-distro';
      if (answer.kind !== 'retry') return null;
      continue;
    }

    awaitingStart = true;
    startExit = null;
    const started = forkServer();
    child = started;
    const health = await waitForHealth();
    const exitCode = readStartExit();
    awaitingStart = false;
    startExit = null;
    stopShowing();
    if (quitting) return null;
    if (health) {
      // Answering, it listens: what the updater knows goes to it now, and on every change after.
      pushServerUpdateState();
      await refreshApiToken();
      await learnWslServerPid();
      return health;
    }

    // Either it died, or it is alive and silent — in both cases it is no use.
    await discardChild();

    const detail =
      exitCode === null
        ? `It did not answer on ${serverAddress} in time.`
        : `It exited with code ${exitCode} before it answered.`;
    if (behaviour.startFailure === 'launch-window') {
      const answer = await showLaunchState({
        kind: 'no-answer',
        output: lastLines(started.output()) || detail,
        canSwitch: opts.canSwitch,
      });
      if (answer.kind === 'other-distro') return 'other-distro';
      if (answer.kind !== 'retry') return null;
      continue;
    }
    const { response } = await dialog.showMessageBox({
      type: 'error',
      message: 'Orbital’s server did not start',
      detail: `${serverEntry}\n\n${detail}\n\nIts own output is in this app's console. \`npm run build -w server\` rebuilds it.`,
      buttons: ['Try again', 'Quit'],
      defaultId: 0,
      cancelId: 1,
    });
    if (response !== 0) return null;
  }
}

/** A dead server is a designed state, never a blank window (spec § 1). */
async function reportServerDeath(code: number): Promise<void> {
  const { response } = await dialog.showMessageBox({
    type: 'error',
    message: 'Orbital’s server stopped',
    detail: `The server exited with code ${code}. The map cannot update until it runs again.`,
    buttons: ['Restart server', 'Quit'],
    defaultId: 0,
    cancelId: 1,
  });

  if (response !== 0) {
    app.quit();
    return;
  }

  if ((await bringServerUp()) === null) {
    app.quit();
    return;
  }
  await installAuthCookies();
  void win?.loadURL(windowTargetUrl);
  // The map is back: a launch window the restart showed has nothing left to say.
  closeLaunchWindow();
}

/**
 * A missing CLI is a designed state (spec § 3): say so, offer to point at it,
 * and open the map either way.
 *
 * Returns false only when saving the path cost us the server and the user chose
 * to quit rather than retry — the one path where no window should open.
 */
async function promptForCli(): Promise<boolean> {
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    message: 'The Claude Code CLI was not found',
    detail:
      `Orbital spawns sessions through the Claude Code CLI installed on ${traits.machineName}. Until it can find one, the map still opens but no session can be started.`,
    buttons: ['Choose executable…', 'Continue anyway'],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) return true;

  const picked = await dialog.showOpenDialog({
    title: 'Choose the claude executable',
    properties: ['openFile', 'showHiddenFiles'],
  });
  if (picked.canceled || picked.filePaths.length === 0) return true;

  try {
    const res = await fetch(`${serverBase}/api/settings`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ claude_executable_path: picked.filePaths[0] }),
      signal: AbortSignal.timeout(API_REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`the server answered ${res.status}`);
  } catch (err) {
    dialog.showErrorBox(
      'Could not save the CLI path',
      `${picked.filePaths[0]}\n\n${String(err)}`,
    );
    return true;
  }

  // The server reads claude_executable_path once, at boot — so the PATCH has to
  // land before the restart, never after.
  await discardChild();
  if ((await bringServerUp()) !== null) return true;
  app.quit();
  return false;
}

/**
 * The plain window that says what a launch is doing, or why the server
 * cannot start, before there is a map (spec
 * 2026-12-12-windows-and-linux-desktop-design § Launch states;
 * `lib/launchState`). One at a time; a new state replaces the page in it.
 * Until the map opens it is the app: its Quit and its close button quit.
 */
let launchWindow: BrowserWindow | null = null;
/** What the launch window's page is waiting on: Try again, or the window closing. */
let launchAnswer: ((answer: LaunchAnswer) => void) | null = null;
/** What the launch window's one button does, as the shown state says. */
let launchShown: LaunchView | null = null;

/** How a launch state that waits on the user ended. */
type LaunchAnswer =
  | { kind: 'retry' }
  | { kind: 'closed' }
  | { kind: 'other-distro' }
  | { kind: 'choose'; distro: string };
/** True while `dpkg -i` runs in WSL: a quit then waits for it rather than cutting it off. */
let installing = false;
/** Quit was asked for while `installing`; done as soon as dpkg is. */
let quitAfterInstall = false;

/** How long a server may take on Linux before the launch window says it is starting. */
const LAUNCH_WINDOW_DELAY_MS = 1_000;

function launchWindowOpen(): boolean {
  return launchWindow !== null && !launchWindow.isDestroyed();
}

/** Quit from the launch window: at once, or once dpkg has finished. */
function quitFromLaunch(): void {
  if (installing) {
    quitAfterInstall = true;
    showStarting('finishing-install');
    return;
  }
  quitConfirmed = true;
  app.quit();
}

function renderLaunchState(state: LaunchState): void {
  const view = launchView(state);
  if (!launchWindowOpen()) {
    const opened = new BrowserWindow({
      width: 560,
      height: view.output || view.choices ? 420 : 220,
      title: 'Orbital',
      ...(windowIcon ? { icon: windowIcon } : {}),
      autoHideMenuBar: false,
      webPreferences: {
        preload: join(__dirname, 'launchPreload.cjs'),
        contextIsolation: true,
        sandbox: true,
      },
    });
    opened.setMenuBarVisibility(false);
    opened.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    opened.webContents.on('will-navigate', (event) => event.preventDefault());
    opened.on('close', (event) => {
      // Closed mid-install: the install finishes first, then the app quits.
      if (launchWindow !== opened || !installing || win) return;
      event.preventDefault();
      quitFromLaunch();
    });
    opened.on('closed', () => {
      if (launchWindow === opened) launchWindow = null;
      const answer = launchAnswer;
      launchAnswer = null;
      answer?.({ kind: 'closed' });
      // Nothing else is open before the map: closing this one is quitting.
      if (!win) {
        quitConfirmed = true;
        app.quit();
      }
    });
    launchWindow = opened;
  } else if (view.output || view.choices) {
    const [width, height] = launchWindow!.getSize();
    if (height < 420) launchWindow!.setSize(width, 420);
  }
  launchShown = view;
  void launchWindow!.loadURL(launchPageUrl(view));
  bringForward(launchWindow!);
  // A state replacing one still waiting reads as that one closing.
  const previous = launchAnswer;
  launchAnswer = null;
  previous?.({ kind: 'closed' });
}

/**
 * Show a launch state that waits on the user. Resolves on Try again, or on
 * the window closing — which, while there is no map yet, quits.
 */
function showLaunchState(state: LaunchState): Promise<LaunchAnswer> {
  renderLaunchState(state);
  return new Promise((resolve) => {
    launchAnswer = resolve;
  });
}

/** Say which step a launch is on; nothing to wait for but Quit. */
function showStarting(step: StartingStep): void {
  renderLaunchState({ kind: 'starting', step });
}

/**
 * Say the step at once when the launch window is already up (Windows shows
 * it from the first `wsl.exe` call); otherwise only once the wait has lasted
 * `LAUNCH_WINDOW_DELAY_MS`, so a quick start shows nothing. The returned
 * function cancels a showing still pending.
 */
function showStartingSoon(step: StartingStep): () => void {
  if (launchWindowOpen()) {
    showStarting(step);
    return () => {};
  }
  const timer = setTimeout(() => {
    if (!quitting) showStarting(step);
  }, LAUNCH_WINDOW_DELAY_MS);
  return () => clearTimeout(timer);
}

/**
 * Close the launch window on every path that ends with the map loading —
 * never before, or the app would quit with it.
 */
function closeLaunchWindow(): void {
  launchAnswer = null;
  launchShown = null;
  const closing = launchWindow;
  launchWindow = null;
  if (closing && !closing.isDestroyed()) closing.close();
}

/** How long a held dpkg lock is given before the one automatic retry. */
const DPKG_LOCK_WAIT_MS = 10_000;

/**
 * How long one distribution's probe may take. The first call to a stopped
 * distribution boots it (and a cold WSL VM first), and the probe runs its
 * login shell once, so this is generous; one that still does not answer is
 * tried once more, then shown to the user as not having answered.
 */
const WSL_PROBE_TIMEOUT_MS = 45_000;

/** What the chosen distribution's probe said of its home and drives, for paths across the boundary. */
let wslDistroFacts: { home: string | null; driveRoot: DriveRoot } = { home: null, driveRoot: null };

/** How many usable distributions there are to choose from; switching needs two. */
let wslCandidateCount = 0;

function userDataFile(name: string): string {
  return join(app.getPath('userData'), name);
}

function readDistroFile(name: string): string | null {
  try {
    return parseRememberedDistro(readFileSync(userDataFile(name), 'utf8'));
  } catch {
    return null; // nothing kept yet
  }
}

function writeDistroFile(name: string, distro: string | null): void {
  try {
    if (distro === null) rmSync(userDataFile(name), { force: true });
    else writeFileSync(userDataFile(name), serializeRememberedDistro(distro));
  } catch (err) {
    // Costs what it kept at the next launch, which decides it again.
    console.error(`Orbital could not write ${name}:`, err);
  }
}

/** The distribution in use, remembered whether chosen or picked by evidence, so a launch probes only it. */
const readRememberedDistro = () => readDistroFile(REMEMBERED_DISTRO_FILE);
const writeRememberedDistro = (distro: string | null) => writeDistroFile(REMEMBERED_DISTRO_FILE, distro);

/**
 * The distribution the server Orbital last started runs in. Its pid lives in
 * that distribution's pid namespace only, so it is signalled there and
 * nowhere else — whichever distribution is chosen now.
 */
let wslServerDistro: string | null = null;

function setWslServerDistro(distro: string): void {
  wslServerDistro = distro;
  writeDistroFile(SERVER_DISTRO_FILE, distro);
}

/** Probe each distribution at once (`probeArgv`), and once more each one that did not answer. */
async function probeDistros(names: string[]): Promise<Record<string, ProbeOutcome>> {
  const once = (name: string) =>
    runWsl(probeArgv(name), { timeout: WSL_PROBE_TIMEOUT_MS }).then(
      (call): ProbeOutcome => (wslCallOk(call) ? parseProbe(call.stdout) : 'no-answer'),
    );
  const answers = await Promise.all(
    names.map(async (name) => {
      const first = await once(name);
      return [name, first === 'no-answer' ? await once(name) : first] as const;
    }),
  );
  return Object.fromEntries(answers);
}

/**
 * Find WSL and the distribution to use (`decideWslStart`, asked again with
 * the probes it names until it decides): remembered, or by what the
 * candidates hold, or asked in the launch window. Whatever is used is
 * remembered, so the next launch probes it alone. False, with the launch
 * state shown, when there is none. `quiet` (development) only logs.
 * `forceChoice` asks whenever there is a choice.
 */
async function resolveWslDistro(opts: { quiet?: boolean; forceChoice?: boolean } = {}): Promise<boolean> {
  const [status, list] = await Promise.all([runWsl(statusArgv()), runWsl(listArgv())]);
  wslCandidateCount = usableDistroCount(list);
  const remembered = opts.forceChoice ? null : readRememberedDistro();
  const probes: Record<string, ProbeOutcome> = {};
  let start = decideWslStart({ status, list, remembered, probes, forceChoice: opts.forceChoice });
  while (start.kind === 'probe') {
    Object.assign(probes, await probeDistros(start.names));
    if (quitting) return false;
    start = decideWslStart({ status, list, remembered, probes, forceChoice: opts.forceChoice });
  }
  const use = async (distro: string, why: DistroReason) => {
    wslDistro = distro;
    writeRememberedDistro(distro);
    console.log(describeDistroChoice(distro, why));
    const probe = probes[distro] ?? (await probeDistros([distro]))[distro];
    wslDistroFacts = probe === 'no-answer' ? { home: null, driveRoot: null } : { home: probe.home, driveRoot: probe.driveRoot };
  };
  if (start.kind === 'ready') {
    await use(start.distro, start.why);
    return true;
  }
  if (opts.quiet) {
    console.error(`Orbital found no WSL distribution to use (${start.kind}); the token cannot be read.`);
    return false;
  }
  if (start.kind === 'choose') {
    const answer = await showLaunchState({ kind: 'choose-distro', candidates: start.candidates });
    if (answer.kind !== 'choose') return false;
    showStarting('wsl');
    await use(answer.distro, 'chosen');
    return true;
  }
  await showLaunchState(start);
  return false;
}

/**
 * Windows: find WSL and its distribution, and install the server package the
 * installer carries when the one in WSL is another version (spec § The
 * server ships inside the installer). False when it ended in a launch state
 * the user closed, or in a quit; the app is quitting then.
 */
async function prepareWsl(opts: { forceChoice?: boolean } = {}): Promise<boolean> {
  let forceChoice = opts.forceChoice ?? false;
  for (;;) {
    showStarting('wsl');
    if (!(await resolveWslDistro({ forceChoice })) || quitting) return false;
    forceChoice = false;
    const distro = wslDistro!;

    const version = await runWsl(versionArgv(distro));
    if (quitting) return false;
    // From the repository with no package to install, the server already in WSL is used.
    const versionFile = wslCallOk(version) ? version.stdout : null;
    if (serverPackageStep(versionFile, app.getVersion()) === 'ready' || carriedServerDeb === null) return true;

    // No dpkg: not a distribution the package can go into, and Try again would never help.
    const dpkg = await runWsl(dpkgCheckArgv(distro));
    if (dpkg.spawn === 'ok' && dpkg.code !== 0) {
      await showLaunchState({ kind: 'needs-ubuntu', distro });
      return false;
    }

    let output = '';
    let size = 0;
    try {
      size = statSync(carriedServerDeb).size;
    } catch (err) {
      output = `The server package is missing from this install: ${carriedServerDeb} (${err instanceof Error ? err.message : String(err)})`;
    }
    if (size > 0) {
      // The package goes in over stdin (`installArgv`), never through /mnt.
      const install = () =>
        runWsl(installArgv(distro, size), { timeout: WSL_INSTALL_TIMEOUT_MS, stdinFile: carriedServerDeb });
      showStarting('install');
      installing = true;
      let installed = await install();
      // Another package manager holds the lock (an unattended upgrade): wait, then once more.
      if (!wslCallOk(installed) && !quitAfterInstall && isDpkgLockError(`${installed.stdout}\n${installed.stderr}`)) {
        await delay(DPKG_LOCK_WAIT_MS);
        installed = await install();
      }
      installing = false;
      if (quitAfterInstall) {
        quitConfirmed = true;
        app.quit();
        return false;
      }
      if (wslCallOk(installed)) return true;
      output = lastLines(`${installed.stdout}\n${installed.stderr}`) || describeWslFailure(installArgv(distro, size), installed);
    } else {
      output ||= `The server package is empty: ${carriedServerDeb}`;
      console.error(`Orbital could not hand its server package to WSL: ${output}`);
    }
    const answer = await showLaunchState({ kind: 'install-failed', output, canSwitch: wslCandidateCount > 1 });
    if (answer.kind === 'other-distro') {
      writeRememberedDistro(null);
      forceChoice = true;
      continue;
    }
    if (answer.kind !== 'retry') return false;
  }
}

/** The main window and every detached one run the same renderer and bridge. */
const webPreferences = {
  preload: join(__dirname, 'preload.cjs'),
  contextIsolation: true,
};

/**
 * What every Orbital window shares off the Mac: the system's frame, the menu
 * bar hidden (not auto-hidden: a bare Alt must not open it, and its
 * accelerators still work), and the window icon where the system wants one.
 * On the Mac, the hidden-inset title bar with the lights where `lights` says.
 */
function chromeOptions(lights: { x: number; y: number }): BrowserWindowConstructorOptions {
  if (traits.frame === 'hidden-inset') return { titleBarStyle: 'hiddenInset', trafficLightPosition: lights };
  return { autoHideMenuBar: false, ...(windowIcon ? { icon: windowIcon } : {}) };
}

/** After construction: hide the menu bar where the traits say so. */
function applyMenuBar(target: BrowserWindow): void {
  if (traits.menuBar === 'hidden') target.setMenuBarVisibility(false);
}

/**
 * Run `remember` once a window's frame has settled after a drag or a resize.
 * `moved`/`resized` fire once, when it has, where they exist (the Mac);
 * elsewhere `move`/`resize` fire for every intermediate frame and are
 * debounced (`traits.frameSettleMs`).
 */
function onFrameSettled(target: BrowserWindow, remember: () => void): void {
  const settleMs = traits.frameSettleMs;
  if (settleMs === null) {
    target.on('moved', remember);
    target.on('resized', remember);
    return;
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  const later = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (!target.isDestroyed()) remember();
    }, settleMs);
  };
  target.on('move', later);
  target.on('resize', later);
  target.once('closed', () => {
    if (timer) clearTimeout(timer);
  });
}

/** The windows whose renderer says a terminal in them has focus, by `WebContents` id. */
const terminalFocused = new Set<number>();

/**
 * While a terminal in the window has focus, ⌘T, ⌘W and ⌘1–9 are the
 * terminal's, not the menu's (spec 2026-10-05-embedded-terminal-design
 * § Keys). The menu sees a key before the page does, so it is taken here and
 * handed to the renderer as a chord name; `lib/terminalKeys` decides which.
 * A page that reloads starts with nothing focused.
 */
function watchTerminalKeys(contents: WebContents): void {
  const id = contents.id;
  // Whether this window's menu accelerators currently stand down (Ctrl mode,
  // a focused terminal: `terminalIgnoresMenu`). Starts as Electron's default.
  let ignoringMenu = false;
  contents.on('before-input-event', (event, input) => {
    const mode = currentShortcutMode();
    const ignore = terminalIgnoresMenu(terminalFocused.has(id), mode);
    if (ignore !== ignoringMenu) {
      ignoringMenu = ignore;
      contents.setIgnoreMenuShortcuts(ignore);
    }
    const decision = terminalKeyDecision(input, terminalFocused.has(id), mode);
    if (decision.action === 'pass') return;
    event.preventDefault();
    if (decision.action === 'forward') contents.send('terminal-key', decision.chord);
  });
  contents.on('did-start-loading', () => terminalFocused.delete(id));
  contents.once('destroyed', () => terminalFocused.delete(id));
}

/**
 * Tell a window whether it is shown — not hidden (the main window's close
 * button only hides it) and not minimised — on every change and on every
 * load. The browser bridge hands its events only to a shown window (spec
 * 2026-11-05-browser-bridge-design § Which session gets an event). The page's
 * own `visibilityState` cannot say this: on macOS it reads hidden for a window
 * merely covered by another, which is where Orbital is while you work in the
 * browser.
 */
function watchWindowShown(w: BrowserWindow): void {
  const send = () => {
    if (w.isDestroyed()) return;
    w.webContents.send('window-shown', w.isVisible() && !w.isMinimized());
  };
  w.on('show', send);
  w.on('hide', send);
  w.on('minimize', send);
  w.on('restore', send);
  w.webContents.on('did-finish-load', send);
}

/**
 * Every Orbital window is Orbital and nothing else. A link in a transcript
 * opens in the user's browser instead of replacing the page — there is no
 * Back here, and a remote page would be loaded with the preload attached.
 */
function confineToOrbital(contents: WebContents): void {
  watchTerminalKeys(contents);
  contents.setWindowOpenHandler(({ url }) => {
    if (decideNavigation(url, PORT) === 'external') void shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    const decision = decideNavigation(url, PORT);
    if (decision === 'allow') return;
    event.preventDefault();
    if (decision === 'external') void shell.openExternal(url);
  });
  // A subframe — a generated view's — stays on its own page (`decideFrameNavigation`);
  // the main frame is `will-navigate`'s above.
  contents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) return;
    if (decideFrameNavigation(event.url, PORT) === 'deny') event.preventDefault();
  });
}

/**
 * Build the main window on `url`, which becomes the URL a restarted server
 * reloads. `page` is what it loads now when that is another page on the same
 * origin — a walkthrough handed over by a detached window.
 */
function openWindow(url: string, page: string = url): void {
  windowTargetUrl = url;
  // `title` is pinned and the page's own ignored below: the window is
  // "Orbital" in Mission Control, the Dock and ⌘` whatever page it shows
  // (spec: 2026-09-24-main-window-chrome-design).
  // The frame it was last left at, put back on a display that still exists.
  const remembered = windowFrames.main ? fitToDisplays(windowFrames.main.bounds, workAreas()) : null;
  const main = new BrowserWindow({
    ...(remembered ?? { width: MAIN_WINDOW_WIDTH, height: MAIN_WINDOW_HEIGHT }),
    title: 'Orbital',
    ...chromeOptions(MAIN_WINDOW_TRAFFIC_LIGHTS),
    webPreferences,
  });
  win = main;
  applyMenuBar(main);
  confineToOrbital(main.webContents);
  watchWindowShown(main);
  main.on('page-title-updated', (event) => event.preventDefault());
  // A renderer rebuilt after a crash starts with an empty list, and one that
  // reloaded has lost its own — so every finished load hears it again
  // (spec: 2026-09-23-detached-session-windows-design § "Edge cases"). The
  // full-screen state goes with it: the page lays out its chrome by it (24c).
  main.webContents.on('did-finish-load', () => {
    sendDetachedChanged();
    sendFullScreenChanged();
  });
  // A new page starts with the lights showing. Only the map's sidebar ever
  // hides them, and the page that replaces it (a reload, `/stats`) may have
  // no way to ask for them back; the map asks again as it mounts.
  main.webContents.on('did-start-navigation', (details) => {
    if (!details.isMainFrame || details.isSameDocument) return;
    setMainWindowButtons(true);
    // The page that replaces the map shows no session until it says so.
    mainOpenSession = null;
  });
  main.on('enter-full-screen', () => sendFullScreenChanged());
  main.on('leave-full-screen', () => {
    // macOS hid the lights for full screen. The sidebar may still want them
    // hidden (24b), and it only says so when it changes.
    setMainWindowButtons(mainWindowButtonsVisible);
    sendFullScreenChanged();
  });

  // Closing is hiding: the renderer stays alive, so reopening is instant and
  // the map is exactly where it was, and the server it would have taken with
  // it keeps running (spec: 2026-09-22-desktop-background-mode-design).
  // Its frame and page are remembered for the next launch: as they change,
  // and at once when the window goes away, whether hidden or closed on quit.
  // `moved`/`resized`, not `move`/`resize`: the latter fire for every
  // intermediate frame of a drag or of an animated `setBounds`, the former
  // once, when the window has settled — on the Mac; elsewhere `onFrameSettled`
  // debounces the former.
  onFrameSettled(main, () => rememberMainWindow('soon'));
  main.webContents.on('did-navigate', () => rememberMainWindow('soon'));
  main.webContents.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
    if (isMainFrame) rememberMainWindow('soon');
  });
  main.on('hide', () => rememberMainWindow('now'));
  main.on('close', (event) => {
    rememberMainWindow('now');
    if (decideWindowClose({ quitting }) === 'close') return;
    event.preventDefault();
    win?.hide();
  });
  main.on('closed', () => {
    win = null;
  });
  void main.loadURL(page);
}

/**
 * Tell the main window whether it is full screen, which drops the drag band,
 * its hint and the room row 1 makes for the lights (24c). Sent on every
 * change and on every load.
 */
function sendFullScreenChanged(): void {
  if (!win || win.isDestroyed()) return;
  win.webContents.send('full-screen-changed', win.isFullScreen());
}

/**
 * Show or hide the main window's traffic lights, as the sidebar asks (24a,
 * 24b). Full screen leaves them to macOS; the request is kept for the way out.
 */
function setMainWindowButtons(visible: boolean): void {
  mainWindowButtonsVisible = visible;
  // The system's frame has no lights to move (`traits.windowButtons`).
  if (!traits.windowButtons) return;
  if (!win || win.isDestroyed()) return;
  const apply = decideWindowButtons(visible, win.isFullScreen());
  if (apply === null) return;
  win.setWindowButtonVisibility(apply);
  // Showing the lights again puts them back at macOS's default corner and
  // forgets `trafficLightPosition`, so they have to be moved onto row 1
  // again every time.
  if (apply) win.setWindowButtonPosition(MAIN_WINDOW_TRAFFIC_LIGHTS);
}

/**
 * Tell the main window which sessions are detached, so its `select` focuses
 * their windows instead of opening the docked panel. Never sent to a detached
 * window: its own `select` must not be redirected to focusing itself
 * (spec: 2026-09-23-detached-session-windows-design).
 */
function sendDetachedChanged(): void {
  if (!win || win.isDestroyed()) return;
  win.webContents.send('detached-changed', [...sessionWindows.keys()]);
}

/** Bring a window forward, out of the Dock if it was minimized there. */
function bringForward(target: BrowserWindow): void {
  if (target.isMinimized()) target.restore();
  target.show();
  target.focus();
}

function focusSessionWindow(sessionId: string): void {
  const detached = sessionWindows.get(sessionId);
  if (!detached || detached.isDestroyed()) return;
  bringForward(detached);
}

/**
 * Detach a session's detail panel into its own window, or bring forward the
 * one it already has — at most one window per session.
 *
 * Unlike the main window, closing this one is a real close: that is how the
 * session comes back to the docked panel. Only its frame outlives it, as the
 * one the next detached window opens at.
 */
function openSessionWindow(sessionId: string): void {
  if (decideDetach(sessionId, sessionWindows) === 'focus') {
    focusSessionWindow(sessionId);
    return;
  }
  // Nothing to put the route on until startup has chosen an origin.
  if (!windowTargetUrl) return;
  // No `title`: Electron follows the page's, which the renderer keeps set to
  // the session's, so the Dock and Mission Control name the session. No menu
  // of its own either — the application menu carries Close Window on ⌘W,
  // which with the red light is how this window closes (22c draws no × of
  // ours).
  //
  // It opens where the last detached window was left, or centred at the
  // default size, stepped clear of any detached window already there.
  const areas = workAreas();
  const start = atLeast(
    windowFrames.session ?? centredIn(areas[0], SESSION_WINDOW_WIDTH, SESSION_WINDOW_HEIGHT),
    SESSION_WINDOW_WIDTH,
    SESSION_WINDOW_MIN_HEIGHT,
  );
  const open = [...sessionWindows.values()].filter((w) => !w.isDestroyed()).map((w) => w.getBounds());
  const detached = new BrowserWindow({
    ...cascadeFrom(start, open, areas, SESSION_WINDOW_CASCADE_STEP),
    minWidth: SESSION_WINDOW_WIDTH,
    minHeight: SESSION_WINDOW_MIN_HEIGHT,
    ...chromeOptions(SESSION_WINDOW_TRAFFIC_LIGHTS),
    backgroundColor: sessionWindowBackground,
    webPreferences,
  });
  applyMenuBar(detached);
  confineToOrbital(detached.webContents);
  watchWindowShown(detached);
  sessionWindows.set(sessionId, detached);
  // Whatever the user moves or resizes it to is where the next detached
  // window opens; `sessionFrameToRemember` leaves out the subagent panel's
  // grow and the frame it opened at. A close only writes what is already
  // remembered.
  sessionWindowOpenedAt.set(detached, frameOf(detached));
  // The settled events only (see the main window): the subagent panel's grow
  // and shrink animate through widths `sessionFrameToRemember` cannot tell
  // from a drag, and `resize` would hand it every one of them. Off the Mac
  // the grow is not animated, and the debounced events see only its end.
  onFrameSettled(detached, () => rememberSessionWindow(detached));
  detached.on('close', () => flushWindowFrames());
  detached.on('closed', () => {
    sessionWindows.delete(sessionId);
    sendDetachedChanged();
  });
  sendDetachedChanged();
  void detached.loadURL(sessionWindowUrl(windowTargetUrl, sessionId));
}

/**
 * What opening the subagent panel did to each detached window's frame, so
 * closing it can undo exactly that. Absent when the panel is closed, or when
 * the window was wide enough and did not grow. Weak, so a closed window takes
 * its entry with it.
 */
const subagentGrowth = new WeakMap<BrowserWindow, SubagentGrowth>();

/**
 * A detached window makes room for its subagent panel on the right, and gives
 * it back when the panel closes (spec: 2026-09-23-detached-session-windows-design
 * § The subagent panel in the window). The decisions are
 * `growForSubagent`/`shrinkAfterSubagent`; this only reads and sets frames.
 * Animated, as macOS resizes a window it was asked to.
 *
 * A full-screen window is its own space and keeps its size; the panel opens
 * inside it.
 *
 * Answers the width the window will have once the animation lands (spec:
 * 2026-09-24-subagent-list-design § 4): the grown or shrunk width, or the
 * current one when the frame stays. The renderer picks its layout from it
 * before the resize has finished.
 *
 * The renderer's widths are CSS px and a frame is DIP; they differ under
 * page zoom, so the message's widths go in through `toDip` and every answer
 * goes out through `toCssPx`.
 */
function resizeForSubagent(target: BrowserWindow, message: SubagentPanelMessage): SubagentPanelAnswer {
  const zoomFactor = target.webContents.getZoomFactor();
  const answer = (widthDip: number): SubagentPanelAnswer => ({
    widthPx: toCssPx(widthDip, zoomFactor),
  });
  const current = answer(target.getBounds().width);
  if (target.isFullScreen()) return current;
  if (message.open) {
    // A repeat open (the renderer reloaded mid-agent) keeps the first grow.
    if (subagentGrowth.has(target)) return current;
    const bounds = target.getBounds();
    const { workArea } = screen.getDisplayMatching(bounds);
    const growth = growForSubagent(
      bounds,
      workArea,
      toDip(message.widthPx, zoomFactor),
      toDip(message.pairMinPx, zoomFactor),
    );
    if (!growth) return current;
    subagentGrowth.set(target, growth);
    target.setBounds(growth.after, true);
    return answer(growth.after.width);
  }
  const growth = subagentGrowth.get(target);
  if (!growth) return current;
  subagentGrowth.delete(target);
  const bounds = shrinkAfterSubagent(target.getBounds(), growth, target.getMinimumSize()[0]);
  if (!bounds) return current;
  target.setBounds(bounds, true);
  return answer(bounds.width);
}

/**
 * Bring the map back: the Dock icon, the tray's Open Orbital and a clicked
 * notification all land here (spec: 2026-09-22-desktop-background-mode-design).
 *
 * A missing window means a real teardown — a crashed renderer — rather than
 * the ordinary hidden one, so it is rebuilt on the URL startup decided on.
 */
function showWindow(): BrowserWindow | null {
  if (!win || win.isDestroyed()) {
    // An empty target means startup has not decided a URL yet (a Dock click
    // while a startup dialog is up lands here) — opening now would make
    // exactly the blank window the wrapper spec forbids. Startup will open
    // the window itself once it knows where to point it.
    if (!windowTargetUrl) return null;
    openWindow(windowTargetUrl);
    return win;
  }
  bringForward(win);
  return win;
}

/**
 * Load an in-app page in the main window and bring it forward: a detached
 * window's walkthrough control lands here, and the detached window stays as
 * it was (spec: 2026-09-24-page-headers-design § "Walkthrough from a detached
 * window"). A missing main window is rebuilt as `showWindow` rebuilds it, on
 * the page instead of the map; startup's URL stays the one a restart reloads.
 */
function openInMainWindow(path: string): void {
  if (!windowTargetUrl) return;
  const url = mainWindowUrl(windowTargetUrl, path);
  if (!win) {
    openWindow(windowTargetUrl, url);
    return;
  }
  void win.loadURL(url);
  win.show();
  win.focus();
}

/**
 * The menu bar item: a static template icon and two commands, no session state
 * — notifications already carry that (spec:
 * 2026-09-22-desktop-background-mode-design § "Tray content").
 *
 * `tray` is a module-level binding because it has to be: a Tray held only by a
 * local is collected, and the icon vanishes from the menu bar with it.
 */
function createTray(): void {
  tray = new Tray(nativeImage.createFromPath(trayIcon));
  tray.setToolTip('Orbital');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Orbital', click: () => showWindow() },
      // Windows, with more than one distribution to run in: the way to move
      // that is not a failure screen.
      ...(behaviour.distributions && !DEV && wslCandidateCount > 1
        ? [{ label: 'Choose Linux distribution…', click: () => void switchDistribution().catch(failHard) }]
        : []),
      { type: 'separator' },
      // `app.quit()` rather than a teardown of our own, so this meets the same
      // guard ⌘Q does.
      { label: 'Quit Orbital', click: () => app.quit() },
    ]),
  );
  // On Windows and Linux a click on the icon is how the window comes back.
  if (traits.trayClickShows) tray.on('click', () => showWindow());
}

/**
 * Pull the settings main acts on: Settings → Notifications into the
 * notifier, and Settings › Updates › Download updates automatically into the
 * update flow.
 *
 * The WebSocket publishes `sessions` and `errors` only, so these do not
 * arrive on the feed that drives them. Rather than grow a topic for them,
 * they are fetched here — at startup, on every reconnect, before every update
 * check, and whenever the renderer reports a save (spec
 * 2026-09-21-settings-sections-design § 5). A failed read leaves whatever was
 * loaded last standing, which on a cold start is the defaults: silent
 * (spec 2026-10-08-notifications-off-by-default-design), and asking before a
 * download.
 */
async function loadSettings(): Promise<void> {
  try {
    const res = await fetch(`${serverBase}/api/settings`, {
      headers: authHeaders(),
      signal: AbortSignal.timeout(2_000),
    });
    if (!res.ok) return;
    const body: unknown = await res.json();
    notifier.setSettings(parseNotificationSettings(body));
    alertSoundSetting = parseAlertSoundSetting(body);
    settingsRead = body;
    applyUpdateStep(updates.setAutoDownload(parseAutoDownload(body)));
    applyChannel(parseChannelSetting(body));
  } catch {
    /* server still coming up, or gone: keep the settings we have */
  }
}

/**
 * The group's update channel into electron-updater (spec
 * 2026-11-02-experimental-release-channel-design § On the Mac). Every check
 * reads the settings first, so a change applies at the next check at the
 * latest; a change seen here checks now. A shared value another member
 * changed arrives here too: the renderer reports it as it does a save.
 */
function applyChannel(channel: UpdateChannel): void {
  // A build that does not update itself never touches electron-updater; the
  // first check after `startUpdates` reads the settings and applies it.
  if (!updatesEnabled) return;
  const step = channelStep(appliedChannel, channel);
  if (autoUpdater.allowPrerelease !== step.allowPrerelease) updateChecks.channelChanged();
  appliedChannel = channel;
  autoUpdater.allowPrerelease = step.allowPrerelease;
  // checkForUpdates reads the settings again, finds the channel applied and checks once.
  if (step.check) void checkForUpdates(false);
}

/**
 * Read which Orbital sessions are already mid-turn, after every (re)connect:
 * the server replays nothing to a new subscriber, so the frames alone would
 * miss them (`WorkingSessions`). The same list the web app loads, narrowed to
 * Orbital's own sessions; a working one is recent, so the first page holds
 * it. A failed read is retried until it lands or a newer socket makes it
 * stale — until then the quit guard counts what the frames showed, and a
 * restart waiting for sessions to finish keeps waiting.
 */
async function seedWorkingSessions(): Promise<void> {
  const token = working.beginSeed();
  try {
    const res = await fetch(`${serverBase}/api/sessions?source=web&limit=${SEED_SESSIONS_LIMIT}`, {
      headers: authHeaders(),
      signal: AbortSignal.timeout(API_REQUEST_TIMEOUT_MS),
    });
    if (res.ok) {
      working.seed(token, await res.json());
      applyUpdateStep(updates.setWorkingCount(working.count, working.seeded, working.workingIds, working.busyIds));
    }
  } catch {
    /* server still coming up, or gone: retried below */
  }
  if (quitting || working.seeded || working.beginSeed() !== token) return;
  setTimeout(() => {
    if (working.beginSeed() === token && !working.seeded) void seedWorkingSessions();
  }, SEED_RETRY_MS);
}

/**
 * Watch the server's own WebSocket and turn what the notifier reports into
 * native notifications that jump back to the session (spec § 3).
 *
 * The focus check is the reason notifications exist: a visible, focused map
 * already shows every one of these states, so interrupting over it is noise.
 * It is now the "Only when Orbital is in the background" row rather than an
 * unconditional rule, but it keeps that default.
 */
function startNotifications(): void {
  if (!Notification.isSupported()) return;
  void loadSettings();
  feed = startSessionsFeed({
    url: `${serverBase.replace(/^http/, 'ws')}/ws`,
    headers: authHeaders,
    // A new socket means the world is about to replay; what we knew is stale.
    onReconnect: () => {
      notifier.reset();
      working.reset();
      // The update flow forgets the count too, so a restart waiting for
      // sessions to finish cannot take the one from before the drop.
      applyUpdateStep(updates.setWorkingCount(working.count, working.seeded, working.workingIds, working.busyIds));
      void seedWorkingSessions();
      void loadSettings();
    },
    onFrame: (frame) => {
      // Two folds over one socket: what is worth saying, and what a quit would
      // cost (spec: 2026-09-22-desktop-background-mode-design § "Quit guard").
      working.onFrame(frame);
      onWorkingFrame(frame);
      // What it reports arrives at `showNotification` — a stop only once it
      // has settled (ADR a-finished-turn-is-done-not-needs-input).
      notifier.onEvent(frame);
      // An armed alert the server already decided on: played here, once,
      // whatever the windows (spec 2026-12-21-armed-alert-design § 6).
      ringArmedAlert(frame);
      tellOfResult(frame);
    },
  });
}

/** What the focused Orbital window shows, judged now. */
function focusedView(): FocusedView {
  const focused = BrowserWindow.getFocusedWindow();
  if (!focused || focused.isDestroyed()) return { kind: 'none' };
  if (focused === win) return { kind: 'main', openSessionId: mainOpenSession };
  for (const [sessionId, detached] of sessionWindows) {
    if (detached === focused) return { kind: 'session-window', sessionId };
  }
  return { kind: 'none' };
}

/** The system sounds an armed alert can play, by name; none where the platform has no list. */
function listAlertSounds(): string[] {
  const sound = traits.alertSound;
  if (sound.kind !== 'system-sounds') return [];
  try {
    return soundNamesOf(readdirSync(sound.dir), sound.ext);
  } catch {
    return [];
  }
}

/**
 * Plays one system sound by name, once. The name is matched against the
 * folder's listing first and the file handed to the player as its one
 * argument, never through a shell. Resolves when it finished, false when
 * nothing could play.
 */
function playAlertSound(asked: unknown): { child: ChildProcess; done: Promise<boolean> } | null {
  const sound = traits.alertSound;
  if (sound.kind !== 'system-sounds') return null;
  const name = alertSoundName(asked, listAlertSounds(), sound.fallback);
  if (name === null) return null;
  let child: ChildProcess;
  const done = new Promise<boolean>((resolve) => {
    child = execFile(sound.player, [join(sound.dir, `${name}${sound.ext}`)], (err) => resolve(!err));
  });
  return { child: child!, done };
}

/**
 * One armed alert's ring: the sound and one notification, unless the session
 * is open in the focused window. It ignores the ordinary notification
 * settings — arming it was the ask (ADR an-armed-alert-may-be-loud).
 */
function ringArmedAlert(frame: unknown): void {
  const alert = parseAlertFrame(frame);
  if (!alert || !rungAlerts.first(alert.id)) return;
  if (!shouldRing(alert.sessionId, focusedView())) return;
  if (ringReplaces.rang(alert.sessionId, Date.now())) ordinaryShown.get(alert.sessionId)?.close();
  ordinaryShown.delete(alert.sessionId);
  // Where Orbital plays the sound itself, the notification stays silent so
  // it is not heard twice; elsewhere the notification's own sound is it.
  // A Mac with no system sound to play leaves the sound to the notification.
  const ownSound = playAlertSound(alertSoundSetting) !== null;
  const n = new Notification({ title: alert.title, body: alert.body, silent: ownSound });
  n.on('click', () => openSessionFromNotification(alert.sessionId));
  n.show();
}

/**
 * Show one report as a native notification. Called by the notifier, which
 * may be from a timer after the frame that caused it, so the window and the
 * focus are judged now.
 */
function showNotification(d: SessionNotification): void {
  if (!win || win.isDestroyed()) return;
  // "In the background" means no Orbital window has focus: a focused
  // detached window already shows its session's state, as the map would
  // (spec: 2026-09-23-detached-session-windows-design § "Edge cases").
  if (notifier.current.onlyWhenBackground && BrowserWindow.getFocusedWindow()) return;
  // An armed alert just rang for this session: it already said so.
  if (ringReplaces.covered(d.sessionId, Date.now())) return;

  const n = new Notification({
    title: d.title,
    body: d.body,
    silent: !notifier.current.sound,
  });
  n.on('click', () => openSessionFromNotification(d.sessionId));
  n.show();
  if (d.sessionId) {
    const sessionId = d.sessionId;
    ringReplaces.showed(sessionId, Date.now());
    ordinaryShown.set(sessionId, n);
    n.on('close', () => {
      if (ordinaryShown.get(sessionId) === n) ordinaryShown.delete(sessionId);
    });
  }
}

/** A standing agent left a result (spec 2027-01-02-standing-agents-design § Notifications): one notification, which opens the agent. */
function tellOfResult(frame: unknown): void {
  const notice = standingNotice(frame, settingsRead);
  if (!notice || (notifier.current.onlyWhenBackground && BrowserWindow.getFocusedWindow())) return;
  const n = new Notification({ title: notice.title, body: notice.body, silent: !notifier.current.sound });
  n.on('click', () => tellMainWindow('open-standing-agent', notice.agentId));
  n.show();
}

/** A notification clicked: its session comes forward, in its own window or on the map. */
function openSessionFromNotification(sessionId: string | null | undefined): void {
  // Decided here, not by the renderer's `select`: a detached session's
  // window comes forward without a round trip through the map.
  const click = decideNotificationClick(sessionId, sessionWindows);
  if (click.kind === 'session-window') {
    focusSessionWindow(click.sessionId);
    return;
  }
  tellMainWindow('select-session', click.select);
}

/** Brings the main window forward and has it show `id`; null only brings it. */
function tellMainWindow(channel: 'select-session' | 'open-standing-agent', id: string | null): void {
  // The window the notification was raised over may be gone by the
  // click (a crashed renderer), so it is looked up now, rebuilt if need
  // be, and brought back from the Dock if it was minimized.
  const main = showWindow();
  if (!main || !id) return;
  // A rebuilt window has no renderer to hear it yet.
  if (main.webContents.isLoading()) {
    main.webContents.once('did-finish-load', () => main.webContents.send(channel, id));
  } else {
    main.webContents.send(channel, id);
  }
}

/** True once `startUpdates` found a build that updates itself. */
let updatesEnabled = false;
/** The update channel last given to electron-updater; null before the first settings read. */
let appliedChannel: UpdateChannel | null = null;
/**
 * Every update check, one at a time: the settings read first, so the flow
 * knows whether to download what it finds and the channel is applied, then
 * electron-updater asked on that channel.
 */
const updateChecks = new UpdateChecks({
  prepare: loadSettings,
  onStable: () => !autoUpdater.allowPrerelease,
  check: () => autoUpdater.checkForUpdates(),
});

function skippedVersionPath(): string {
  return join(app.getPath('userData'), SKIPPED_VERSION_FILE);
}

/**
 * The version skipped with × on Available, kept in a file of main's own in
 * `userData` rather than in the server's settings: it belongs to this app's
 * installer, main is its only reader and writer, and it has to be known at
 * the first check whether or not the server answers yet.
 */
function readSkippedVersion(): string | null {
  try {
    return parseSkippedVersion(readFileSync(skippedVersionPath(), 'utf8'));
  } catch {
    return null; // no file yet: nothing skipped
  }
}

function updateReceiptPath(): string {
  return join(app.getPath('userData'), UPDATE_RECEIPT_FILE);
}

/**
 * The update another member made of this Mac, carried across the restart it
 * made (canvas 50v 04): told once by this launch when it runs the version
 * it was for; any other is dropped, and its file with it.
 */
function readUpdateReceipt(): UpdateReceipt | null {
  let raw: string;
  try {
    raw = readFileSync(updateReceiptPath(), 'utf8');
  } catch {
    return null; // no file: no member updated this Mac
  }
  const receipt = receiptAtLaunch(parseUpdateReceipt(raw), app.getVersion());
  if (receipt === null) writeUpdateReceipt('clear');
  return receipt;
}

function writeUpdateReceipt(receipt: UpdateReceipt | 'clear'): void {
  try {
    if (receipt === 'clear') rmSync(updateReceiptPath(), { force: true });
    else writeFileSync(updateReceiptPath(), serializeUpdateReceipt(receipt));
  } catch (err) {
    // Costs the line after the restart, or says it once more after the next launch.
    console.error('Orbital could not remember who updated it:', err);
  }
}

function writeSkippedVersion(version: string | null): void {
  try {
    writeFileSync(skippedVersionPath(), serializeSkippedVersion(version));
  } catch (err) {
    // Costs one more offer of that version after a restart, nothing else.
    console.error('Orbital could not remember the skipped update:', err);
  }
}

/**
 * The app updating itself from GitHub Releases (spec
 * 2026-10-08-builds-for-testers-design § The desktop app updates itself;
 * canvas `Feature - App update`). Only a packaged build carrying
 * `app-update.yml` — what the release build's `publish` setting writes —
 * looks; a dev build and `dist:local`/`dist:self` never do.
 *
 * electron-updater's own `autoDownload` stays off: the flow says when to
 * download — at once with Settings › Updates › Download updates
 * automatically on, on the prompt's Download otherwise, and never for a
 * skipped version. What has been downloaded installs when the app next
 * quits. A failed check is logged and tried again at the next interval,
 * wake or focus, never shown: a tester without an update loses nothing.
 */
function startUpdates(): void {
  const appUpdateYml = readResourceText('app-update.yml');
  if (traits.signedUpdateFeed) {
    updateKey = parseUpdateKey(readResourceText(UPDATE_KEY_RESOURCE));
    updateFeedUrl = feedUrlFromAppUpdateYml(appUpdateYml);
    if (app.isPackaged && appUpdateYml !== null && (!updateKey || !updateFeedUrl)) {
      console.error('Orbital carries no usable update key or feed; this build does not update itself.');
    }
  }
  const updatable = shouldCheckForUpdates({
    isPackaged: app.isPackaged,
    hasAppUpdateYml: appUpdateYml !== null,
    platformUpdates: traits.updates !== 'none',
    // Fail closed: a signed feed with no key, or no feed to fetch it from, never checks.
    signedFeed: traits.signedUpdateFeed ? { hasKey: updateKey !== null && updateFeedUrl !== null } : undefined,
  });
  if (!updatable) return;
  updatesEnabled = true;
  autoUpdater.autoDownload = false;
  // Where the feed is signed, nothing installs on quit until a download of a
  // verified version has landed (`update-downloaded` below).
  autoUpdater.autoInstallOnAppQuit = !traits.signedUpdateFeed;
  // Never lower than what runs: turning experimental off must leave this Mac
  // on its version until stable passes it. `autoUpdater.channel` is never set
  // for the same reason — setting it turns this on.
  autoUpdater.allowDowngrade = false;
  // A failed check changes nothing; a failed `quitAndInstall` gives the
  // version back to the prompt rather than leaving it restarting forever.
  autoUpdater.on('error', (err) => {
    console.error('Orbital could not update itself:', err);
    applyUpdateStep(updates.updaterError());
  });
  autoUpdater.on('download-progress', (progress) =>
    applyUpdateStep(updates.progress(progress.percent, progress.total)),
  );
  autoUpdater.on('update-downloaded', (info) => {
    if (traits.signedUpdateFeed) {
      if (info.version !== verifiedUpdateVersion) {
        console.error(`Orbital refused to install ${info.version}: it is not the version the signed feed named.`);
        autoUpdater.autoInstallOnAppQuit = false;
        applyUpdateStep(updates.downloadFailed());
        return;
      }
      autoUpdater.autoInstallOnAppQuit = true;
    }
    applyUpdateStep(updates.downloaded(info.version));
  });
  // `quitAndInstall` has Squirrel.Mac close every window first and emit
  // `before-quit` only after. A window that hides on close would stop that
  // quit, and the quit dialog would ask again about sessions the user already
  // chose to interrupt — so both guards stand down, for this quit only. The
  // `before-quit` handler still stops the feed and the server, and
  // `will-quit` still writes the window frames. Windows has no such event:
  // `restartIntoUpdate` stands them down itself.
  if (traits.updates === 'squirrel-mac') {
    nativeUpdater.on('before-quit-for-update', () => {
      quitting = true;
      quitConfirmed = true;
    });
  }
  void checkForUpdates(false);
  setInterval(() => void checkForUpdates(false), UPDATE_CHECK_INTERVAL_MS);
  // The interval stands still while the Mac sleeps, so a release published
  // overnight would wait for hours of use; waking the Mac and coming back to
  // a window look sooner.
  const checkIfDue = () => {
    if (checkIsDue(updates.view.checkedAt, Date.now())) void checkForUpdates(false);
  };
  powerMonitor.on('resume', checkIfDue);
  app.on('browser-window-focus', checkIfDue);
}

/**
 * One check: the setting read first, so the flow knows whether to download
 * what it finds. `manual` is Check now, from Settings or the menu, which
 * offers a skipped version again. What it found goes to the flow from the
 * check's own result rather than from `update-available`, so a check at
 * launch or on the interval running at the same moment cannot take the
 * manual one's version for its own.
 */
async function checkForUpdates(manual: boolean): Promise<UpdateCheckAnswer> {
  if (!updatesEnabled) return { kind: 'unsupported' };
  // Restarting into an update, a member's hold included: a check's error must
  // not be taken for the install's, and the prompt already answers.
  const restartingInto = updates.restartingInto;
  if (restartingInto !== null) return { kind: 'found', version: restartingInto, outcome: 'none' };
  try {
    const run = await updateChecks.run();
    // The channel kept changing under the check: nothing it found is offered.
    if (run.kind === 'unsteady') return { kind: 'error' };
    const { result, onStable } = run;
    if (!result) return { kind: 'unsupported' };
    // On stable the feed names GitHub's Latest, the newest regular release,
    // whether or not it is newer than this Mac (Settings › Updates' "still
    // ahead" line, canvas `Feature - Experimental updates` 1h).
    applyUpdateStep(updates.checked(Date.now(), onStable ? result.updateInfo.version : null));
    if (!result.isUpdateAvailable) {
      applyUpdateStep(updates.upToDate());
      return { kind: 'up-to-date' };
    }
    const { version, files } = result.updateInfo;
    // Windows: nothing is offered, downloaded or installed unless the signed
    // feed names exactly this update (`lib/updateSignature`).
    if (traits.signedUpdateFeed && !(await verifyUpdateFeed(result.updateInfo))) {
      applyUpdateStep(updates.updaterError());
      return { kind: 'error' };
    }
    const step = updates.available(version, updateSize(files), { manual });
    applyUpdateStep(step);
    return { kind: 'found', version, outcome: step.outcome };
  } catch {
    // Emitted as `error` as well, and logged there.
    return { kind: 'error' };
  }
}

/** The update feed's public key (Windows), from the build's resources; null when it carries none. */
let updateKey: ReturnType<typeof parseUpdateKey> = null;
/** Where the feed is, from `app-update.yml`. */
let updateFeedUrl: string | null = null;
/** The last version the signed feed vouched for; the only one that may download or install. */
let verifiedUpdateVersion: string | null = null;
/** How long fetching the feed and its signature may take. */
const FEED_FETCH_TIMEOUT_MS = 15_000;

/** A file in the app's resources as text; null when it is not there. */
function readResourceText(name: string): string | null {
  try {
    return readFileSync(join(process.resourcesPath, name), 'utf8');
  } catch {
    return null;
  }
}

/**
 * Fetch `latest.yml` and `latest.yml.sig` from the feed, verify them with the
 * app's key, and require that they name exactly what electron-updater holds.
 * Any failure is logged and leaves nothing verified.
 */
async function verifyUpdateFeed(held: HeldUpdateInfo): Promise<boolean> {
  verifiedUpdateVersion = null;
  if (!updateKey || !updateFeedUrl) {
    console.error('Orbital refused the update: this build carries no update key.');
    return false;
  }
  try {
    const get = async (name: string) => {
      const res = await fetch(new URL(name, updateFeedUrl!), {
        cache: 'no-store',
        signal: AbortSignal.timeout(FEED_FETCH_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`${name}: the feed answered ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    };
    const [feed, signature] = await Promise.all([get(FEED_FILE), get(FEED_SIGNATURE_FILE)]);
    const check = checkSignedFeed({ key: updateKey, feed, signature: Buffer.from(signature).toString('utf8'), held });
    if (!check.ok) {
      console.error(`Orbital refused the update ${held.version}: ${check.reason}.`);
      return false;
    }
  } catch (err) {
    console.error(`Orbital refused the update ${held.version}: the signed feed could not be read.`, err);
    return false;
  }
  verifiedUpdateVersion = held.version;
  return true;
}

/**
 * Orbital → Check for Updates…: the same check as Settings' Check now, and
 * a quiet answer when the map has nothing to show for it.
 */
async function checkForUpdatesFromMenu(): Promise<void> {
  const answer = await checkForUpdates(true);
  const message = checkAnswerMessage(answer, { current: app.getVersion(), source: traits.updateSource });
  if (message) await dialog.showMessageBox({ type: 'none', message: message.message, detail: message.detail });
}

/**
 * Hand the update flow the working count after a `sessions` frame, the only
 * kind that moves it. A wait for sessions to finish ends here.
 */
function onWorkingFrame(frame: unknown): void {
  if (typeof frame !== 'object' || frame === null) return;
  if ((frame as { topic?: unknown }).topic !== 'sessions') return;
  applyUpdateStep(updates.setWorkingCount(working.count, working.seeded, working.workingIds, working.busyIds));
}

/** The pending `idleSettled` call after the working count reached zero in a wait. */
let idleTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Carry out what the flow decided: tell every Orbital window what changed,
 * remember a skip or who updated this Mac, start a download, look again
 * once a zero has settled, restart — at once, or after a member's last line.
 */
function applyUpdateStep(step: UpdateStep): void {
  if (step.changed) {
    const view = updates.view;
    for (const target of [win, ...sessionWindows.values()]) {
      if (target && !target.isDestroyed()) target.webContents.send('update-state', view);
    }
  }
  if (step.skipChanged) writeSkippedVersion(updates.skippedVersion);
  if (step.receipt) writeUpdateReceipt(step.receipt);
  if (step.download && traits.signedUpdateFeed && verifiedUpdateVersion === null) {
    // Nothing the signed feed did not vouch for is downloaded.
    console.error('Orbital refused to download an update the signed feed has not vouched for.');
    applyUpdateStep(updates.downloadFailed());
  } else if (step.download) {
    // Resolves only once Squirrel.Mac has staged the update, so a refusal
    // after `update-downloaded` lands here too.
    autoUpdater.downloadUpdate().catch((err: unknown) => {
      console.error('Orbital could not download the update:', err);
      applyUpdateStep(updates.downloadFailed());
    });
  }
  if (step.idleCheck) {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimer = null;
      applyUpdateStep(updates.idleSettled());
    }, IDLE_SETTLE_MS);
  }
  pushServerUpdateState();
  if (step.remoteEnded) tellServer({ t: 'update_ended', reason: step.remoteEnded });
  if (step.holdMs > 0) {
    // The last line of a member's update is read first (canvas 50v 02). A
    // session starting meanwhile does not hold it; the flow says whether it
    // still goes, and counts what it stops then.
    setTimeout(() => applyUpdateStep(updates.holdEnded()), step.holdMs);
  }
  if (step.restart) restartIntoUpdate();
}

/**
 * Quit into the downloaded update. On the Mac Squirrel.Mac stands the quit
 * guards down through `before-quit-for-update`; the NSIS updater has no such
 * event, so they stand down here, and the installer runs silently and starts
 * Orbital again, as the Mac's restart does.
 */
function restartIntoUpdate(): void {
  if (traits.updates === 'nsis') {
    if (traits.signedUpdateFeed && verifiedUpdateVersion === null) {
      console.error('Orbital refused to install an update the signed feed has not vouched for.');
      applyUpdateStep(updates.downloadFailed());
      return;
    }
    quitting = true;
    quitConfirmed = true;
    autoUpdater.quitAndInstall(true, true);
    return;
  }
  autoUpdater.quitAndInstall();
}

/** The last `update_state` sent to the current server; null since it was forked. */
let lastServerUpdateState: SentServerState | null = null;

/**
 * Tell the forked server what the updater knows (`update_state`), when it
 * changed since the last message, or while it downloads and the server's
 * wait wants hearing again (`serverStateDue`) — so a member reading this
 * Mac's `GET /api/server/update` sees what Settings › Updates shows.
 */
function pushServerUpdateState(): void {
  if (!forked || !child || !child.postMessage) return;
  const message = updates.serverState(app.getVersion());
  const json = JSON.stringify(message);
  const now = Date.now();
  if (!serverStateDue(lastServerUpdateState, json, message.downloading, now)) return;
  if (tellServer(message)) lastServerUpdateState = { json, at: now };
}

/** A message to the forked server; false when there is none, or it could not be sent. A server this app attached to rather than forked has no channel. */
function tellServer(message: MainMessage): boolean {
  // A spawned server (`package`, `wsl`) has no `process.parentPort` to hear
  // it; the web app still sees the update through `update-state`.
  if (!forked || !child || !child.postMessage) return false;
  try {
    child.postMessage(message);
    return true;
  } catch (err) {
    console.error('Orbital could not tell its server the update state:', err);
    return false;
  }
}

/** Whether an IPC message came from one of Orbital's own windows. */
function fromOrbitalWindow(sender: WebContents): boolean {
  const from = BrowserWindow.fromWebContents(sender);
  return !!from && (from === win || [...sessionWindows.values()].includes(from));
}

/**
 * Something threw where nothing was there to catch it — startup, or a restart
 * after the server died. Say so and quit, rather than live on in the menu bar
 * with no window and nothing said.
 */
function failHard(err: unknown): void {
  console.error('Orbital failed:', err);
  dialog.showErrorBox(
    'Orbital ran into an error and has to quit',
    `${err instanceof Error ? err.message : String(err)}\n\nOpen Orbital again to retry.`,
  );
  quitConfirmed = true; // nothing is left running that a quit dialog would protect
  app.quit();
}

async function start(): Promise<void> {
  // Windows: WSL, its distribution and the server package in it come first,
  // with the launch window saying so from the first `wsl.exe` call on.
  // Development attaches to the user's own dev server, and only needs the
  // distribution to read the token from.
  if (host === 'wsl') {
    // Where a server a previous run left behind lives: its pid means
    // something only there.
    wslServerDistro = readDistroFile(SERVER_DISTRO_FILE);
    if (DEV) await resolveWslDistro({ quiet: true });
    else if (!(await prepareWsl())) return;
  }
  await refreshApiToken();
  if (quitting) return;

  // With the token when there is one, so the answer says which build the
  // server is and whether a desktop app forked it — what `decideAttach` reads.
  // A server too old to say, or one with another token, answers as before.
  let outcome = await probeHealth(serverBase, readApiToken());

  if (outcome.kind === 'orbital') {
    const owner = desktopOwner(outcome.health);
    const decision = decideAttach({
      dev: DEV,
      appVersion: app.getVersion(),
      health: outcome.health,
      // Across WSL a pid cannot be checked; with the single-instance lock a
      // desktop-owned server found now is an orphan (`behaviour.ownerAlive`).
      parentAlive: owner && behaviour.ownerAlive === 'pid' ? processAlive(owner.parentPid) : false,
    });
    if (decision === 'refuse') {
      const theirs = typeof outcome.health.version === 'string' ? outcome.health.version : 'another version';
      dialog.showErrorBox(
        'Another Orbital is running',
        `A copy of Orbital ${theirs} is already running its server on ${serverAddress}, and this is Orbital ${app.getVersion()}. Quit the other one, then open this one again.`,
      );
      app.quit();
      return;
    }
    if (decision === 'replace' && owner) {
      if (!(await stopOrphan(owner.pid))) {
        dialog.showErrorBox(
          'Orbital’s old server would not stop',
          `A server left behind by an Orbital that is no longer running still holds ${serverAddress} (process ${owner.pid}). Stop it, then open Orbital again.`,
        );
        app.quit();
        return;
      }
      outcome = { kind: 'refused' };
    }
  }
  let health: HealthInfo = outcome.kind === 'orbital' ? outcome.health : {};

  switch (decideStartup(outcome)) {
    case 'occupied':
      dialog.showErrorBox(
        `Port ${PORT} is taken`,
        `Something that is not Orbital already answers on ${serverAddress}. Stop it, or start Orbital with ORBITAL_PORT set to a free port.`,
      );
      app.quit();
      return;

    case 'fork': {
      if (DEV) {
        // Development attaches to the user's own dev server; the desktop app
        // does not own tsx or vite.
        dialog.showErrorBox(
          'No Orbital dev server is running',
          `Nothing answers on ${serverAddress}. Run \`npm run dev\` first, then start the desktop app again.`,
        );
        app.quit();
        return;
      }
      forked = true;
      let up = await bringServerUp({ canSwitch: behaviour.distributions && wslCandidateCount > 1 });
      // "Use another distribution": forget the choice, ask, and start there instead.
      while (up === 'other-distro') {
        writeRememberedDistro(null);
        if (!(await prepareWsl({ forceChoice: true }))) return;
        up = await bringServerUp({ canSwitch: wslCandidateCount > 1 });
      }
      if (!up || quitting) {
        app.quit();
        return;
      }
      health = up;
      break;
    }

    case 'attach':
      // Someone else's server, which `decideAttach` let through. We neither
      // started it nor may kill it (spec § 1).
      break;
  }

  // A server forked just now minted its token only as it started, so the
  // probe above may have gone without one. Asked with it, health adds
  // `claudeCli`, which the prompt below reads.
  const token = readApiToken();
  if (token) {
    const full = await probeHealth(serverBase, token);
    if (full.kind === 'orbital') health = full.health;
  }

  // `false` means the CLI prompt ended in a quit — there is nothing to open.
  // Under WSL the web app's own `missing` state says it instead: a file
  // picker here would return a Windows path.
  if (behaviour.cliPrompt && needsCliPrompt(health, forked) && !(await promptForCli())) return;

  const target = decideWindowTarget({
    dev: DEV,
    port: PORT,
    serverServesStatic: health.static === true,
    viteReachable: await probeVite(),
  });
  if (target.kind === 'no-ui') {
    dialog.showErrorBox(
      'Orbital has no map to show',
      `The server on ${serverAddress} is a development server: it answers the API but serves no web app, and nothing answers on ${VITE_URL} either.\n\nEither run \`npm run dev\` so vite serves the map and start Orbital again, or stop \`npm run dev\` so Orbital can start its own server.`,
    );
    app.quit();
    return;
  }

  // Back on the page it was last on. Whatever that page named may be gone by
  // now; the page itself deals with that (spec:
  // 2026-09-24-remembered-window-frames-design).
  const rememberedPath = windowFrames.main?.path;
  await installAuthCookies();
  openWindow(target.url, rememberedPath ? mainWindowUrl(target.url, rememberedPath) : target.url);
  // Only now: with no window left open the app would quit.
  closeLaunchWindow();
  // Once, and only once there is a window for it to open. Every path above
  // this line ends in `app.quit()`, where a menu bar item would be a leak.
  createTray();
  startNotifications();
  startPresence();
  startUpdates();
}

/** Whether the last report told the server the user is at the Mac. */
let present = false;

function sendPresence(atMac: boolean): void {
  present = atMac;
  void fetch(`${serverBase}/api/presence`, {
    method: 'PUT',
    headers: { ...authHeaders(), 'content-type': 'application/json' },
    body: JSON.stringify({ atMac }),
    signal: AbortSignal.timeout(API_REQUEST_TIMEOUT_MS),
  }).catch(() => {
    /* server still coming up, or gone: the next reading reports again */
  });
}

function readPresence(): void {
  const report = presenceReport(powerMonitor.getSystemIdleState(PRESENCE_IDLE_SECONDS), present);
  if (report !== null) sendPresence(report);
}

/**
 * Tell the server whether the user is at the Mac, so it can keep the phone
 * quiet (spec 2026-10-15-the-phone-is-quiet-while-you-are-at-the-mac-design
 * § 1). A heartbeat on every poll while present; leaving is reported at once
 * when the screen locks or the Mac sleeps, and by the next poll otherwise.
 */
function startPresence(): void {
  readPresence();
  setInterval(readPresence, PRESENCE_POLL_MS);
  const leave = () => {
    if (present) sendPresence(false);
  };
  powerMonitor.on('lock-screen', leave);
  powerMonitor.on('suspend', leave);
  powerMonitor.on('unlock-screen', readPresence);
  powerMonitor.on('resume', readPresence);
}

/**
 * The keymap's menu-worthy commands, as the main window's renderer last sent
 * them (spec: 2026-09-23-shortcuts-design § 5). Empty until it does, which
 * leaves the menu as it was before the keymap.
 */
let menuCommands: MenuCommand[] = [];

function rebuildMenu(): void {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      appMenuTemplate({
        dev: DEV,
        showMap: showWindow,
        commands: menuCommands,
        run: runCommand,
        runInMain: runCommandInMain,
        // Linux updates through apt; the menu offers no check there.
        checkForUpdates: traits.updates === 'none' ? undefined : () => void checkForUpdatesFromMenu(),
        macRoles: traits.macMenuRoles,
        mode: currentShortcutMode(),
      }),
    ),
  );
}

/** Orbital's modifier as main applies it: ⌘ on the Mac, the renderer's setting elsewhere. */
function currentShortcutMode() {
  return shortcutMode(traits, shortcutSetting);
}

/**
 * A menu item's command runs in the window that has focus, so ⌘. in a
 * detached window interrupts that window's session. With no window focused
 * (the menu bar stays up after the last one lost focus), the main window
 * takes it.
 */
function runCommand(id: string): void {
  const target = BrowserWindow.getFocusedWindow() ?? win;
  target?.webContents.send('command', id);
}

/** Window → Map's command, which belongs to the main window wherever focus is. */
function runCommandInMain(id: string): void {
  win?.webContents.send('command', id);
}

// Windows ties notifications to the installer's shortcut by this id.
if (traits.appUserModelId) app.setAppUserModelId(traits.appUserModelId);

/**
 * One Orbital at a time off the Mac (spec § One Orbital at a time): a second
 * launch hands over to the first, which shows its window, and quits.
 */
const primaryInstance = !traits.singleInstance || app.requestSingleInstanceLock();
if (!primaryInstance) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (showWindow()) return;
    // Still starting, or stuck in a launch state: that window is the app.
    if (launchWindow && !launchWindow.isDestroyed()) bringForward(launchWindow);
  });
  void app.whenReady().then(() => {
    // Before `start`, so ⌘Q and the Edit roles already work in its dialogs.
    // Map does nothing until startup has chosen a URL, as the Dock icon does not.
    rebuildMenu();
    loadWindowFrames();
    return start();
  }).catch(failHard);
}

// The detail panel's detach control, and the renderer's `select` landing on a
// detached session (spec: 2026-09-23-detached-session-windows-design). The
// ids come from a renderer, so anything that is not one is dropped here.
ipcMain.on('detach-session', (_event, id: unknown) => {
  if (isSessionId(id)) openSessionWindow(id);
});
ipcMain.on('focus-session', (_event, id: unknown) => {
  if (isSessionId(id)) focusSessionWindow(id);
});
// A detached window's walkthrough control: the page opens in the main window
// (spec: 2026-09-24-page-headers-design). The path comes from a renderer and
// ends up in `loadURL`, so only a walkthrough path gets through.
ipcMain.on('open-in-main-window', (_event, payload: unknown) => {
  const path = parseMainWindowPath(payload);
  if (path !== null) openInMainWindow(path);
});
// The sidebar collapsing or expanding in the main window hides or shows the
// traffic lights (spec: 2026-09-24-main-window-chrome-design). A detached
// window keeps its lights whatever it sends.
ipcMain.on('set-window-buttons-visible', (event, payload: unknown) => {
  if (!win || BrowserWindow.fromWebContents(event.sender) !== win) return;
  const visible = parseWindowButtonsVisible(payload);
  if (visible !== null) setMainWindowButtons(visible);
});
// The colour theme's panel top (spec 2026-10-29-colour-tokens-design): new
// detached windows open in it, and the open ones repaint their own background
// so a resize or a reload does not show the old colour.
ipcMain.on('theme-background', (_event, payload: unknown) => {
  const colour = parseThemeBackground(payload);
  if (colour === null || colour === sessionWindowBackground) return;
  sessionWindowBackground = colour;
  for (const open of sessionWindows.values()) if (!open.isDestroyed()) open.setBackgroundColor(colour);
});
// The keymap's menu commands (spec: 2026-09-23-shortcuts-design § 5). Only
// the main window's list is heard, and the list comes from a page, so it is
// validated before it reaches the menu bar.
ipcMain.on('set-menu-commands', (event, payload: unknown) => {
  if (!win || BrowserWindow.fromWebContents(event.sender) !== win) return;
  menuCommands = parseMenuCommands(payload);
  rebuildMenu();
});
// Settings → Shortcuts → Shortcut modifier, off the Mac (ADR
// alt-stands-in-for-cmd-off-the-mac): the menu's accelerators and the
// terminal's keys follow it at once. The Mac keeps ⌘ whatever is sent.
ipcMain.on('set-shortcut-modifier', (event, payload: unknown) => {
  if (!fromOrbitalWindow(event.sender)) return;
  const modifier = parseShortcutModifier(payload);
  if (modifier === null || modifier === shortcutSetting) return;
  shortcutSetting = modifier;
  rebuildMenu();
});
// What the preload hands the web app as plain values (`lib/platform`
// `DesktopInfo`), asked once as it loads. The distribution is known by the
// time any Orbital window opens.
ipcMain.on('desktop-info', (event) => {
  const info: DesktopInfo = {
    platform: traits.platform,
    serverHost: host,
    ...(wslDistro ? { wslDistro } : {}),
  };
  event.returnValue = info;
});
// A dropped file under WSL: its Windows path as the server in WSL reaches
// it, or '' when it cannot (a network share, another distribution).
ipcMain.on('wsl-path-from-windows', (event, payload: unknown) => {
  event.returnValue =
    behaviour.paths === 'wsl' && wslDistro && typeof payload === 'string' && fromOrbitalWindow(event.sender)
      ? (windowsToWsl(payload, wslDistro, wslDistroFacts.driveRoot) ?? '')
      : '';
});
// The launch window's one button (`lib/launchState`): copy its command, or try again.
ipcMain.handle('launch-action', (event, payload: unknown): LaunchActionResult => {
  if (!launchWindow || BrowserWindow.fromWebContents(event.sender) !== launchWindow) return null;
  const request = parseLaunchRequest(payload, launchShown);
  if (!request) return null;
  const answer = (value: LaunchAnswer) => {
    const waiting = launchAnswer;
    if (!waiting) return false;
    launchAnswer = null;
    waiting(value);
    return true;
  };
  if (request.kind === 'choose') return answer({ kind: 'choose', distro: request.distro }) ? 'chosen' : null;
  switch (request.action.kind) {
    case 'copy':
      void clipboard.writeText(request.action.text);
      return 'copied';
    case 'quit':
      quitFromLaunch();
      return 'quit';
    case 'retry':
      return answer({ kind: 'retry' }) ? 'retry' : null;
    case 'other-distro':
      return answer({ kind: 'other-distro' }) ? 'other-distro' : null;
  }
});
// The subagent panel opening or closing inside a detached window. Only a
// detached window's own renderer is heard, and only about itself; it is
// answered with its resulting width, anything else with undefined.
ipcMain.handle('session-window-subagent', (event, payload: unknown) => {
  const sender = BrowserWindow.fromWebContents(event.sender);
  if (!sender || ![...sessionWindows.values()].includes(sender)) return undefined;
  const message = parseSubagentPanelMessage(payload);
  return message ? resizeForSubagent(sender, message) : undefined;
});

// The New session dialog's Browse… (canvas 1d): the native folder picker,
// sheet-attached to the window that asked. Only Orbital's own windows are
// heard. Resolves to the chosen directory, or null when the user cancels.
/** How long a path inside WSL may take to answer whether it exists before it counts as not there. */
const UNC_CHECK_TIMEOUT_MS = 1_500;

/**
 * The first of these paths that exists, or null — asked asynchronously and
 * within a bound: a `\\wsl.localhost\…` path is answered by the
 * distribution, and a stopped or busy one would block every window if asked
 * synchronously.
 */
async function firstReachable(paths: string[]): Promise<string | null> {
  for (const candidate of paths) {
    const found = await Promise.race([
      access(candidate).then(
        () => true,
        () => false,
      ),
      delay(UNC_CHECK_TIMEOUT_MS).then(() => false),
    ]);
    if (found) return candidate;
  }
  return null;
}

/** What a Browse… press came to: a folder the server can use, a cancel, or one in WSL's blind spot. */
type DirectoryPick = WslPick | { kind: 'cancelled' };

/**
 * The system folder dialog, sheet-attached to the window that asked. Under
 * WSL the field's Linux path is translated for it, it opens at the Windows
 * home when the field names nothing, and its answer is translated back
 * (`lib/chooseDirectory`); a folder WSL cannot reach is never handed on as a
 * Windows path.
 */
async function pickDirectory(sender: BrowserWindow, payload: unknown): Promise<DirectoryPick> {
  const ctx = behaviour.paths === 'wsl' && wslDistro ? { distro: wslDistro, ...wslDistroFacts } : null;
  let defaultPath = pickerStartPath(payload, homedir());
  if (ctx) {
    const start = wslPickerStart(payload, ctx);
    defaultPath = (start !== null ? await firstReachable(wslUncAlternatives(start)) : null) ?? homedir();
  }
  const picked = await dialog.showOpenDialog(sender, {
    title: 'Choose the project directory',
    buttonLabel: 'Choose',
    defaultPath,
    properties: ['openDirectory', 'createDirectory'],
  });
  const chosen = picked.canceled ? undefined : picked.filePaths[0];
  if (!chosen) return { kind: 'cancelled' };
  if (!ctx) return { kind: 'chosen', path: chosen };
  const pick = wslPickedPath(chosen, ctx);
  if (pick.kind === 'unreachable') console.error(`Orbital: WSL (${ctx.distro}) cannot reach the folder chosen: ${chosen}`);
  return pick;
}

function pickingWindow(sender: WebContents): BrowserWindow | null {
  const from = BrowserWindow.fromWebContents(sender);
  return from && (from === win || [...sessionWindows.values()].includes(from)) ? from : null;
}

// The New session dialog's and Profiles' Browse… (canvas 1d): the folder
// chosen, or null — for a cancel, and for a folder WSL cannot reach, so a web
// app older than `choose-directory-result` keeps working as it did.
ipcMain.handle('choose-directory', async (event, payload: unknown) => {
  const sender = pickingWindow(event.sender);
  if (!sender) return null;
  const pick = await pickDirectory(sender, payload);
  return pick.kind === 'chosen' ? pick.path : null;
});
// The same, saying which: `{ kind: 'chosen', path }`, `{ kind: 'cancelled' }`
// or `{ kind: 'unreachable' }`, so the web can tell a cancel from a folder it
// cannot use.
ipcMain.handle('choose-directory-result', async (event, payload: unknown): Promise<DirectoryPick> => {
  const sender = pickingWindow(event.sender);
  if (!sender) return { kind: 'cancelled' };
  return pickDirectory(sender, payload);
});

// The notifications tip's Turn on (spec
// 2026-10-08-notifications-off-by-default-design § 3): asks macOS by showing
// one quiet notification, and answers how it went (`notificationPermission`).
// Only the main window shows the tip.
ipcMain.handle('request-notification-permission', (event) => {
  if (!win || BrowserWindow.fromWebContents(event.sender) !== win) return 'unknown';
  if (!Notification.isSupported()) return 'denied';
  // Off the Mac nothing asks before the first notification: reported as granted.
  if (!traits.notificationProbe) return 'granted';
  return probeNotificationPermission(
    () => new Notification({ title: 'Orbital', body: 'Notifications are on.', silent: true }),
  );
});
// The update prompt (spec 2026-10-08-builds-for-testers-design § The desktop
// app updates itself): a page asks for the state on load, so a reload keeps
// it, and sends the prompt's buttons back; Settings › Updates' Check now asks
// for a check and shows its answer. Only Orbital's own windows are heard.
ipcMain.handle('get-update-state', (event) =>
  fromOrbitalWindow(event.sender) ? updates.view : { phase: 'none', checkedAt: null },
);
ipcMain.on('update-action', (event, payload: unknown) => {
  if (!fromOrbitalWindow(event.sender)) return;
  const action = parseUpdateAction(payload);
  if (action) applyUpdateStep(updates.act(action));
});
ipcMain.handle('check-for-updates', (event) =>
  fromOrbitalWindow(event.sender) ? checkForUpdates(true) : { kind: 'unsupported' },
);
// The renderer is the only thing that changes settings, so it can say so
// exactly. A missed message costs one notification judged by the previous
// rule, or one check by the previous download setting; the next reconnect or
// check corrects it.
// A terminal in a window gained or lost focus (`watchTerminalKeys`). Each
// window speaks only for itself.
ipcMain.on('terminal-focus', (event, payload: unknown) => {
  const focused = parseTerminalFocused(payload);
  if (focused === null) return;
  if (focused) terminalFocused.add(event.sender.id);
  else terminalFocused.delete(event.sender.id);
});
ipcMain.on('settings-changed', () => void loadSettings());
// The session the main window's panel shows (spec
// 2026-12-21-armed-alert-design § 6): an armed alert stays quiet for it while
// that window has focus. A detached window's own session is known here
// already, so only the main window's is heard.
ipcMain.on('open-session', (event, payload: unknown) => {
  if (!win || BrowserWindow.fromWebContents(event.sender) !== win) return;
  mainOpenSession = parseOpenSession(payload);
});
// Settings → Notifications → ARMED ALERT (canvas `Feature - Armed alert`
// 81i): the system sounds to pick from, and Play, which resolves once the
// sound has finished. A new Play stops the one before it.
ipcMain.handle('alert-sounds', (event) => (fromOrbitalWindow(event.sender) ? listAlertSounds() : []));
ipcMain.handle('play-alert-sound', async (event, payload: unknown) => {
  if (!fromOrbitalWindow(event.sender)) return false;
  alertPreview?.kill();
  const playing = playAlertSound(payload);
  if (!playing) return false;
  alertPreview = playing.child;
  const played = await playing.done;
  if (alertPreview === playing.child) alertPreview = null;
  return played;
});
// The refused tip's one way out (canvas 1d): System Settings → Notifications.
// Windows: Settings → Notifications; Linux has no such page.
ipcMain.on('open-notification-settings', () => {
  if (traits.notificationSettingsUrl) void shell.openExternal(traits.notificationSettingsUrl);
});
ipcMain.on('open-microphone-settings', () => {
  if (traits.microphoneSettingsUrl) void shell.openExternal(traits.microphoneSettingsUrl);
});
// The media viewer's Show in Finder: reveals a file, never opens it. Under
// WSL the path is a Linux one, translated for Explorer first.
ipcMain.on('show-in-folder', (event, payload: unknown) => {
  if (!fromOrbitalWindow(event.sender)) return;
  if (behaviour.paths === 'wsl') {
    const linuxPath = parseRevealPath(payload, 'posix');
    const windowsPath = linuxPath !== null && wslDistro ? wslToWindows(linuxPath, wslDistro, wslDistroFacts.driveRoot) : null;
    if (windowsPath === null) return;
    // `\\wsl$\…` where a Windows 10 build has no `\\wsl.localhost\…`.
    void firstReachable(wslUncAlternatives(windowsPath)).then((reachable) => shell.showItemInFolder(reachable ?? windowsPath));
    return;
  }
  const path = parseRevealPath(payload);
  if (path !== null) shell.showItemInFolder(path);
});
// The where-row's Open in ‹editor›: the editors installed here, and a
// session's folder opened in one (spec 2026-12-10-where-row-popup-and-menu-design).
ipcMain.handle('installed-editors', (event) =>
  fromOrbitalWindow(event.sender) && traits.openInEditor
    ? installedEditors((protocol) => app.getApplicationNameForProtocol(protocol))
    : [],
);
// Answers true, or what went wrong, which the page puts in its error log.
ipcMain.handle('open-in-editor', (event, payload: unknown) => {
  if (!fromOrbitalWindow(event.sender)) return 'Not an Orbital window';
  if (!traits.openInEditor) return 'Opening a folder in an editor is not available on this system';
  const request = parseOpenInEditor(payload);
  if (request === null) return 'Not an editor and a folder Orbital can open';
  if (!existsSync(request.path)) return `The folder is gone: ${request.path}`;
  return new Promise<true | string>((done) => {
    execFile('open', ['-b', request.bundleId, '--', request.path], (error, _stdout, stderr) => {
      if (error === null) return done(true);
      const why = String(stderr).trim() || error.message;
      console.error(`orbital: open -b ${request.bundleId} failed: ${why}`);
      done(why);
    });
  });
});
// Settings → Labs → Browser bridge: the extension's folder, for Load unpacked.
// Opened rather than revealed, so Finder shows what is in it; from the
// repository before the extension is built, its workspace is shown instead.
// And where that folder is, for Settings to name it (canvas 64e).
ipcMain.handle('browser-extension-path', (event) =>
  fromOrbitalWindow(event.sender)
    ? browserExtensionDir({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath, repoRoot })
    : null,
);
ipcMain.on('show-browser-extension', (event) => {
  if (!fromOrbitalWindow(event.sender)) return;
  const dir = browserExtensionDir({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath, repoRoot });
  if (existsSync(dir)) void shell.openPath(dir);
  else shell.showItemInFolder(join(repoRoot, 'browser-extension'));
});
// The text context menu's rows: the sender's own edit command, as its shortcut runs it.
ipcMain.on('edit-command', (event, payload: unknown) => {
  if (!fromOrbitalWindow(event.sender)) return;
  const command = parseEditCommand(payload);
  if (command !== null) event.sender[command]();
});

// There is deliberately no `window-all-closed` handler: closing the window no
// longer quits, so the app lives on in the menu bar until it is told to go.
// The Dock icon is the other way back in
// (spec: 2026-09-22-desktop-background-mode-design § "Window lifecycle").
app.on('activate', () => showWindow());

/**
 * The one thing quitting costs that cannot be undone: the forked server dies,
 * and every session Orbital is running dies mid-turn with it
 * (spec: 2026-09-22-desktop-background-mode-design § "Quit guard").
 */
/** True while the quit dialog is up — a second ⌘Q must not stack another. */
let confirmInFlight = false;

/** True while a switch of distribution runs; a second one waits for it. */
let switchingDistribution = false;

/**
 * The tray's Choose Linux distribution…: asks first when sessions are
 * working (stopping the server ends their turns, as quitting does), stops
 * the server in the distribution it runs in and waits for the port, forgets
 * the pick, shows the chooser, and starts the server where the user points.
 * Closing the chooser, with no server left, quits.
 */
async function switchDistribution(): Promise<void> {
  if (switchingDistribution || quitting) return;
  if (decideQuit({ forked, workingCount: working.count }) === 'confirm') {
    const count = working.count;
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      message: `${count} ${count === 1 ? 'session' : 'sessions'} still working — switch anyway?`,
      detail:
        'Switching stops Orbital’s server, and the turns it is running end where they are. Sessions you started in a terminal are not affected.',
      buttons: ['Switch', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    });
    if (response !== 0) return;
  }
  switchingDistribution = true;
  try {
    await discardChild();
    writeRememberedDistro(null);
    if (!(await prepareWsl({ forceChoice: true }))) {
      quitConfirmed = true;
      app.quit();
      return;
    }
    let up = await bringServerUp({ canSwitch: wslCandidateCount > 1 });
    while (up === 'other-distro') {
      writeRememberedDistro(null);
      if (!(await prepareWsl({ forceChoice: true }))) break;
      up = await bringServerUp({ canSwitch: wslCandidateCount > 1 });
    }
    if (!up || up === 'other-distro') {
      quitConfirmed = true;
      app.quit();
      return;
    }
    forked = true;
    await installAuthCookies();
    void win?.loadURL(windowTargetUrl);
    closeLaunchWindow();
    showWindow();
  } finally {
    switchingDistribution = false;
  }
}

async function confirmQuit(): Promise<void> {
  if (confirmInFlight) return;
  confirmInFlight = true;
  const count = working.count;
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    message: `${count} ${count === 1 ? 'session' : 'sessions'} still working — quit anyway?`,
    detail:
      'Quitting stops Orbital’s server, and the turns it is running end where they are. Sessions you started in a terminal are not affected.',
    buttons: ['Quit', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
  });
  confirmInFlight = false;
  if (response !== 0) return; // cancelled: the app carries on exactly as it was
  quitConfirmed = true;
  app.quit();
}

/** Set once a quit has started stopping the server inside WSL, so the quit it re-issues goes through. */
let stoppingWslServer = false;
/** How long a quit waits for the server inside WSL to stop. */
const WSL_QUIT_STOP_MS = 8_000;

app.on('before-quit', (event) => {
  if (!quitConfirmed && decideQuit({ forked, workingCount: working.count }) === 'confirm') {
    // The dialog cannot be answered inside this handler, so the quit is
    // stopped here and started again from the answer.
    event.preventDefault();
    void confirmQuit();
    return;
  }
  // Under WSL ending `wsl.exe` does not end the server inside: it is stopped
  // first, by its pid there, within a bound — the quit goes on either way,
  // and the server's parent watch is the backstop.
  if (host === 'wsl' && forked && wslServerPid !== null && !stoppingWslServer) {
    event.preventDefault();
    stoppingWslServer = true;
    quitting = true;
    void Promise.race([stopWslServer(), delay(WSL_QUIT_STOP_MS)]).finally(() => {
      quitConfirmed = true;
      app.quit();
    });
    return;
  }
  quitting = true;
  feed?.close();
  feed = null;
  notifier.dispose();
  if (forked && child) {
    child.kill();
    child = null;
  }
});

// Last, after every window has had its `close`: a move still waiting out its
// delay is written rather than lost.
app.on('will-quit', () => flushWindowFrames());
