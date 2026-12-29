/**
 * Every answer the shell gives differently per platform, as data (spec
 * 2026-12-12-windows-and-linux-desktop-design § What the shell does
 * differently off the Mac). `main.ts` reads these traits and never branches
 * on `process.platform` itself.
 *
 * Nothing here may import electron or a Node built-in: the preload, which is
 * sandboxed, imports `parseDesktopInfo` from here.
 */
import { NOTIFICATION_SETTINGS_URL } from './notificationPermission';

export type DesktopPlatform = 'darwin' | 'win32' | 'linux';

/** Where the server comes from (`lib/serverHost`): bundled in the app, the `orbital` package, or that package inside WSL. */
export type ServerHost = 'bundled' | 'package' | 'wsl';

/** The setting off the Mac (ADR alt-stands-in-for-cmd-off-the-mac). */
export type ShortcutModifier = 'alt' | 'ctrl';

/** Orbital's modifier as main applies it: ⌘ on the Mac, the setting elsewhere. */
export type ShortcutMode = 'meta' | ShortcutModifier;

export interface PlatformTraits {
  platform: DesktopPlatform;
  serverHost: ServerHost;
  /** `hidden-inset`: no title bar, traffic lights placed by Orbital. `system`: the system's frame. */
  frame: 'hidden-inset' | 'system';
  /** The window-button calls (`setWindowButtonVisibility`/`Position`) exist only with traffic lights. */
  windowButtons: boolean;
  /** `hidden`: `setMenuBarVisibility(false)`, never auto-hide — a bare Alt must not open it. */
  menuBar: 'system' | 'hidden';
  /** `appMenu`, `services`, `hide`, `front`, `zoom` and their kin. */
  macMenuRoles: boolean;
  /** The tray image in the app's resources (or `build/` unpackaged). */
  trayIcon: string;
  /** A click on the tray icon brings the window back (the Mac opens the menu instead). */
  trayClickShows: boolean;
  /** A window icon from the app's resources; null where the system takes it from the bundle or the exe. */
  windowIcon: string | null;
  /**
   * How long `move`/`resize` must settle before a frame is remembered; null
   * where `moved`/`resized` exist and fire once, when the window has settled.
   */
  frameSettleMs: number | null;
  /** Electron's single-instance lock, a second launch showing the first one's window. */
  singleInstance: boolean;
  /** The notifications tip asks the system by showing one quiet notification. */
  notificationProbe: boolean;
  /** Where the refused tip's one way out goes; null where there is no such page. */
  notificationSettingsUrl: string | null;
  /** Where dictation's refused microphone points (spec 2026-12-29-voice-dictation-design); null where dictation does not run. */
  microphoneSettingsUrl: string | null;
  /** Windows ties notifications to the shortcut the installer made, by this id. */
  appUserModelId: string | null;
  /** How the app updates itself: Squirrel.Mac, electron-updater's NSIS, or not at all. */
  updates: 'squirrel-mac' | 'nsis' | 'none';
  /** The feed is signed with the app's key (`lib/updateSignature`), and nothing is downloaded unverified. */
  signedUpdateFeed: boolean;
  /** Named in "Only a released build checks … for new versions"; null where the feed has no name a user knows. */
  updateSource: string | null;
  /** How dialogs name the machine. */
  machineName: string;
  /** The shortcut modifier before the renderer has said one. */
  defaultShortcutMode: ShortcutMode;
  /** How an armed alert sounds (spec 2026-12-21-armed-alert-design § 8). */
  alertSound: AlertSound;
  /**
   * The where-row's Open in ‹editor›: an editor is found by its URL scheme and
   * opened by bundle id with `open -b`, which exists only on the Mac. Off the
   * Mac no editor is offered (under WSL the folder is a Linux path the
   * Windows editor could not open as it is).
   */
  openInEditor: boolean;
}

/**
 * How an armed alert makes its sound. `system-sounds`: Orbital plays one of
 * the system's own sound files by name (`player` with the file as its only
 * argument, never through a shell) and the notification itself stays silent;
 * the user picks the sound in Settings. `notification`: the notification is
 * shown with sound, which is the system's default notification sound, and
 * there is nothing to pick.
 */
export type AlertSound =
  | { kind: 'system-sounds'; dir: string; ext: string; player: string; fallback: string }
  | { kind: 'notification' };

/** The Mac's system sounds and the player that ships with macOS. */
export const MAC_ALERT_SOUND: AlertSound = {
  kind: 'system-sounds',
  dir: '/System/Library/Sounds',
  ext: '.aiff',
  player: '/usr/bin/afplay',
  // Canvas `Feature - Armed alert` 81i's picker opens on it.
  fallback: 'Glass',
};

