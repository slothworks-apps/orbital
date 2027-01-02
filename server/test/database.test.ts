import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { eq, sql } from 'drizzle-orm';
import { DEFAULT_MIGRATIONS_FOLDER, openDb } from '../src/db/database.js';
import { claudeDirs, tags, sessionColumns, sessions, settings, sessionStats } from '../src/db/schema.js';
import { WHATS_NEW_BEFORE, WHATS_NEW_SEEN_KEY } from '@orbital/shared/changelog';
import { effectiveTagIds, regenerateRuleTags } from '../src/tags/rules.js';
import { makeTmpDir, openTmpDb } from './tmp.js';
import { migrationsBefore } from './migrations.js';

// Verbatim copy of the DEFAULT_SETTINGS the pre-Drizzle database.ts used to
// seed via INSERT OR IGNORE, for the legacy-baseline fixture below.
const LEGACY_SETTINGS: Record<string, string> = {
  default_permission_mode: 'acceptEdits',
  default_project_dir: '',
  lineage_depth: '3',
  confirm_before_clear: 'true',
  inherit_tags: 'true',
  inherit_permission_mode: 'true',
};

// The pre-Drizzle hand-rolled schema (verbatim, as it existed before Task
// 12) used to seed a legacy-baseline fixture DB below.
const LEGACY_SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  project_dir TEXT NOT NULL,
  cwd TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  first_at INTEGER,
  last_at INTEGER,
  message_count INTEGER NOT NULL DEFAULT 0,
  file_size INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'terminal',
  permission_mode TEXT,
  parent_id TEXT,
  indexed_mtime INTEGER NOT NULL DEFAULT 0,
  indexed_size INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_sessions_last_at ON sessions(last_at DESC);
CREATE TABLE IF NOT EXISTS tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  hue INTEGER NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS session_tags (
  session_id TEXT NOT NULL,
  tag_id INTEGER NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('rule','manual','manual_removed')),
  PRIMARY KEY (session_id, tag_id, origin)
);
CREATE TABLE IF NOT EXISTS tag_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  condition TEXT NOT NULL CHECK (condition IN ('path_matches','title_contains','permission_is')),
  pattern TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

/**
 * How many migrations exist on disk, read from Drizzle's own journal rather
 * than hardcoded — the assertion below is about "applied exactly once each",
 * and a literal count turns every new migration into an unrelated test
 * failure.
 */
function migrationsOnDisk(): number {
  const journal = JSON.parse(
    readFileSync(new URL('../drizzle/meta/_journal.json', import.meta.url), 'utf8'),
  ) as { entries: unknown[] };
  return journal.entries.length;
}

