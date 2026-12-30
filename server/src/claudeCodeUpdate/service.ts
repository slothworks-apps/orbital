/**
 * Notices that a newer Claude Code is out (spec
 * 2026-12-29-claude-code-update-notice-design). Orbital tells; the user
 * updates. Everything the windows show is written to settings and published
 * on the settings topic, so the map's message and the Settings row follow
 * without a route of their own.
 *
 * Two clocks. The registry is asked at start and every `CHECK_MS`. The
 * binary on disk is looked at every `WATCH_MS` — its resolved path and
 * modification time, nothing spawned — and asked for its version only when
 * that changed, so an update made while the message shows is seen within
 * moments, and the Settings line stops showing the version from boot.
 */
import { readFile, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  NPM_PACKAGE, classifyInstall, isNewerVersion, nativeChannelFrom, parseDistTags, type ClaudeInstall, type ReleaseChannel,
} from './install.js';

/** The version of the CLI this server spawns; absent when it cannot be read. */
export const VERSION_KEY = 'claude_code_version';
/** The newer release of this install's channel, or empty when there is none. */
export const NEWER_KEY = 'claude_code_newer';
/** The command that updates this install, or empty when Orbital cannot tell. */
export const COMMAND_KEY = 'claude_code_update_command';
/** How it was installed: an `InstallKind`. */
export const INSTALL_KEY = 'claude_code_install';
/** When the registry last answered, in ms. */
export const CHECKED_AT_KEY = 'claude_code_checked_at';
/** `true` while the last check did not get an answer. */
export const CHECK_FAILED_KEY = 'claude_code_check_failed';

/** How often the registry is asked, after the check at start. */
export const CHECK_MS = 3 * 60 * 60_000;
/** How often the binary on disk is looked at. */
export const WATCH_MS = 30_000;
/** How long the registry may take to answer. */
export const REGISTRY_TIMEOUT_MS = 15_000;

/** The public registry's dist-tags of the package: a few hundred bytes, and nothing about who asks. */
export const DIST_TAGS_URL = `https://registry.npmjs.org/-/package/${NPM_PACKAGE}/dist-tags`;

/** What identifies the binary on disk without running it. */
export interface BinaryStamp {
  realPath: string;
  mtimeMs: number;
}

export interface ClaudeCodeUpdateDeps {
  /** The CLI this server spawns. */
  cliPath: string;
  settings: { get: (key: string) => string; set: (key: string, value: string) => void };
  /** Tells this device's windows which settings changed. */
  publish: (changed: Record<string, string>) => void;
  /** `claude --version`, parsed; null when it cannot be read. */
  readVersion: (cliPath: string) => Promise<string | null>;
  /** The default Claude directory, whose `settings.json` names the native installer's channel. */
  claudeDir: () => string | null;
  /** The installed version changed: what else depends on it (the model catalog) reads again. */
  onInstalledChanged?: () => void;
  fetchDistTags?: () => Promise<unknown>;
  stampOf?: (cliPath: string) => Promise<BinaryStamp | null>;
  readSettingsJson?: (path: string) => Promise<string | null>;
  now?: () => number;
  checkMs?: number;
  watchMs?: number;
}

async function fetchDistTags(): Promise<unknown> {
  const res = await fetch(DIST_TAGS_URL, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(REGISTRY_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`registry answered ${res.status}`);
  return res.json();
}

async function stampOf(cliPath: string): Promise<BinaryStamp | null> {
  try {
    const realPath = await realpath(cliPath);
    return { realPath, mtimeMs: (await stat(realPath)).mtimeMs };
  } catch {
    return null;
  }
}

async function readSettingsJson(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return null;
  }
}

export class ClaudeCodeUpdateService {
  private checkTimer: ReturnType<typeof setInterval> | null = null;
  private watchTimer: ReturnType<typeof setInterval> | null = null;
  private stamp: BinaryStamp | null = null;
  private install: ClaudeInstall | null = null;
  /** What the registry last said, kept so a changed install is compared without asking again. */
  private tags: Partial<Record<ReleaseChannel, string>> = {};
  private running: Promise<void> = Promise.resolve();

  constructor(private readonly deps: ClaudeCodeUpdateDeps) {}

  /** The check at start, then both clocks. Never rejects. */
  start(): void {
    void this.enqueue(async () => {
      await this.readInstalled();
      await this.check();
    });
    this.checkTimer = setInterval(() => void this.enqueue(() => this.check()), this.deps.checkMs ?? CHECK_MS);
    this.watchTimer = setInterval(() => void this.enqueue(() => this.watch()), this.deps.watchMs ?? WATCH_MS);
    this.checkTimer.unref?.();
    this.watchTimer.unref?.();
  }

