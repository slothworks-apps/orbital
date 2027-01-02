/**
 * Electron bridge: the desktop preload exposes `orbitalDesktop` (nothing in
 * a browser). A notification click selects the session it was about — the
 * URL mirror in sessionUrl.ts then records it like any other selection.
 */
import { platform, type Platform, type ServerHost } from './platform'
import type { ShortcutModifier } from './keymap'

type DesktopBridge = {
  onSelectSession?: (cb: (id: string) => void) => void
  onOpenStandingAgent?: (cb: (id: string) => void) => void
  notifySettingsChanged?: () => void
  requestNotificationPermission?: () => Promise<unknown>
  openNotificationSettings?: () => void
  /** Only where the system has a microphone settings page (the Mac); absent too in a shell older than dictation. */
  openMicrophoneSettings?: () => void
  showInFolder?: (path: string) => void
  installedEditors?: () => Promise<unknown>
  openInEditor?: (editor: string, path: string) => Promise<unknown>
  showBrowserExtension?: () => void
  browserExtensionPath?: () => Promise<string | null>
  isWindowShown?: () => boolean
  onWindowShownChanged?: (cb: (shown: boolean) => void) => () => void
  edit?: (command: EditCommand) => void
  detachSession?: (id: string) => void
  focusSession?: (id: string) => void
  onDetachedChanged?: (cb: (ids: string[]) => void) => void
  openInMainWindow?: (path: string) => void
  setSubagentPanel?: (state: SubagentPanelState) => Promise<SubagentPanelAnswer | undefined>
  setWindowButtonsVisible?: (visible: boolean) => void
  setThemeBackground?: (colour: string) => void
  onFullScreenChanged?: (cb: (fullScreen: boolean) => void) => void
  setMenuCommands?: (items: MenuCommand[]) => void
  onCommand?: (cb: (id: string) => void) => void
  pathForFile?: (file: File) => string
  chooseDirectory?: (startPath: string) => Promise<unknown>
  /** The same picker, saying what it came to (`DirectoryPick`); absent in a shell older than WSL's dialog. */
  chooseDirectoryResult?: (startPath: string) => Promise<unknown>
  onUpdateState?: (cb: (state: UpdateState) => void) => void
  getUpdateState?: () => Promise<UpdateState>
  updateAction?: (action: UpdateAction) => void
  checkForUpdates?: () => Promise<UpdateCheckAnswer>
  setTerminalFocused?: (focused: boolean) => void
  onTerminalKey?: (cb: (chord: string) => void) => void
  /** The system the shell runs on; absent in a Mac shell older than the question (`lib/platform.ts`). */
  platform?: Platform
  /** How the shell runs its server (spec 2026-12-12-windows-and-linux-desktop-design). */
  serverHost?: ServerHost
  /** The WSL distribution the server runs in, under `wsl` only. */
  wslDistro?: string
  /** Off the Mac: the Shortcut modifier, for the terminal's keys and the Edit menu in main. */
  setShortcutModifier?: (mode: ShortcutModifier) => void
  /** Under WSL: whether a dropped file has a Windows path WSL cannot reach (a network share). */
  isPathUnreachable?: (file: File) => boolean
  /** The armed alert: the session the main window's panel shows. */
  setOpenSession?: (id: string | null) => void
  /** The armed alert's system sounds (macOS); empty elsewhere. */
  alertSounds?: () => Promise<string[]>
  /** Plays one once; resolves when it has finished, false when nothing played. */
  playAlertSound?: (name: string) => Promise<boolean>
}

/**
 * An update of the desktop app, as main reports it
 * (`desktop/src/lib/updates.ts` has the same type as `UpdateView` and
 * validates it in the preload; canvas `Feature - App update`).
 *
 * - `available` — found, not downloaded: Download, and × skips it.
 * - `downloading` — the download the user asked for; `percent` is whole.
 * - `ready` — downloaded. `buttons` was fixed when it appeared: `one`
 *   (Restart) or `two` (Restart now · Restart when sessions finish);
 *   `workingCount` is live.
 * - `waiting` — restarts once no Orbital session is working.
 * - `closed` — × on Ready: the receipt that it installs on quit, with OK.
 * - `restarting` — the app is quitting into the update.
 *
 * `checkedAt` is when a check last completed (epoch ms), or null.
 */