describe('openDb', () => {
  it('creates schema via migrations, seeds defaults, and is idempotent', () => {
    const dir = makeTmpDir('db');
    const db = openDb(join(dir, 'index.db'));
    const tableRows = db.all<{ name: string }>(
      sql`SELECT name FROM sqlite_master WHERE type='table' ORDER BY name`,
    );
    const tableNames = tableRows.map((r) => r.name);
    expect(tableNames).toEqual(
      expect.arrayContaining([
        'errors', 'sessions', 'session_tags', 'settings', 'tag_rules', 'tags',
      ]),
    );
    const def = db.select().from(tags).where(sql`${tags.isDefault} = 1`).get();
    expect(def?.name).toBe('default');
    expect(def?.hue).toBe(330);
    const mode = db
      .select()
      .from(settings)
      .where(sql`${settings.key} = 'default_permission_mode'`)
      .get();
    expect(mode?.value).toBe('acceptEdits');
    expect(db.$client.pragma('user_version', { simple: true })).toBe(1);
    db.$client.close();
    const again = openDb(join(dir, 'index.db')); // must not throw on re-run
    const count = again.all<{ c: number }>(sql`SELECT COUNT(*) c FROM tags`)[0];
    expect(count).toMatchObject({ c: 1 });
    again.$client.close();
  });

  it('opens cleanly against a legacy (pre-Drizzle) database, keeps existing rows across all five tables, honors manual_removed on rule regeneration, does not duplicate seeds, and is idempotent on a second open', () => {
    const dir = makeTmpDir('db-legacy');
    const dbPath = join(dir, 'index.db');

    // Build a legacy fixture DB exactly the way the old hand-rolled
    // database.ts used to: raw better-sqlite3, old SCHEMA string, seeds via
    // INSERT OR IGNORE, WAL + user_version=1 stamp. Populate all five
    // tables so the migration's IF NOT EXISTS baseline is exercised against
    // real pre-existing data everywhere, not just `sessions`.
    const legacy = new BetterSqlite3(dbPath);
    legacy.pragma('journal_mode = WAL');
    legacy.exec(LEGACY_SCHEMA);
    const insertSetting = legacy.prepare(
      `INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)`,
    );
    for (const [k, v] of Object.entries(LEGACY_SETTINGS)) insertSetting.run(k, v);
    legacy
      .prepare(`INSERT OR IGNORE INTO tags (name, hue, is_default) VALUES ('personal', 330, 1)`)
      .run();
    // A second, non-default tag with a rule that matches by title, to
    // exercise rule regeneration below.
    legacy
      .prepare(`INSERT INTO tags (id, name, hue, is_default) VALUES (10, 'work', 210, 0)`)
      .run();
    legacy
      .prepare(
        `INSERT INTO tag_rules (id, tag_id, position, enabled, condition, pattern)
         VALUES (1, 10, 0, 1, 'title_contains', 'legacy')`,
      )
      .run();
    // Three pre-existing sessions that must survive the new openDb()
    // running its migration on top of this database:
    //  - legacy-1: title doesn't match the rule -> falls back to default tag.
    //  - legacy-2: title matches the rule, no manual removal -> gets the rule tag.
    //  - legacy-3: title matches the rule, but has a pre-existing
    //    'manual_removed' session_tags row -> the rule tag must stay suppressed.
    legacy
      .prepare(
        `INSERT INTO sessions (id, project_dir, cwd, title) VALUES
         ('legacy-1', 'p', '/x', 'pre-existing session'),
         ('legacy-2', 'p', '/x', 'legacy match'),
         ('legacy-3', 'p', '/x', 'legacy removed')`,
      )
      .run();
    legacy
      .prepare(
        `INSERT INTO session_tags (session_id, tag_id, origin) VALUES ('legacy-3', 10, 'manual_removed')`,
      )
      .run();
    legacy.pragma('user_version = 1');
    legacy.close();

    // Must not throw: the initial Drizzle migration has to be a no-op
    // against a database that already has this schema.
    const db = openDb(dbPath);

    const session = db.all<{ id: string; title: string }>(
      sql`SELECT id, title FROM sessions WHERE id='legacy-1'`,
    )[0];
    expect(session).toMatchObject({ id: 'legacy-1', title: 'pre-existing session' });

    // The pre-existing default tag is untouched (seed is onConflictDoNothing,
    // so it must not have been duplicated), and the pre-existing non-default
    // tag survived too.
    const defaultTagRows = db.select().from(tags).where(eq(tags.isDefault, 1)).all();
    expect(defaultTagRows).toHaveLength(1);
    expect(defaultTagRows[0].name).toBe('personal');
    const workTag = db.select().from(tags).where(eq(tags.name, 'work')).get();
    expect(workTag).toMatchObject({ id: 10, hue: 210 });

    // Settings seeds are not duplicated: exactly the known keys, with the
    // legacy DB's pre-existing values preserved (openDb's seed is
    // onConflictDoNothing, so it must not overwrite them).
    // Settings keys added since this legacy baseline DO get seeded here —
    // that is how an existing database picks up a new default instead of
    // reading the key as missing forever.
    const settingsRows = db.select().from(settings).all();
    expect(Object.fromEntries(settingsRows.map((r) => [r.key, r.value]))).toEqual({
      ...LEGACY_SETTINGS,
      default_model: 'sonnet',
      codex_enabled: 'false',
      codex_executable_path: '',
      remember_model_per_project: 'true',
      name_sessions_automatically: 'true',
      session_name_rules: '',
      worktree_auto_on_when_occupied: 'true',
      worktree_copy_patterns: '',
      map_show_model: 'true',
      map_show_trash: 'true',
      map_limit_sun_positions: '{}',
      map_limit_sun_style: 'eclipse',
      map_limit_sun_colors: '{}',
      end_closes_panel: 'true',
      questions_review_before_send: 'true',
      planet_scale: '1',
      text_scale: '1',
      transcript_text_scale: 'app',
      map_scale_labels: 'false',
      detail_panel_width: '450',
      sidebar_collapsed: 'false',
      sidebar_width: '300',
      map_show_context: 'true',
      context_threshold_warn: '50',
      context_threshold_critical: '80',
      map_show_compact_badge: 'true',
      transcript_edit_diffs: 'collapsed',
      transcript_expand_diff_on_permission: 'true',
      permission_guard_gesture: 'hold',
      header_session_stats: 'bar',
      header_pull_request: 'false',
      state_pull_request: 'false',
      header_line_changes: 'off',
      map_state_pills: 'dot',
      claude_executable_path: '',
      default_claude_dir: '1',
      new_session_last_claude_dir: '',
      notify_needs_input: 'true',
      notify_session_ended: 'true',
      notify_session_failed: 'true',
      notify_only_when_background: 'true',
      notify_sound: 'true',
      // An install from before notifications started off: the migration ended
      // the tip and kept the old values (spec 2026-10-08-notifications-off-by-default-design § 2).
      notify_tip: 'ended',
      // The window is Orbital's again, and an install from before is told once
      // (spec 2026-12-30-auto-compact-window-design § The message).
      auto_compact_window: 'full',
      auto_compact_notice: 'pending',
      session_instructions_tips: 'true',
      session_instructions_custom: 'true',
      session_instructions_custom_text: '',
      remote_enabled: 'false',
      remote_relay_url: '',
      remote_relay_secret: '',
      remote_mac_name: '',
      limits_auto_continue: 'true',
      limits_continue_text: 'Continue where you left off.',
      update_auto_download: 'false',
      update_channel: 'stable',
      // Installed before WHAT'S NEW: it shows once for the running version (spec 2026-10-19-whats-new-design).
      whats_new_seen: 'before-whats-new',
    });

    // Rule regeneration works against the migrated legacy data, and honors
    // the pre-existing manual_removed row.
    regenerateRuleTags(db);
    const defaultTagId = defaultTagRows[0].id;
    expect(effectiveTagIds(db, 'legacy-1')).toEqual([defaultTagId]); // no rule match
    expect(effectiveTagIds(db, 'legacy-2')).toEqual([10]); // rule match, not removed
    expect(effectiveTagIds(db, 'legacy-3')).toEqual([defaultTagId]); // rule match, but manual_removed

    expect(db.$client.pragma('user_version', { simple: true })).toBe(1);
    db.$client.close();

    // Re-opening the same (now-migrated) database a second time must be a
    // pure no-op: no error, and Drizzle's own migration bookkeeping table
    // must still show exactly as many applied migrations as exist on disk
    // (not re-applied, not applied twice).
    const reopened = openDb(dbPath);
    const migrationCount = reopened.all<{ c: number }>(
      sql`SELECT COUNT(*) c FROM __drizzle_migrations`,
    )[0];
    expect(migrationCount.c).toBe(migrationsOnDisk());
    expect(reopened.$client.pragma('user_version', { simple: true })).toBe(1);
    reopened.$client.close();
  });
});

