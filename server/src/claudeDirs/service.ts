import { and, asc, eq, or } from 'drizzle-orm';
import { homedir } from 'node:os';
import { isAbsolute } from 'node:path';
import type { OrbitalDb } from '../db/database.js';
import { DEFAULT_PROVIDER } from '@orbital/shared/providers';
import { claudeDirs, sessions, settings as settingsTable } from '../db/schema.js';
import { resolveClaudeDir } from '../paths.js';
import {
  FIRST_CLAUDE_DIR_ID,
  UNOWNED_CLAUDE_DIR_ID,
  claudeDirEnv,
  cliDefaultDir,
  fsPathProbe,
  readAccount,
  readAccountEmail,
  type ClaudeAccount,
  validateClaudeDirPath,
  type ClaudeDirPathError,
  type PathProbe,
} from './paths.js';

import { DEFAULT_CLAUDE_DIR_KEY, RETIRED_CLAUDE_DIRECTORY_KEY, defaultProfileKey } from './keys.js';

export { DEFAULT_CLAUDE_DIR_KEY, LAST_CLAUDE_DIR_KEY, RETIRED_CLAUDE_DIRECTORY_KEY, defaultProfileKey, lastProfileKey, providerOfDefaultKey } from './keys.js';

/** The name the first directory of each provider is seeded with. */
export const FIRST_CLAUDE_DIR_NAME = 'Personal';

/** A configured directory as the server uses it. */
export interface ClaudeDir {
  id: number;
  name: string;
  /** The path in effect — `ORBITAL_CLAUDE_DIR` for row 1 when it is set. */
  path: string;
  /** Row 1's path comes from the environment, not from the row. */
  overriddenByEnv: boolean;
  /** The provider whose sessions run under it. Any but Claude's has no context here: everything a context runs is Claude's. */
  provider: string;
}

/** Whether Claude Code itself runs under the directory. */
export function isClaudes(dir: Pick<ClaudeDir, 'provider'>): boolean {
  return dir.provider === DEFAULT_PROVIDER;
}

/** One row of `GET /api/claude-dirs`. */
export interface ClaudeDirInfo extends ClaudeDir {
  /** Its provider's default. */
  isDefault: boolean;
  /** The directory is there on disk now. */
  exists: boolean;
  /** The login's e-mail as it is known without asking anybody, or null — never an error. */
  account: string | null;
}

/** What runs for one directory while it is configured; stopped when it is removed. */
export interface ClaudeDirContext {
  stop(): void;
}

export type ClaudeDirError = ClaudeDirPathError | 'name_required' | 'not_found' | 'last_directory';

export type ClaudeDirResult = { ok: true; dir: ClaudeDir } | { ok: false; error: ClaudeDirError };

/**
 * Seeds row 1 when the table is empty, from what the single-directory
 * server watched (the retired `claude_directory` setting, else `~/.claude`),
 * and drops the retired setting. At boot, not in the migration: a migration
 * cannot know the home directory (spec
 * 2026-10-04-multiple-claude-directories-design § 1).
 */
export function seedClaudeDirs(db: OrbitalDb, opts: { home?: string; now?: number } = {}): void {
  const home = opts.home ?? homedir();
  const any = db.select({ id: claudeDirs.id }).from(claudeDirs).limit(1).get();
  if (!any) {
    const stored = db.select({ value: settingsTable.value }).from(settingsTable)
      .where(eq(settingsTable.key, RETIRED_CLAUDE_DIRECTORY_KEY)).get()?.value;
    const resolved = resolveClaudeDir({ stored, home });
    db.insert(claudeDirs).values({
      id: FIRST_CLAUDE_DIR_ID,
      name: FIRST_CLAUDE_DIR_NAME,
      // A relative value never worked as a directory; it gives way to the default.
      path: isAbsolute(resolved) ? resolved : cliDefaultDir(home),
      createdAt: opts.now ?? Date.now(),
    }).run();
  }
  db.delete(settingsTable).where(eq(settingsTable.key, RETIRED_CLAUDE_DIRECTORY_KEY)).run();
}

/**
 * The configured Claude directories, and one running context per directory
 * (adr claude-directories-are-contexts-in-one-server). Adding a directory
 * starts its context at once; removing one stops it; changing a path is a
 * stop and a start. `startContext` is the server's: it builds the watcher,
 * the registry and the rest for one directory.
 */