export type UpdatePrompt =
  | { phase: 'none' }
  | { phase: 'available'; version: string; totalMB: number }
  | { phase: 'downloading'; version: string; percent: number; totalMB: number }
  | { phase: 'ready'; version: string; workingCount: number; buttons: 'one' | 'two' }
  | { phase: 'waiting'; version: string; workingCount: number }
  | { phase: 'closed'; version: string }
  | { phase: 'restarting'; version: string }

/**
 * An update another member of the group started on this Mac (canvas 50v;
 * `desktop/src/lib/updates.ts` `UpdateView` has the same fields):
 *
 * - `remote` — while it downloads, waits and restarts: the member's name,
 *   how many Orbital sessions work now, which the restart stops, and `wait`
 *   when it installs once they finish (canvas 50v 02).
 * - `sessionStarted` — Ready, because a session started here while it
 *   downloaded: it waits for this Mac's user.
 * - `receipt` — after the restart it made, until × on its line.
 *
 * Optional: a state without them is this Mac's own update.
 */
export type UpdateRemote = { by: string; working: number; wait?: boolean }
export type UpdateReceipt = { by: string; at: number; stopped: number; version: string }
export type UpdateExtras = {
  remote?: UpdateRemote | null
  sessionStarted?: boolean
  receipt?: UpdateReceipt | null
}

/**
 * `latestRegular`: the newest regular release the last check on stable saw,
 * null before one (`UpdateView.latestRegular` in `desktop/src/lib/updates.ts`).
 * Absent from a main older than experimental updates.
 */
export type UpdateState = UpdatePrompt & { checkedAt: number | null; latestRegular?: string | null } & UpdateExtras

/**
 * The prompt's buttons: Available's Download and × (`skip`), Ready's
 * buttons and × (`close`), Waiting's Cancel (`cancel-wait`), the receipt's
 * OK. Ready's single Restart is `restart-when-idle`. `receipt-close` is ×
 * on the line saying another member updated this Mac.
 */
export type UpdateAction =
  | 'download'
  | 'skip'
  | 'restart-now'
  | 'restart-when-idle'
  | 'cancel-wait'
  | 'close'
  | 'ok'
  | 'receipt-close'

/**
 * What a check found version-wise, as main's update flow took it
 * (`FoundOutcome` in `desktop/src/lib/updates.ts`): `offered` on the map now,
 * `waiting` for the working sessions to finish before it restarts into it,
 * `downloading` by itself, `installs-on-quit` (downloaded, its prompt ended),
 * `held` behind a downloaded version waiting for its restart, `skipped`, or
 * `none` while restarting.
 */
export type FoundOutcome = 'offered' | 'waiting' | 'downloading' | 'installs-on-quit' | 'held' | 'skipped' | 'none'

/** What a Check now found; `unsupported` in a build that does not update itself. */
export type UpdateCheckAnswer =
  | { kind: 'up-to-date' }
  | { kind: 'found'; version: string; outcome: FoundOutcome }
  | { kind: 'error' }
  | { kind: 'unsupported' }

/** The update half of the bridge, all four or nothing (`updateBridge`). */
export type UpdateBridge = {
  onUpdateState: (cb: (state: UpdateState) => void) => void
  getUpdateState: () => Promise<UpdateState>
  updateAction: (action: UpdateAction) => void
  checkForUpdates: () => Promise<UpdateCheckAnswer>
}

/**
 * One keymap command as the desktop menu lists it (`menuCommands` in
 * `keymap.ts` builds the list; `desktop/src/lib/appMenu.ts` has the same type
 * and validates it). `accelerator` is in Electron's syntax;
 * `registerAccelerator` is the command's `whileTyping`.
 */