// The packaged app runs from a bundle where `import.meta.url` no longer sits
// next to `drizzle/`, so it passes its own unpacked path in (spec
// 2026-09-16-electron-wrapper-design § 2).
describe('openDb migrations folder', () => {
  it('accepts an explicit folder', () => {
    const dir = makeTmpDir('db-migrations');
    const db = openDb(join(dir, 'index.db'), DEFAULT_MIGRATIONS_FOLDER);
    const count = db.all<{ c: number }>(sql`SELECT COUNT(*) c FROM __drizzle_migrations`)[0];
    expect(count.c).toBe(migrationsOnDisk());
    db.$client.close();
  });

  it('throws when the folder does not exist, rather than opening an unmigrated database', () => {
    const dir = makeTmpDir('db-migrations-missing');
    expect(() => openDb(join(dir, 'index.db'), join(dir, 'no-such-drizzle'))).toThrow();
  });
});

// Spec 2026-09-24-sessions-end-only-by-hand-design § 3–4: the trash replaces
// the timed release, and lineage is gone. Old databases keep the retired
// rows; a fresh one never gets them.
describe('map settings defaults', () => {
  it('seeds map_show_trash and none of the retired map and lineage keys', () => {
    const db = openTmpDb('defaults');
    const rows = Object.fromEntries(db.select().from(settings).all().map((r) => [r.key, r.value]));
    expect(rows.map_show_trash).toBe('true');
    for (const retired of [
      'map_release_ended_after_minutes', 'lineage_depth', 'map_hide_ended', 'map_ended_max_age_days',
    ]) {
      expect(rows[retired]).toBeUndefined();
    }
    db.$client.close();
  });
});