export class ClaudeDirsService<C extends ClaudeDirContext = ClaudeDirContext> {
  private contexts = new Map<number, C>();
  private profiles = new Map<number, ClaudeDirContext>();
  private home: string;
  private probe: PathProbe;

  constructor(private deps: {
    db: OrbitalDb;
    settings: { get(key: string): string; set(key: string, value: string): void };
    /** Row 1's path at runtime: `buildServer({ claudeDir })`, else `ORBITAL_CLAUDE_DIR`. Blank is unset. */
    override?: string;
    startContext: (dir: ClaudeDir) => C;
    /** What runs for a profile of another provider while it is configured and the provider switched on. */
    startProfile?: (dir: ClaudeDir) => ClaudeDirContext;
    /** False for a provider that is switched off: its profiles are not there until it is on again. */
    offered?: (provider: string) => boolean;
    /** The account of another provider's profile, as last read from the provider; null when it never was. */
    accountOf?: (dir: ClaudeDir) => ClaudeAccount | null;
    /** A directory was removed or moved, and these of its sessions are hidden now. */
    onHidden?: (sessionIds: string[]) => void;
    /** The process environment each directory's env is built from. */
    baseEnv?: NodeJS.ProcessEnv;
    home?: string;
    probe?: PathProbe;
  }) {
    this.home = deps.home ?? homedir();
    this.probe = deps.probe ?? fsPathProbe;
  }

  /** Every configured directory, by id. */
  list(): ClaudeDir[] {
    return this.all().filter((dir) => this.offered(dir));
  }

  get(id: number): ClaudeDir | undefined {
    const row = this.deps.db.select().from(claudeDirs).where(eq(claudeDirs.id, id)).get();
    const dir = row ? this.shape(row) : undefined;
    return dir && this.offered(dir) ? dir : undefined;
  }

  /** `get`, also while its provider is switched off: what a session that goes on meanwhile runs under. */
  known(id: number): ClaudeDir | undefined {
    return this.all().find((dir) => dir.id === id);
  }

  /** Those of a provider that is switched off included. */
  private all(): ClaudeDir[] {
    return this.deps.db.select().from(claudeDirs).orderBy(asc(claudeDirs.id)).all().map((row) => this.shape(row));
  }

  private offered(dir: ClaudeDir): boolean {
    return isClaudes(dir) || (this.deps.offered?.(dir.provider) ?? true);
  }

  has(id: number): boolean {
    return this.get(id) !== undefined;
  }

  /** `default_claude_dir` while it names a configured directory of Claude's, else the first of them. */
  defaultId(): number {
    const stored = this.deps.settings.get(DEFAULT_CLAUDE_DIR_KEY);
    if (this.isProfileOf(DEFAULT_PROVIDER, stored)) return Number(stored);
    return this.list().find(isClaudes)?.id ?? FIRST_CLAUDE_DIR_ID;
  }

  /** Whether `id`, as a setting holds it, is a configured profile of the provider. */
  isProfileOf(provider: string, id: unknown): boolean {
    const wanted = typeof id === 'string' && id !== '' ? Number(id) : id;
    return typeof wanted === 'number' && Number.isInteger(wanted) && this.get(wanted)?.provider === provider;
  }

  /**
   * A `claudeDirId` from a request: the default when absent, the id when it
   * is a configured directory, and null for anything else — the caller's 400.
   */
  resolveId(input: unknown): number | null {
    if (input === undefined || input === null || input === '') return this.defaultId();
    const id = typeof input === 'string' ? Number(input) : input;
    return typeof id === 'number' && Number.isInteger(id) && this.has(id) ? id : null;
  }

  /**
   * The directory Claude Code runs under where `id` was asked for: that one
   * while it is configured and Claude's, else the default, else the first of
   * Claude's. Never another provider's; undefined when all of them are.
   */
  claudesFor(id: number): ClaudeDir | undefined {
    const claudes = this.list().filter(isClaudes);
    const byId = (wanted: number) => claudes.find((dir) => dir.id === wanted);
    return byId(id) ?? byId(this.defaultId()) ?? claudes[0];
  }

  /**
   * The profile of `provider` where `id` was asked for: that one while it is
   * configured and the provider's, else the provider's default, else its
   * first. Undefined for a provider without profiles.
   */
  profileOf(provider: string, id?: number | null): ClaudeDir | undefined {
    if (isClaudes({ provider })) return this.claudesFor(id ?? this.defaultId());
    const theirs = this.list().filter((dir) => dir.provider === provider);
    const byId = (wanted: number) => theirs.find((dir) => dir.id === wanted);
    return (id != null ? byId(id) : undefined) ?? byId(Number(this.deps.settings.get(defaultProfileKey(provider)))) ?? theirs[0];
  }