export type MenuCommand = {
  id: string
  label: string
  accelerator: string
  menu: 'File' | 'Session' | 'View' | 'Window'
  order: number
  registerAccelerator: boolean
}

/**
 * The subagent panel's state in a detached window, as main needs it to size
 * the window: how much room the panel wants, and how wide the window must be
 * to hold both panels at their minimums without growing.
 */
export type SubagentPanelState =
  | { open: true; widthPx: number; pairMinPx: number }
  | { open: false }

/** Main's answer: the width the window will have once its resize lands. */
export type SubagentPanelAnswer = { widthPx: number }

function bridge(): DesktopBridge | undefined {
  return (window as { orbitalDesktop?: DesktopBridge }).orbitalDesktop
}

/**
 * Whether this page runs inside the desktop app. The detach control asks
 * this: focusing and closing a window are things only Electron does reliably,
 * so a browser gets no control at all rather than one that opens a tab it
 * cannot bring back (spec: 2026-09-23-detached-session-windows-design).
 */
export function hasDesktopBridge(): boolean {
  return bridge() !== undefined
}

/**
 * Whether this window is shown — not hidden by its close button, not
 * minimised — as the desktop app says. A browser tab, or a desktop app older
 * than the signal, counts as shown: its page goes away when it closes.
 */
export function isWindowShown(): boolean {
  return bridge()?.isWindowShown?.() ?? true
}

/** Follows `isWindowShown`; returns the unsubscribe. A no-op outside the desktop app. */
export function onWindowShownChanged(cb: (shown: boolean) => void): () => void {
  return bridge()?.onWindowShownChanged?.(cb) ?? (() => {})
}

/**
 * The absolute path of a dropped file, when the desktop app can tell — the
 * composer then sends the path and uploads nothing (spec:
 * 2026-10-01-file-attachments-design). Null in a browser, and for a file with
 * no path behind it.
 */
export function desktopPathFor(file: File): string | null {
  try {
    return bridge()?.pathForFile?.(file) || null
  } catch {
    return null
  }
}

/**
 * Whether a dropped or pasted file lies where the server cannot reach it: on
 * Windows the server runs in WSL, and a Windows path that is on no lettered
 * drive (a network share) has no Linux path (spec
 * 2026-12-12-windows-and-linux-desktop-design § Files and folders on Windows).
 * The shell answers; a file with no path at all — dragged out of a mail,
 * pasted from the clipboard — is not one, and is uploaded as on the Mac. A
 * shell without the question finds nothing unreachable.
 */
export function desktopPathUnreachable(file: File): boolean {
  try {
    return bridge()?.isPathUnreachable?.(file) === true
  } catch {
    return false
  }
}

/**
 * Whether Browse… can open the native folder picker: the desktop app only.
 * Under WSL too: main translates the paths at the boundary (spec
 * 2026-12-12-windows-and-linux-desktop-design § Files and folders on Windows).
 */
export function canChooseDirectory(): boolean {
  return typeof bridge()?.chooseDirectory === 'function'
}

/**
 * Tells main the Shortcut modifier, which it needs for the terminal's keys
 * and the Edit menu (spec 2026-12-12-windows-and-linux-desktop-design §
 * Shortcuts off the Mac). Off the Mac only; a no-op in the browser and in a
 * shell older than the setting.
 */
export function setDesktopShortcutModifier(mode: ShortcutModifier): void {
  if (platform() === 'darwin') return
  bridge()?.setShortcutModifier?.(mode)
}

/**
 * What Browse… came to: a folder, a cancel, or — under WSL — a folder the
 * server cannot reach (a network share, another distribution), which never
 * reaches the field as a Windows path.
 */
export type DirectoryPick = { kind: 'chosen'; path: string } | { kind: 'cancelled' } | { kind: 'unreachable' }