// Spec 2026-09-24-sessions-end-only-by-hand-design § 6: without the backfill
// every historical Orbital session would come back onto the map as idle.
describe('ended_at migration', () => {
  it('stamps unowned Orbital sessions and leaves owned and terminal ones alone', () => {
    const dir = makeTmpDir('db-ended');
    const dbPath = join(dir, 'index.db');
    const old = openDb(dbPath, migrationsBefore(dir, '_sessions_end_only_by_hand'));
    old.$client.exec(`
      INSERT INTO sessions (id, project_dir, source, last_at, runner_status, parent_id) VALUES
        ('web-old', 'p', 'web', 500, NULL, NULL),
        ('web-never', 'p', 'web', NULL, NULL, 'web-old'),
        ('web-owned', 'p', 'web', 700, 'working', NULL),
        ('cli', 'p', 'terminal', 900, NULL, NULL);
    `);
    old.$client.close();

    const before = Date.now();
    const db = openDb(dbPath);
    const endedAt = Object.fromEntries(
      db.$client.prepare('SELECT id, ended_at FROM sessions').all()
        .map((r: any) => [r.id, r.ended_at]),
    );
    expect(endedAt['web-old']).toBe(500);
    // No activity to date it by: stamped with the moment of the migration.
    expect(endedAt['web-never']).toBeGreaterThanOrEqual(before);
    expect(endedAt['web-never']).toBeLessThanOrEqual(Date.now());
    expect(endedAt['web-owned']).toBeNull();
    expect(endedAt['cli']).toBeNull();
    const columns = db.$client.prepare('PRAGMA table_info(sessions)').all().map((c: any) => c.name);
    expect(columns).not.toContain('parent_id');
    expect(columns).not.toContain('map_dismissed_at');
    db.$client.close();
  });
});

