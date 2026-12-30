/**
 * How the Claude Code this server runs was installed, read off the resolved
 * path of its binary (spec 2026-12-29-claude-code-update-notice-design § The
 * command). That decides two things: the command that updates it, and which
 * release channel its newest version is read from — a stable install told
 * about a `latest` release would be given a command that installs nothing.
 */

export type InstallKind = 'brew' | 'native' | 'npm' | 'unknown';

/** Claude Code's two release channels; npm publishes a dist-tag of the same name for each. */
export type ReleaseChannel = 'latest' | 'stable';

export interface ClaudeInstall {
  kind: InstallKind;
  /** One line for the user's shell; null when Orbital cannot tell how it was installed. */
  command: string | null;
  channel: ReleaseChannel;
}

/** The two casks Homebrew ships, by the channel each follows. */
const BREW_CASKS: Record<string, ReleaseChannel> = {
  'claude-code': 'stable',
  'claude-code@latest': 'latest',
};

export const NPM_PACKAGE = '@anthropic-ai/claude-code';
export const NPM_UPDATE_COMMAND = `npm install -g ${NPM_PACKAGE}@latest`;
export const NATIVE_UPDATE_COMMAND = 'claude update';

const UNKNOWN: ClaudeInstall = { kind: 'unknown', command: null, channel: 'latest' };

/**
 * `realPath` is the binary with every symlink resolved, `/`-separated (the
 * server runs on macOS and Linux only; on Windows it is inside WSL).
 * `nativeChannel` is the native installer's own setting, which no path shows.
 *
 * The cask name is matched against the two known ones and never copied from
 * the path: the command ends up on the user's clipboard.
 */
export function classifyInstall(realPath: string, nativeChannel: ReleaseChannel = 'latest'): ClaudeInstall {
  const cask = /\/Caskroom\/([^/]+)\//.exec(realPath)?.[1];
  if (cask !== undefined) {
    const channel = Object.hasOwn(BREW_CASKS, cask) ? BREW_CASKS[cask] : undefined;
    return channel ? { kind: 'brew', command: `brew upgrade --cask ${cask}`, channel } : UNKNOWN;
  }
  if (realPath.includes(`/node_modules/${NPM_PACKAGE}/`)) {
    return { kind: 'npm', command: NPM_UPDATE_COMMAND, channel: 'latest' };
  }
  // The native installer's launcher is a symlink into `<data>/claude/versions/<version>`.
  if (/\/claude\/versions\/[^/]+$/.test(realPath)) {
    return { kind: 'native', command: NATIVE_UPDATE_COMMAND, channel: nativeChannel };
  }
  return UNKNOWN;
}

/**
 * The native installer's channel out of a Claude Code `settings.json`:
 * `autoUpdatesChannel`, `latest` unless it says `stable`. Anything
 * unreadable is the default.
 */
export function nativeChannelFrom(settingsJson: string | null): ReleaseChannel {
  if (!settingsJson) return 'latest';
  try {
    const parsed = JSON.parse(settingsJson) as { autoUpdatesChannel?: unknown } | null;
    return parsed?.autoUpdatesChannel === 'stable' ? 'stable' : 'latest';
  } catch {
    return 'latest';
  }
}

/** `2.1.358` → `[2, 1, 358]`; a pre-release or anything else is null and never offered. */
export function parseVersion(version: string): [number, number, number] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Whether `candidate` is a later release than `installed`; false when either cannot be read. */
export function isNewerVersion(candidate: string, installed: string): boolean {
  const a = parseVersion(candidate);
  const b = parseVersion(installed);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

/**
 * The npm registry's dist-tags of the package, as `{ latest, stable, … }`.
 * Only tags whose value reads as a release are kept, so nothing else from
 * the answer can reach a setting or the screen.
 */
export function parseDistTags(body: unknown): Partial<Record<ReleaseChannel, string>> {
  const out: Partial<Record<ReleaseChannel, string>> = {};
  if (typeof body !== 'object' || body === null) return out;
  for (const channel of ['latest', 'stable'] as const) {
    const value = (body as Record<string, unknown>)[channel];
    if (typeof value === 'string' && parseVersion(value)) out[channel] = value.trim();
  }
  return out;
}