/** A shell's `chooseDirectoryResult` answer, read defensively; exported for its test. */
export function parseDirectoryPick(raw: unknown): DirectoryPick {
  if (typeof raw !== 'object' || raw === null) return { kind: 'cancelled' }
  const { kind, path } = raw as { kind?: unknown; path?: unknown }
  if (kind === 'chosen' && typeof path === 'string' && path) return { kind: 'chosen', path }
  if (kind === 'unreachable') return { kind: 'unreachable' }
  return { kind: 'cancelled' }
}

/**
 * The native folder picker, opened at `startPath` (what the field holds).
 * A shell older than `chooseDirectoryResult` answers a path or null, which
 * reads as chosen or cancelled.
 */
export async function pickDirectory(startPath: string): Promise<DirectoryPick> {
  const desktop = bridge()
  if (desktop?.chooseDirectoryResult) return parseDirectoryPick(await desktop.chooseDirectoryResult(startPath))
  const picked = await desktop?.chooseDirectory?.(startPath)
  return typeof picked === 'string' && picked ? { kind: 'chosen', path: picked } : { kind: 'cancelled' }
}

/** What Browse… says of a folder WSL cannot reach — the dropped file's refusal, for a folder. */
export const UNREACHABLE_FOLDER = "Sessions run in WSL, which can't reach this location. Choose a folder on a drive or in WSL."

/**
 * The main window's half of the bridge: notification clicks select, and the
 * detached list lands in the store. Called only for the main window — a
 * detached window never receives the list, which is what keeps its own
 * `select` from being redirected to focusing itself (spec:
 * 2026-09-23-detached-session-windows-design § The detached window).
 */
export function initDesktopBridge(handlers: {
  select: (id: string) => Promise<void>
  setDetached: (ids: string[]) => void
  setFullScreen: (fullScreen: boolean) => void
}): void {
  bridge()?.onSelectSession?.((id) => {
    void handlers.select(id)
  })
  bridge()?.onDetachedChanged?.((ids) => handlers.setDetached(ids))
  bridge()?.onFullScreenChanged?.((fullScreen) => handlers.setFullScreen(fullScreen))
}

/** A standing agent's notification was clicked (`standingNotice` in the shell). */
export function onDesktopOpenStandingAgent(cb: (id: string) => void): void {
  bridge()?.onOpenStandingAgent?.(cb)
}

/**
 * Shows or hides the main window's traffic lights: the collapsed sidebar has
 * no room for them (canvas `Feature - Main window chrome` 24b). A no-op in
 * the browser, and main ignores it from a detached window.
 */
export function setWindowButtonsVisible(visible: boolean): void {
  // Off the Mac the window has the system's frame and no traffic lights.
  if (platform() !== 'darwin') return
  bridge()?.setWindowButtonsVisible?.(visible)
}

/**
 * Tells main the colour theme's panel top (`#rrggbb`), which it paints behind
 * a window before the page loads (spec 2026-10-29-colour-tokens-design). A
 * no-op in the browser.
 */
export function setThemeBackground(colour: string): void {
  bridge()?.setThemeBackground?.(colour)
}

/**
 * Hands main the keymap's menu-worthy commands, which it builds the menu bar
 * from (spec: 2026-09-23-shortcuts-design § 5). Sent by the main window
 * only; main ignores a detached window's. A no-op in the browser.
 */
export function setMenuCommands(items: MenuCommand[]): void {
  bridge()?.setMenuCommands?.(items)
}

/**
 * A menu item picked, or its accelerator pressed, while this window had
 * focus: `cb` gets the command id. Every window listens, a detached one
 * included. Registers a listener for the page's lifetime, so it is called
 * once per page load. A no-op in the browser.
 */
export function onCommand(cb: (id: string) => void): void {
  bridge()?.onCommand?.(cb)
}

/**
 * Tells main whether a terminal in this window has focus. While it has, main
 * takes ⌘T, ⌘W and ⌘1–9 ahead of the menu and hands them back through
 * `onTerminalKey` (spec 2026-10-05-embedded-terminal-design § Keys). A no-op
 * in the browser.
 */