  /** Whether a session of `provider` in this directory is shown: one in none at all, where the provider has no profiles. */
  shows(provider: string, claudeDirId: number): boolean {
    if (claudeDirId !== UNOWNED_CLAUDE_DIR_ID) return this.has(claudeDirId);
    return !isClaudes({ provider }) && !this.list().some((dir) => dir.provider === provider);
  }

  /** Makes the profile its provider's default. False when it is not there. */
  setDefault(id: number): boolean {
    const dir = this.get(id);
    if (!dir) return false;
    this.deps.settings.set(isClaudes(dir) ? DEFAULT_CLAUDE_DIR_KEY : defaultProfileKey(dir.provider), String(id));
    return true;
  }

  /**
   * The environment Claude Code runs under where `id` was asked for
   * (`claudesFor`, `claudeDirEnv`), the CLI's own default directory when no
   * configured one is Claude's. Always built, so the server's own
   * `CLAUDE_CONFIG_DIR` can never reach a spawn.
   */
  envFor(id: number): Record<string, string> {
    return claudeDirEnv(this.deps.baseEnv ?? process.env, this.claudesFor(id)?.path ?? cliDefaultDir(this.home), this.home);
  }

  /** The running context of a directory, while it is configured. */
  context(id: number): C | undefined {
    return this.contexts.get(id);
  }

  /** The account the directory is signed in to, read off disk now (`readAccount`); null when there is no such directory. */
  accountOf(id: number): ClaudeAccount | null {
    const dir = this.get(id);
    if (!dir) return null;
    return isClaudes(dir) ? readAccount(dir.path, this.home) : this.deps.accountOf?.(dir) ?? null;
  }

  /** The list `GET /api/claude-dirs` answers, with what is read off disk now. */
  info(): ClaudeDirInfo[] {
    const defaultId = this.defaultId();
    return this.list().map((dir) => ({
      ...dir,
      isDefault: dir.id === (isClaudes(dir) ? defaultId : this.profileOf(dir.provider)?.id),
      exists: this.probe.isDirectory(dir.path) === true,
      account: isClaudes(dir) ? readAccountEmail(dir.path, this.home) : this.deps.accountOf?.(dir)?.email ?? null,
    }));
  }

  /**
   * Starts every directory's context, the default one first: at boot the
   * first to index a session id owns it (adr
   * a-session-belongs-to-the-first-directory-that-indexed-it).
   */
  start(): void {
    const defaultId = this.defaultId();
    const dirs = this.list().sort((a, b) => Number(b.id === defaultId) - Number(a.id === defaultId));
    for (const dir of dirs) this.startOne(dir);
  }

  /** A provider was switched on or off: what runs for its profiles starts or stops with it. */
  offeredChanged(): void {
    for (const dir of this.all()) {
      if (isClaudes(dir)) continue;
      if (!this.offered(dir)) this.stopOne(dir.id);
      else if (!this.profiles.has(dir.id)) this.startOne(dir);
    }
  }

  /**
   * Makes the profile every user of a provider has, on the directory its own
   * programs use, unless the provider has one. The sessions started while it
   * had none ran in that directory, so they are the profile's.
   */
  seedProfile(provider: string, path: string): void {
    // A directory of Claude's can be on that path already, and stays Claude's.
    if (this.deps.db.select({ id: claudeDirs.id }).from(claudeDirs)
      .where(or(eq(claudeDirs.provider, provider), eq(claudeDirs.path, path))).get()) return;
    this.deps.db.transaction((tx) => {
      const { id } = tx.insert(claudeDirs)
        .values({ name: FIRST_CLAUDE_DIR_NAME, path, provider, createdAt: Date.now() }).returning({ id: claudeDirs.id }).get();
      tx.update(sessions).set({ claudeDirId: id })
        .where(and(eq(sessions.provider, provider), eq(sessions.claudeDirId, UNOWNED_CLAUDE_DIR_ID))).run();
    });
  }

  close(): void {
    for (const context of [...this.contexts.values(), ...this.profiles.values()]) context.stop();
    this.contexts.clear();
    this.profiles.clear();
  }