/** How long a drag or resize must pause before its frame counts as settled, off the Mac. */
export const FRAME_SETTLE_MS = 300;

/** The id the installer gives Orbital's shortcut (electron-builder's default: the `appId`). */
export const APP_USER_MODEL_ID = 'io.slothworks.orbital';

/** Electron reports other Unixes too; they get the Linux answers. */
export function desktopPlatform(platform: string): DesktopPlatform {
  return platform === 'darwin' || platform === 'win32' ? platform : 'linux';
}

/** System Settings → Privacy & Security → Microphone. */
const MICROPHONE_SETTINGS_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone';

const MAC: PlatformTraits = {
  platform: 'darwin',
  serverHost: 'bundled',
  frame: 'hidden-inset',
  windowButtons: true,
  menuBar: 'system',
  macMenuRoles: true,
  trayIcon: 'trayTemplate.png',
  trayClickShows: false,
  windowIcon: null,
  frameSettleMs: null,
  singleInstance: false,
  notificationProbe: true,
  notificationSettingsUrl: NOTIFICATION_SETTINGS_URL,
  microphoneSettingsUrl: MICROPHONE_SETTINGS_URL,
  appUserModelId: null,
  updates: 'squirrel-mac',
  signedUpdateFeed: false,
  updateSource: 'GitHub',
  machineName: 'this Mac',
  defaultShortcutMode: 'meta',
  alertSound: MAC_ALERT_SOUND,
  openInEditor: true,
};

const OFF_MAC = {
  frame: 'system',
  windowButtons: false,
  menuBar: 'hidden',
  macMenuRoles: false,
  trayClickShows: true,
  frameSettleMs: FRAME_SETTLE_MS,
  singleInstance: true,
  notificationProbe: false,
  defaultShortcutMode: 'alt',
  // The system's default notification sound: no list of sounds to pick from.
  alertSound: { kind: 'notification' },
  openInEditor: false,
} as const;

const WINDOWS: PlatformTraits = {
  ...OFF_MAC,
  platform: 'win32',
  serverHost: 'wsl',
  trayIcon: 'tray.ico',
  windowIcon: null,
  notificationSettingsUrl: 'ms-settings:notifications',
  microphoneSettingsUrl: null,
  appUserModelId: APP_USER_MODEL_ID,
  updates: 'nsis',
  signedUpdateFeed: true,
  updateSource: null,
  machineName: 'this PC',
};

const LINUX: PlatformTraits = {
  ...OFF_MAC,
  platform: 'linux',
  serverHost: 'package',
  trayIcon: 'tray.png',
  windowIcon: 'icon.png',
  notificationSettingsUrl: null,
  microphoneSettingsUrl: null,
  appUserModelId: null,
  // The packages update with the system's own updates (apt).
  updates: 'none',
  signedUpdateFeed: false,
  updateSource: null,
  machineName: 'this computer',
};

export function platformTraits(platform: string): PlatformTraits {
  switch (desktopPlatform(platform)) {
    case 'darwin':
      return MAC;
    case 'win32':
      return WINDOWS;
    case 'linux':
      return LINUX;
  }
}

/**
 * `set-shortcut-modifier` as main reads it. Anything but the two names is
 * dropped: a malformed message must not take the modifier away.
 */
export function parseShortcutModifier(payload: unknown): ShortcutModifier | null {
  return payload === 'alt' || payload === 'ctrl' ? payload : null;
}

/** The mode main applies: the Mac keeps ⌘ whatever a renderer sends. */
export function shortcutMode(traits: PlatformTraits, setting: ShortcutModifier | null): ShortcutMode {
  if (traits.defaultShortcutMode === 'meta') return 'meta';
  return setting ?? traits.defaultShortcutMode;
}

/** What the preload hands the web app as plain values on `window.orbitalDesktop`. */
export type DesktopInfo = {
  platform: DesktopPlatform;
  serverHost: ServerHost;
  wslDistro?: string;
};

const HOSTS: readonly ServerHost[] = ['bundled', 'package', 'wsl'];

/**
 * `desktop-info` as the preload reads it. A malformed answer reads as the
 * Mac: that is the build every web feature already works against.
 */
export function parseDesktopInfo(raw: unknown): DesktopInfo {
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const platform = r.platform === 'win32' || r.platform === 'linux' ? r.platform : 'darwin';
  const serverHost = HOSTS.includes(r.serverHost as ServerHost) ? (r.serverHost as ServerHost) : 'bundled';
  const info: DesktopInfo = { platform, serverHost };
  if (typeof r.wslDistro === 'string' && r.wslDistro !== '') info.wslDistro = r.wslDistro;
  return info;
}