export function setTerminalFocused(focused: boolean): void {
  bridge()?.setTerminalFocused?.(focused)
}

/**
 * A terminal chord main caught for this window: `cb` gets its name
 * (`terminal/keys.ts`). Registers for the page's lifetime. Returns false in
 * the browser, where the terminal reads the keys itself.
 */
export function onTerminalKey(cb: (chord: string) => void): boolean {
  const listen = bridge()?.onTerminalKey
  if (!listen) return false
  listen(cb)
  return true
}

/** Opens the session in its own window, or focuses the one it already has. */
export function detachSession(id: string): void {
  bridge()?.detachSession?.(id)
}

/** Brings a detached session's window to the front. */
export function focusSession(id: string): void {
  bridge()?.focusSession?.(id)
}

/**
 * Loads an in-app page in the main window and brings it forward — how a
 * detached window opens its walkthrough without giving up its own panel
 * (spec: 2026-09-24-page-headers-design § "Walkthrough from a detached
 * window"). Main takes only a walkthrough path. A no-op in the browser.
 */
export function openInMainWindow(path: string): void {
  bridge()?.openInMainWindow?.(path)
}

/**
 * Tells main that this detached window's subagent panel opened or closed, so
 * the window grows to make room and shrinks back (spec:
 * 2026-09-23-detached-session-windows-design § The subagent panel in the
 * window). Resolves to the width the window will have once the resize lands
 * (spec: 2026-09-24-subagent-list-design § 4), or undefined in the browser.
 */
export async function setSubagentPanel(
  state: SubagentPanelState,
): Promise<SubagentPanelAnswer | undefined> {
  return bridge()?.setSubagentPanel?.(state)
}

/**
 * Tell the desktop app that settings were saved, so its notifier re-reads
 * them (spec 2026-09-21-settings-sections-design § 5). The main process
 * cannot see a PATCH — the settings table is not a WebSocket topic — and the
 * renderer is the only thing that writes one, so this is both exact and
 * nearly free. A no-op in the browser.
 */
export function notifyDesktopSettingsChanged(): void {
  bridge()?.notifySettingsChanged?.()
}

/**
 * Tells main which session the main window's panel shows, null for none: an
 * armed alert for that session stays quiet while the window has focus (spec
 * 2026-12-21-armed-alert-design § 6). A no-op in the browser.
 */
export function setDesktopOpenSession(id: string | null): void {
  bridge()?.setOpenSession?.(id)
}

/**
 * The system sounds Settings offers for the armed alert: the Mac's, by name.
 * Null where there is no list to pick from — off the Mac, in a browser, or a
 * shell older than the question.
 */
export async function alertSounds(): Promise<string[] | null> {
  const list = bridge()?.alertSounds
  if (!list || platform() !== 'darwin') return null
  try {
    const names = await list()
    return names.length > 0 ? names : null
  } catch {
    return null
  }
}

/** Plays one alert sound once; resolves when it has finished. */
export async function playAlertSound(name: string): Promise<boolean> {
  try {
    return (await bridge()?.playAlertSound?.(name)) === true
  } catch {
    return false
  }
}

/** What macOS said to the tip's Turn on (`desktop/src/lib/notificationPermission.ts`). */
export type NotificationPermissionAnswer = 'granted' | 'denied' | 'unknown'

/**
 * Asks macOS whether Orbital may notify, at the tip's Turn on (spec
 * 2026-10-08-notifications-off-by-default-design § 3). `unknown` when no
 * answer came, and in a browser, which delivers no notifications itself.
 */
export async function requestNotificationPermission(): Promise<NotificationPermissionAnswer> {
  try {
    const answer = await bridge()?.requestNotificationPermission?.()
    return answer === 'granted' || answer === 'denied' ? answer : 'unknown'
  } catch {
    return 'unknown'
  }
}