// The boot seed used to key on the name 'personal', so renaming the default
// tag made the next boot seed another one — each undeletable, and only the
// lowest id ever used as the fallback.
describe('default tag', () => {
  it('survives a rename without a second default being seeded', () => {
    const dir = makeTmpDir('db-default');
    const dbPath = join(dir, 'index.db');
    const first = openDb(dbPath);
    first.update(tags).set({ name: 'orbital' }).where(eq(tags.isDefault, 1)).run();
    first.$client.close();

    const db = openDb(dbPath);
    const defaults = db.select().from(tags).where(eq(tags.isDefault, 1)).all();
    expect(defaults.map((t) => t.name)).toEqual(['orbital']);
    db.$client.close();
  });

  it('takes over a plain tag already named default rather than failing the seed', () => {
    const dir = makeTmpDir('db-default');
    const dbPath = join(dir, 'index.db');
    const first = openDb(dbPath);
    first.update(tags).set({ name: 'orbital', isDefault: 0 }).run();
    first.insert(tags).values({ name: 'default', hue: 110 }).run();
    first.$client.close();

    const db = openDb(dbPath);
    const defaults = db.select().from(tags).where(eq(tags.isDefault, 1)).all();
    expect(defaults).toMatchObject([{ name: 'default', hue: 110 }]);
    db.$client.close();
  });

  it('migration keeps only the lowest-id default of several', () => {
    const dir = makeTmpDir('db-default');
    const dbPath = join(dir, 'index.db');
    // Every migration before the one that adds the unique index.
    const old = openDb(dbPath, migrationsBefore(dir, '_one_default_tag'));
    // Raw SQL: the schema in code has columns this older table lacks.
    const insert = old.$client.prepare('INSERT INTO tags (name, hue, is_default) VALUES (?, ?, 1)');
    insert.run('atlas', 150);
    insert.run('personal-again', 330);
    const firstDefault = old.select({ id: tags.id }).from(tags).where(eq(tags.isDefault, 1)).orderBy(tags.id).get();
    old.$client.close();

    const db = openDb(dbPath);
    const defaults = db.select().from(tags).where(eq(tags.isDefault, 1)).all();
    expect(defaults.map((t) => t.id)).toEqual([firstDefault!.id]);
    expect(() => db.update(tags).set({ isDefault: 1 }).where(eq(tags.name, 'atlas')).run()).toThrow();
    db.$client.close();
  });
});

// Spec 2026-10-25-tag-toggles-and-order-design § 2: tags gain a stored order,
// and an existing install's lists must not move when they do.
describe('tag position migration', () => {
  it('backfills the order lists had before: the default tag first, the rest by id', () => {
    const dir = makeTmpDir('db-tag-position');
    const dbPath = join(dir, 'index.db');
    const old = openDb(dbPath, migrationsBefore(dir, '_tag_position'));
    // The seeded default has the lowest id; move the default to a later tag
    // so the backfill has to put it ahead of a lower id.
    old.$client.exec(`
      INSERT INTO tags (id, name, hue) VALUES (20, 'beta', 10), (30, 'gamma', 20), (40, 'delta', 30);
      UPDATE tags SET is_default = 0;
      UPDATE tags SET is_default = 1 WHERE id = 30;
    `);
    const seeded = (old.$client.prepare(`SELECT id FROM tags WHERE id < 20`).get() as { id: number }).id;
    old.$client.close();

    const db = openDb(dbPath);
    const rows = db.$client.prepare('SELECT id, position FROM tags ORDER BY position').all() as
      { id: number; position: number }[];
    expect(rows).toEqual([
      { id: 30, position: 0 }, { id: seeded, position: 1 }, { id: 20, position: 2 }, { id: 40, position: 3 },
    ]);
    db.$client.close();
  });
});

// Spec 2026-10-08-notifications-off-by-default-design § 1–2: a fresh install
// starts silent and may be offered the tip; an existing one keeps what it had
// and never sees it.
describe('notifications off by default', () => {
  const NOTIFY_KEYS = [
    'notify_needs_input', 'notify_session_ended', 'notify_session_failed', 'notify_only_when_background', 'notify_sound',
  ];
  const read = (db: ReturnType<typeof openDb>) =>
    Object.fromEntries(db.select().from(settings).all().map((r) => [r.key, r.value]));

  it('seeds a fresh install with every event and the sound off, and the tip pending', () => {
    const db = openTmpDb('notify-fresh');
    expect(read(db)).toMatchObject({
      notify_needs_input: 'false',
      notify_session_ended: 'false',
      notify_session_failed: 'false',
      notify_only_when_background: 'true',
      notify_sound: 'false',
      notify_tip: 'pending',
      auto_compact_notice: 'ended',
    });
    db.$client.close();
  });

  it('keeps an existing install as it was: stored values stand, absent ones read on as before, the tip ended', () => {
    const dir = makeTmpDir('notify-existing');
    const dbPath = join(dir, 'index.db');
    const old = openDb(dbPath, migrationsBefore(dir, '_notifications_off_by_default'));
    // What an older build left behind: its seed wrote 'true' for every row,
    // the user turned the sound off, and the oldest databases have no
    // needs-input row at all. (This build's own seed ran above; undo it.)
    old.$client.exec(`DELETE FROM settings WHERE key = 'notify_tip' OR key LIKE 'notify_%'`);
    old.$client.exec(`
      INSERT INTO settings (key, value) VALUES
        ('notify_session_ended', 'true'),
        ('notify_session_failed', 'true'),
        ('notify_only_when_background', 'false'),
        ('notify_sound', 'false');
    `);
    old.$client.close();

    const db = openDb(dbPath);
    expect(read(db)).toMatchObject({
      notify_needs_input: 'true',
      notify_session_ended: 'true',
      notify_session_failed: 'true',
      notify_only_when_background: 'false',
      notify_sound: 'false',
      notify_tip: 'ended',
    });
    db.$client.close();
    // A second boot changes nothing.
    const again = openDb(dbPath);
    expect(read(again).notify_tip).toBe('ended');
    expect(NOTIFY_KEYS.map((k) => read(again)[k])).toEqual(['true', 'true', 'true', 'false', 'false']);
    again.$client.close();
  });

  it('never re-offers the tip on a later boot of a fresh install', () => {
    const dir = makeTmpDir('notify-reboot');
    const dbPath = join(dir, 'index.db');
    const first = openDb(dbPath);
    first.update(settings).set({ value: 'ended' }).where(eq(settings.key, 'notify_tip')).run();
    first.$client.close();
    const db = openDb(dbPath);
    expect(read(db).notify_tip).toBe('ended');
    db.$client.close();
  });
});