  /** `provider` is Claude unless it says otherwise; that there is such a one is the caller's to check. */
  add(input: { name?: unknown; path?: unknown; provider?: string }): ClaudeDirResult {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name) return { ok: false, error: 'name_required' };
    const valid = validateClaudeDirPath(input.path, this.all().map((d) => d.path), { home: this.home, probe: this.probe });
    if (!valid.ok) return valid;
    const row = this.deps.db.insert(claudeDirs)
      .values({ name, path: valid.path, createdAt: Date.now(), provider: input.provider ?? DEFAULT_PROVIDER })
      .returning().get();
    const dir = this.shape(row);
    this.startOne(dir);
    return { ok: true, dir };
  }

  /**
   * A rename changes the label only. A new path is the directory removed and
   * added again under the same id: its context restarts on the new path, and
   * its sessions so far become unowned until a directory indexes them.
   */
  update(id: number, input: { name?: unknown; path?: unknown }): ClaudeDirResult {
    const current = this.get(id);
    if (!current) return { ok: false, error: 'not_found' };
    const patch: { name?: string; path?: string } = {};
    if (input.name !== undefined) {
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if (!name) return { ok: false, error: 'name_required' };
      patch.name = name;
    }
    let moved = false;
    if (input.path !== undefined) {
      const stored = this.storedPath(id);
      const others = this.all().filter((d) => d.id !== id).map((d) => d.path);
      const valid = validateClaudeDirPath(input.path, others, { home: this.home, probe: this.probe });
      if (!valid.ok) return valid;
      moved = valid.path !== stored;
      patch.path = valid.path;
    }
    if (Object.keys(patch).length > 0) {
      this.deps.db.update(claudeDirs).set(patch).where(eq(claudeDirs.id, id)).run();
    }
    if (moved) {
      this.stopOne(id);
      const hidden = this.sessionsOf(id);
      this.deps.db.update(sessions).set({ claudeDirId: UNOWNED_CLAUDE_DIR_ID })
        .where(eq(sessions.claudeDirId, id)).run();
      this.deps.onHidden?.(hidden);
      this.startOne(this.get(id)!);
    }
    return { ok: true, dir: this.get(id)! };
  }

  /**
   * Stops the directory's context and hides its sessions; their rows stay,
   * so adding the same path back brings them back. The last directory of a
   * provider stays.
   */
  remove(id: number): { ok: true } | { ok: false; error: ClaudeDirError } {
    const dir = this.get(id);
    if (!dir) return { ok: false, error: 'not_found' };
    if (this.list().filter(({ provider }) => provider === dir.provider).length <= 1) return { ok: false, error: 'last_directory' };
    const wasDefault = this.defaultId() === id;
    this.stopOne(id);
    this.deps.db.delete(claudeDirs).where(eq(claudeDirs.id, id)).run();
    if (wasDefault) this.deps.settings.set(DEFAULT_CLAUDE_DIR_KEY, String(this.defaultId()));
    this.deps.onHidden?.(this.sessionsOf(id));
    return { ok: true };
  }

  private sessionsOf(id: number): string[] {
    return this.deps.db.select({ id: sessions.id }).from(sessions).where(eq(sessions.claudeDirId, id)).all()
      .map((row) => row.id);
  }

  private startOne(dir: ClaudeDir): void {
    this.stopOne(dir.id);
    if (!isClaudes(dir)) {
      if (this.deps.startProfile && this.offered(dir)) this.profiles.set(dir.id, this.deps.startProfile(dir));
      return;
    }
    this.contexts.set(dir.id, this.deps.startContext(dir));
  }

  private stopOne(id: number): void {
    this.contexts.get(id)?.stop();
    this.contexts.delete(id);
    this.profiles.get(id)?.stop();
    this.profiles.delete(id);
  }

  private storedPath(id: number): string | undefined {
    return this.deps.db.select({ path: claudeDirs.path }).from(claudeDirs).where(eq(claudeDirs.id, id)).get()?.path;
  }

  private shape(row: { id: number; name: string; path: string; provider: string }): ClaudeDir {
    const override = row.id === FIRST_CLAUDE_DIR_ID ? this.deps.override?.trim() : undefined;
    if (override) {
      return { id: row.id, name: row.name, path: resolveClaudeDir({ override, home: this.home }), overriddenByEnv: true, provider: row.provider };
    }
    return { id: row.id, name: row.name, path: row.path, overriddenByEnv: false, provider: row.provider };
  }
}