/** System Settings → Notifications, from the refused tip. A no-op in the browser. */
export function openNotificationSettings(): void {
  bridge()?.openNotificationSettings?.()
}

/** Whether the microphone refusal can offer System Settings: the Mac's desktop app (spec 2026-12-29-voice-dictation-design). */
export function canOpenMicrophoneSettings(): boolean {
  return typeof bridge()?.openMicrophoneSettings === 'function'
}

/** System Settings → Privacy & Security → Microphone, from the composer's refusal. A no-op elsewhere. */
export function openMicrophoneSettings(): void {
  bridge()?.openMicrophoneSettings?.()
}

/**
 * Whether Show in Finder can work here: the desktop app, in a build whose
 * preload carries it (spec 2026-10-26-media-viewer-context-menu-design).
 */
export function canShowInFolder(): boolean {
  return typeof bridge()?.showInFolder === 'function'
}

/** Reveals an absolute path in Finder; main ignores anything else. */
export function showInFolder(path: string): void {
  bridge()?.showInFolder?.(path)
}

/** An editor installed on this Mac that a folder can be opened in. */
export interface InstalledEditor {
  id: string
  name: string
}

/**
 * The editors installed on this Mac, for the where-row's Open in ‹editor›
 * (spec 2026-12-10-where-row-popup-and-menu-design). None in a browser or a
 * desktop app older than the question; a failed ask rejects, for the caller
 * to record.
 */
export async function installedEditors(): Promise<InstalledEditor[]> {
  const answer = await bridge()?.installedEditors?.()
  if (!Array.isArray(answer)) return []
  return answer.filter((e): e is InstalledEditor => typeof e?.id === 'string' && typeof e?.name === 'string')
}

/**
 * Opens an absolute folder in an installed editor: resolves once macOS took
 * it, rejects with what `open` said when it did not.
 */
export async function openInEditor(editor: string, path: string): Promise<void> {
  const answer = await bridge()?.openInEditor?.(editor, path)
  if (answer !== true) throw new Error(typeof answer === 'string' ? answer : 'The desktop app did not open it')
}

/**
 * Whether Settings → Labs → Browser bridge can open the extension's folder:
 * the desktop app, in a build that ships the extension.
 */
export function canShowBrowserExtension(): boolean {
  return typeof bridge()?.showBrowserExtension === 'function'
}

/** Reveals the bundled browser extension's folder in Finder, for Load unpacked. */
export function showBrowserExtension(): void {
  bridge()?.showBrowserExtension?.()
}

/** The bundled browser extension's folder, or null outside a desktop build that knows it. */
export async function browserExtensionPath(): Promise<string | null> {
  const ask = bridge()?.browserExtensionPath
  if (typeof ask !== 'function') return null
  try {
    const path = await ask()
    return typeof path === 'string' && path ? path : null
  } catch {
    return null
  }
}

/** The window's own edit commands, as their shortcuts run them (spec 2026-11-02-text-context-menu-design). */
export type EditCommand = 'cut' | 'copy' | 'paste' | 'selectAll'

/**
 * Whether the text context menu can work here: the desktop app, in a build
 * whose preload carries the edit commands. In a browser the browser's own
 * menu already does all of it.
 */
export function canEdit(): boolean {
  return typeof bridge()?.edit === 'function'
}

export function runEditCommand(command: EditCommand): void {
  bridge()?.edit?.(command)
}

/**
 * The desktop app's update bridge (canvas `Feature - App update`), or null
 * in a browser, on the phone, and in a build whose preload predates Check
 * now: the prompt and Settings › Updates exist only where all four are.
 */
export function updateBridge(): UpdateBridge | null {
  const b = bridge()
  if (!b?.onUpdateState || !b.getUpdateState || !b.updateAction || !b.checkForUpdates) return null
  return {
    onUpdateState: b.onUpdateState,
    getUpdateState: b.getUpdateState,
    updateAction: b.updateAction,
    checkForUpdates: b.checkForUpdates,
  }
}