// Spec 2026-10-19-whats-new-design: an install from before WHAT'S NEW is told
// what changed in the first version that carries it; a fresh one is not.
describe('whats new migration', () => {
  const seen = (db: ReturnType<typeof openDb>) =>
    db.select().from(settings).where(eq(settings.key, WHATS_NEW_SEEN_KEY)).get()?.value;

  it('marks an existing install as installed before WHAT\'S NEW', () => {
    const dir = makeTmpDir('whats-new-existing');
    const dbPath = join(dir, 'index.db');
    const old = openDb(dbPath, migrationsBefore(dir, '_whats_new_existing_install'));
    old.$client.close();

    const db = openDb(dbPath);
    expect(seen(db)).toBe(WHATS_NEW_BEFORE);
    db.$client.close();
  });

  it('leaves a fresh install with nothing remembered', () => {
    const db = openTmpDb('whats-new-fresh');
    expect(seen(db)).toBeUndefined();
    db.$client.close();
  });

  it('never overwrites what the web remembered', () => {
    const dir = makeTmpDir('whats-new-kept');
    const dbPath = join(dir, 'index.db');
    const old = openDb(dbPath, migrationsBefore(dir, '_whats_new_existing_install'));
    // Raw: this database predates the settings' stamp columns, which the schema names.
    old.$client.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(WHATS_NEW_SEEN_KEY, '{"version":"0.36.0","at":1,"ended":true}');
    old.$client.close();

    const db = openDb(dbPath);
    expect(seen(db)).toBe('{"version":"0.36.0","at":1,"ended":true}');
    db.$client.close();
  });
});

// Spec 2026-10-16-device-group-design § 1: a Mac from before kinds could only
// ever pair with a phone, so a row left over from that era could not be
// anything else.
describe('device group migration', () => {
  it('upgrades a 0.33.1 database: its phones become phones and the group tables exist', () => {
    const dir = makeTmpDir('db-device-group');
    const dbPath = join(dir, 'index.db');
    // 0.33.1 shipped with every migration up to 0028_harness_session_titles.
    const old = openDb(dbPath, migrationsBefore(dir, '_device_group'));
    old.$client.prepare(
      `INSERT INTO remote_devices (id, name, platform, paired_at, notifications) VALUES ('p', 'Pixel', 'android', 1, '{}')`,
    ).run();
    old.$client.close();

    const now = openDb(dbPath);
    const row = now.$client.prepare(`SELECT kind FROM remote_devices WHERE id = 'p'`).get() as { kind: string | null };
    expect(row.kind).toBe('phone');
    const tables = (now.$client.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[])
      .map((t) => t.name);
    expect(tables).toEqual(expect.arrayContaining([
      'group_members', 'group_membership', 'group_exits', 'group_descriptions', 'group_left', 'group_roster',
      'member_snapshots', 'pending_revokes',
    ]));
    now.$client.close();
  });

  // The migrator applies only entries newer than the newest one already run, so a migration
  // whose "when" is older than one before it is skipped on every upgraded install.
  it('keeps every journal entry newer than the one before it', () => {
    const journal = JSON.parse(readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8')) as {
      entries: { idx: number; when: number }[];
    };
    journal.entries.forEach((e, i) => {
      expect(e.idx).toBe(i);
      if (i > 0) expect(e.when).toBeGreaterThan(journal.entries[i - 1].when);
    });
  });
});