  stop(): void {
    if (this.checkTimer) clearInterval(this.checkTimer);
    if (this.watchTimer) clearInterval(this.watchTimer);
    this.checkTimer = null;
    this.watchTimer = null;
  }

  /** One step at a time, so a check and a look at the disk never write over each other. */
  private enqueue(step: () => Promise<void>): Promise<void> {
    this.running = this.running.then(step).catch((err) => {
      console.warn('orbital: claude code update check failed:', err);
    });
    return this.running;
  }

  /** For tests: resolves when everything queued so far has run. */
  idle(): Promise<void> {
    return this.running;
  }

  /** Asks the registry. No answer keeps what is stored and marks the check failed. */
  async check(): Promise<void> {
    let tags: Partial<Record<ReleaseChannel, string>>;
    try {
      tags = parseDistTags(await (this.deps.fetchDistTags ?? fetchDistTags)());
      if (!tags.latest) throw new Error('no latest tag in the answer');
    } catch {
      this.write({ [CHECK_FAILED_KEY]: 'true' });
      return;
    }
    this.tags = tags;
    // The native installer's channel is a setting the user may have changed since the last look.
    await this.readInstall();
    this.write({
      ...this.verdict(),
      [CHECKED_AT_KEY]: String((this.deps.now ?? Date.now)()),
      [CHECK_FAILED_KEY]: '',
    });
  }

  /** Looks at the binary; reads its version again only when it is a different file. */
  async watch(): Promise<void> {
    const stamp = await (this.deps.stampOf ?? stampOf)(this.deps.cliPath);
    if (!stamp) return;
    if (this.stamp && stamp.realPath === this.stamp.realPath && stamp.mtimeMs === this.stamp.mtimeMs) return;
    await this.readInstalled(stamp);
  }

  private async readInstalled(known?: BinaryStamp): Promise<void> {
    const stamp = known ?? (await (this.deps.stampOf ?? stampOf)(this.deps.cliPath));
    const version = await this.deps.readVersion(this.deps.cliPath);
    // Mid-update the binary may not run yet: keep the old stamp and look again next time.
    if (!version) return;
    this.stamp = stamp;
    const before = this.deps.settings.get(VERSION_KEY);
    await this.readInstall();
    this.write({ [VERSION_KEY]: version, ...this.verdict(version) });
    if (before && before !== version) this.deps.onInstalledChanged?.();
  }

  private async readInstall(): Promise<void> {
    const dir = this.deps.claudeDir();
    const json = dir ? await (this.deps.readSettingsJson ?? readSettingsJson)(join(dir, 'settings.json')) : null;
    const realPath = this.stamp?.realPath ?? (await (this.deps.stampOf ?? stampOf)(this.deps.cliPath))?.realPath;
    this.install = classifyInstall(realPath ?? this.deps.cliPath, nativeChannelFrom(json));
  }

  /** What the windows show about the install and whether its channel has something newer. */
  private verdict(installed: string = this.deps.settings.get(VERSION_KEY)): Record<string, string> {
    const install = this.install;
    if (!install) return {};
    const out: Record<string, string> = { [INSTALL_KEY]: install.kind, [COMMAND_KEY]: install.command ?? '' };
    // Before the registry has answered once in this run, what an earlier run
    // stored stands — unless the installed version has caught up with it.
    const known = this.tags[install.channel];
    if (known !== undefined) out[NEWER_KEY] = isNewerVersion(known, installed) ? known : '';
    else if (Object.keys(this.tags).length > 0) out[NEWER_KEY] = '';
    else if (!isNewerVersion(this.deps.settings.get(NEWER_KEY), installed)) out[NEWER_KEY] = '';
    return out;
  }

  /** Stores what changed and tells the windows about exactly that. */
  private write(values: Record<string, string>): void {
    const changed: Record<string, string> = {};
    for (const [key, value] of Object.entries(values)) {
      if (this.deps.settings.get(key) === value) continue;
      this.deps.settings.set(key, value);
      changed[key] = value;
    }
    if (Object.keys(changed).length > 0) this.deps.publish(changed);
  }
}

/** Empties what the check wrote, for a server that has nothing to compare (no CLI, or the SDK's own in development). */
export function clearClaudeCodeUpdate(settings: ClaudeCodeUpdateDeps['settings']): void {
  for (const key of [NEWER_KEY, COMMAND_KEY, INSTALL_KEY, CHECKED_AT_KEY, CHECK_FAILED_KEY]) {
    if (settings.get(key) !== '') settings.set(key, '');
  }
}
