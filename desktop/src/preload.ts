import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { parseFullScreen } from './lib/mainWindow';
import { parseDesktopInfo, platformTraits } from './lib/platform';
import { parseDetachedIds } from './lib/sessionWindows';
import { parseUpdateCheckAnswer, parseUpdateView, type UpdateCheckAnswer, type UpdateView } from './lib/updates';

// Whether this window is shown, as main last said (`window-shown`): kept here
// from the first message on, so a page that asks late still knows.
let windowShown = true;
const windowShownListeners = new Set<(shown: boolean) => void>();
ipcRenderer.on('window-shown', (_e, shown) => {
  windowShown = shown !== false;
  for (const listener of windowShownListeners) listener(windowShown);
});

// Which platform this is and where its server runs (spec
// 2026-12-12-windows-and-linux-desktop-design § What the web app learns).
// Asked of main once, synchronously: this preload is sandboxed, and main is
// the one that knows the server host and the WSL distribution.
const info = parseDesktopInfo(ipcRenderer.sendSync('desktop-info'));

// The bridge the renderer sees. `select-session` is sent by main.ts when the
// user clicks a native notification; `web/src/lib/desktop.ts` is the other end,
// and turns it into an ordinary selection in the store.
contextBridge.exposeInMainWorld('orbitalDesktop', {
  platform: info.platform,
  serverHost: info.serverHost,
  ...(info.wslDistro ? { wslDistro: info.wslDistro } : {}),
  // A dropped file's own path, so the composer can hand the agent the file
  // where it lies instead of uploading a copy (spec:
  // 2026-10-01-file-attachments-design). Empty for a file with no path behind
  // it — pasted from the clipboard, dragged out of a mail. Under WSL the
  // Windows path is translated to the one the server reaches, and is empty
  // when it cannot be (a network share).
  pathForFile(file: File): string {
    const path = webUtils.getPathForFile(file);
    if (info.serverHost !== 'wsl' || path === '') return path;
    const translated: unknown = ipcRenderer.sendSync('wsl-path-from-windows', path);
    return typeof translated === 'string' ? translated : '';
  },
  // Whether `pathForFile` came back empty because the file has a Windows path
  // the server in WSL cannot reach (a network share), rather than no path at
  // all. False everywhere but under WSL.
  isPathUnreachable(file: File): boolean {
    if (info.serverHost !== 'wsl') return false;
    const path = webUtils.getPathForFile(file);
    if (path === '') return false;
    return ipcRenderer.sendSync('wsl-path-from-windows', path) === '';
  },
  // Settings → Shortcuts → Shortcut modifier, off the Mac: main's menu and
  // terminal keys follow it. Main validates the value.
  setShortcutModifier(mode: 'alt' | 'ctrl') {
    ipcRenderer.send('set-shortcut-modifier', mode);
  },
  // The New session dialog's Browse…: main opens the native folder picker at
  // the path already typed, and resolves to the chosen directory or null.
  chooseDirectory(startPath: string): Promise<unknown> {
    return ipcRenderer.invoke('choose-directory', startPath);
  },
  // The same picker, saying what it came to: `{ kind: 'chosen', path }`,
  // `{ kind: 'cancelled' }`, or `{ kind: 'unreachable' }` for a folder the
  // server in WSL cannot reach (a network share, another distribution).
  chooseDirectoryResult(startPath: string): Promise<unknown> {
    return ipcRenderer.invoke('choose-directory-result', startPath);
  },
  onSelectSession(cb: (id: string) => void) {
    ipcRenderer.on('select-session', (_e, id) => cb(String(id)));
  },
  /** A standing agent's notification was clicked. */
  onOpenStandingAgent(cb: (id: string) => void) {
    ipcRenderer.on('open-standing-agent', (_e, id) => cb(String(id)));
  },
  // The renderer is the only thing that writes settings, so it is also the
  // only thing that can tell main.ts the notification rows moved. Carries no
  // payload: main re-reads `GET /api/settings` rather than trust a message
  // (spec 2026-09-21-settings-sections-design § 5).
  notifySettingsChanged() {
    ipcRenderer.send('settings-changed');
  },
  // The armed alert (spec 2026-12-21-armed-alert-design): the main window
  // says which session its panel shows, so a ring for it stays quiet while
  // the window has focus; Settings lists the system sounds and plays one.
  // Main validates every value; Play resolves once the sound has finished.
  setOpenSession(id: string | null) {
    ipcRenderer.send('open-session', id);
  },
  async alertSounds(): Promise<string[]> {
    const answer: unknown = await ipcRenderer.invoke('alert-sounds');
    return Array.isArray(answer) ? answer.filter((name): name is string => typeof name === 'string') : [];
  },
  async playAlertSound(name: string): Promise<boolean> {
    return (await ipcRenderer.invoke('play-alert-sound', name)) === true;
  },
  // The notifications tip's Turn on asks macOS here, and its refusal's one
  // way out opens System Settings (spec
  // 2026-10-08-notifications-off-by-default-design § 3). The answer is
  // 'granted', 'denied' or 'unknown' (`lib/notificationPermission`).
  requestNotificationPermission(): Promise<unknown> {
    return ipcRenderer.invoke('request-notification-permission');
  },
  openNotificationSettings() {
    ipcRenderer.send('open-notification-settings');
  },
  // Dictation's refused microphone: System Settings → Microphone (spec
  // 2026-12-29-voice-dictation-design → Errors). Exposed only where the
  // platform has such a page (`microphoneSettingsUrl`), so the web app offers
  // the link nowhere else.
  ...(platformTraits(info.platform).microphoneSettingsUrl
    ? {
        openMicrophoneSettings() {
          ipcRenderer.send('open-microphone-settings');
        },
      }
    : {}),
  // The media viewer's Show in Finder (spec
  // 2026-10-26-media-viewer-context-menu-design). Main takes an absolute path
  // only.
  showInFolder(path: string) {
    ipcRenderer.send('show-in-folder', path);
  },
  // The where-row's Open in ‹editor› (spec
  // 2026-12-10-where-row-popup-and-menu-design): the editors installed here,
  // and a folder opened in one. Resolves true, or why it was not opened.
  installedEditors(): Promise<unknown> {
    return ipcRenderer.invoke('installed-editors');
  },
  openInEditor(editor: string, path: string): Promise<unknown> {
    return ipcRenderer.invoke('open-in-editor', { editor, path });
  },
  // Settings → Labs → Browser bridge (spec 2026-11-05-browser-bridge-design
  // § Installing it): main opens the bundled extension's folder.
  showBrowserExtension() {
    ipcRenderer.send('show-browser-extension');
  },
  // Whether this window is shown — not hidden by its close button, not
  // minimised — and when that changes: the browser bridge hands its events
  // only to a shown window. The returned function stops listening.
  isWindowShown(): boolean {
    return windowShown;
  },
  onWindowShownChanged(cb: (shown: boolean) => void): () => void {
    windowShownListeners.add(cb);
    return () => {
      windowShownListeners.delete(cb);
    };
  },
  /** The bundled extension's folder, which Settings names. */
  browserExtensionPath(): Promise<string | null> {
    return ipcRenderer.invoke('browser-extension-path');
  },
  // The text context menu's Cut, Copy, Paste and Select All (spec
  // 2026-11-02-text-context-menu-design): main runs the window's own edit
  // command, the one the shortcut runs.
  edit(command: string) {
    ipcRenderer.send('edit-command', command);
  },
  // Detached session windows: main owns the list and is the only thing that
  // can bring a window forward, so the renderer asks rather than acts
  // (spec: 2026-09-23-detached-session-windows-design). Only the main window
  // ever hears `detached-changed`.
  detachSession(id: string) {
    ipcRenderer.send('detach-session', id);
  },
  focusSession(id: string) {
    ipcRenderer.send('focus-session', id);
  },
  onDetachedChanged(cb: (ids: string[]) => void) {
    ipcRenderer.on('detached-changed', (_e, ids) => cb(parseDetachedIds(ids)));
  },
  // A detached window's walkthrough control: main loads the page in the main
  // window and brings it forward (spec: 2026-09-24-page-headers-design). Main
  // lets only a walkthrough path through.
  openInMainWindow(path: string) {
    ipcRenderer.send('open-in-main-window', path);
  },
  // A detached window's subagent panel opened or closed: main grows the
  // window to make room, and shrinks it back (spec:
  // 2026-09-23-detached-session-windows-design § The subagent panel in the
  // window). Main validates the payload; the main window's is ignored. The
  // promise resolves to `{ widthPx }`, the window's width once the resize
  // lands, or undefined when main did not take the message.
  setSubagentPanel(state: unknown): Promise<unknown> {
    return ipcRenderer.invoke('session-window-subagent', state);
  },
  // The main window's chrome (spec: 2026-09-24-main-window-chrome-design):
  // the sidebar hides the traffic lights while it is collapsed, and main says
  // when the window enters or leaves full screen, where the drag band goes.
  // Main heeds the first only from the main window and sends the second only
  // to it.
  setWindowButtonsVisible(visible: boolean) {
    ipcRenderer.send('set-window-buttons-visible', visible);
  },
  // The colour theme's panel top, which main paints behind a window before
  // its page loads (spec 2026-10-29-colour-tokens-design).
  setThemeBackground(colour: string) {
    ipcRenderer.send('theme-background', colour);
  },
  onFullScreenChanged(cb: (fullScreen: boolean) => void) {
    ipcRenderer.on('full-screen-changed', (_e, fullScreen) => cb(parseFullScreen(fullScreen)));
  },
  // The keymap's menu (spec: 2026-09-23-shortcuts-design § 5): the main
  // window sends its menu-worthy commands once, and main rebuilds the menu
  // bar from them after validating the list; a detached window's list is
  // ignored. A menu item then comes back as `command` to whichever window
  // has focus, detached ones included, which runs it through its dispatcher.
  setMenuCommands(items: unknown) {
    ipcRenderer.send('set-menu-commands', items);
  },
  onCommand(cb: (id: string) => void) {
    ipcRenderer.on('command', (_e, id) => cb(String(id)));
  },
  // The terminal (spec 2026-10-05-embedded-terminal-design § Keys): the
  // renderer says when a terminal in this window gains or loses focus, and
  // while it has it main takes ⌘T, ⌘W and ⌘1–9 ahead of the menu and sends
  // them back here as a chord name, which the renderer validates.
  setTerminalFocused(focused: boolean) {
    ipcRenderer.send('terminal-focus', focused === true);
  },
  onTerminalKey(cb: (chord: string) => void) {
    ipcRenderer.on('terminal-key', (_e, chord) => cb(String(chord)));
  },
  // An update, from found to the restart into it (spec
  // 2026-10-08-builds-for-testers-design § The desktop app updates itself):
  // main pushes the state on every change and answers it on load, so a reload
  // keeps the prompt; the prompt's buttons go back as actions, which main
  // validates (`lib/updates`). Check now asks main for a check and resolves
  // to what it found.
  onUpdateState(cb: (state: UpdateView) => void) {
    ipcRenderer.on('update-state', (_e, state) => cb(parseUpdateView(state)));
  },
  async getUpdateState(): Promise<UpdateView> {
    return parseUpdateView(await ipcRenderer.invoke('get-update-state'));
  },
  updateAction(action: unknown) {
    ipcRenderer.send('update-action', action);
  },
  async checkForUpdates(): Promise<UpdateCheckAnswer> {
    return parseUpdateCheckAnswer(await ipcRenderer.invoke('check-for-updates'));
  },
});