// Spec 2026-12-21-session-stats-by-message-design § Part 1: findings left the
// product, and the column that stored them goes with them — the rest of an
// existing rollup has to come through untouched.
describe('stats findings migration', () => {
  it('drops the findings column and keeps every stored rollup', () => {
    const dir = makeTmpDir('db-findings');
    const dbPath = join(dir, 'index.db');
    const old = openDb(dbPath, migrationsBefore(dir, '_stats_findings_dropped'));
    old.$client.exec(`
      INSERT INTO sessions (id, project_dir) VALUES ('s1', 'p');
      INSERT INTO session_stats (session_id, api_ms, input_tokens, tool_breakdown, findings, stats_version)
        VALUES ('s1', 1234, 99, '{"Bash":{"calls":1}}', '[{"rule":"cache-burn","evidence":{}}]', 3);
    `);
    old.$client.close();

    const db = openDb(dbPath);
    const columns = db.$client.prepare('PRAGMA table_info(session_stats)').all().map((c: any) => c.name);
    expect(columns).not.toContain('findings');
    const row = db.select().from(sessionStats).where(eq(sessionStats.sessionId, 's1')).get();
    expect(row).toMatchObject({ apiMs: 1234, inputTokens: 99, statsVersion: 3, toolBreakdown: { Bash: { calls: 1 } } });
    db.$client.close();
  });
});

// Spec 2026-12-29-more-than-one-ai-provider-design § 2c.
describe('session provider migration', () => {
  it('opens a database from before providers with its rows intact, all of them Claude\'s', () => {
    const dir = makeTmpDir('db-provider');
    const dbPath = join(dir, 'index.db');
    const old = openDb(dbPath, migrationsBefore(dir, '_session_provider'));
    old.$client.exec(`
      INSERT INTO claude_dirs (id, name, path, created_at) VALUES (7, 'Work', '/w/.claude', 1);
      INSERT INTO sessions (id, project_dir, title, claude_dir_id) VALUES ('s1', 'p', 'kept', 7);
    `);
    old.$client.close();

    const db = openDb(dbPath);
    expect(db.select(sessionColumns).from(sessions).all())
      .toMatchObject([{ id: 's1', title: 'kept', claude_dir_id: 7, provider: 'claude', provider_session_id: null }]);
    expect(db.select().from(claudeDirs).all())
      .toEqual([{ id: 7, name: 'Work', path: '/w/.claude', createdAt: 1, provider: 'claude' }]);
    db.$client.close();
  });
});

describe('who may start a harness template, after the update that asks', () => {
  it('leaves the templates somebody had alone, and offers new ones', () => {
    const dir = makeTmpDir('harness-start');
    const path = join(dir, 'index.db');
    const before = openDb(path, migrationsBefore(dir, '_harness_agent_start'));
    before.$client.prepare("INSERT INTO harness_templates (name, created_at, updated_at) VALUES ('Mine', 1, 1)").run();
    before.$client.close();
    const after = openDb(path);
    after.$client.prepare("INSERT INTO harness_templates (name, created_at, updated_at) VALUES ('New', 2, 2)").run();
    expect(after.$client.prepare('SELECT name, agent_start FROM harness_templates ORDER BY id').raw().all())
      .toEqual([['Mine', 'never'], ['New', 'offer']]);
    after.$client.close();
  });
});
