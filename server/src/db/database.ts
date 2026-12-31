import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { CODEX_ENABLED_KEY, CODEX_PATH_KEY } from '@orbital/shared/providers';
import {
  AUTO_COMPACT_FULL, AUTO_COMPACT_KEY, AUTO_COMPACT_NOTICE_ENDED, AUTO_COMPACT_NOTICE_KEY,
} from '@orbital/shared/autoCompact';
import { DATA_DIR_MODE } from '@orbital/shared/dataDir';
import { fileURLToPath } from 'node:url';
import * as schema from './schema.js';
import { tags } from './schema.js';
import { AUTO_CONTINUE_KEY, CONTINUE_TEXT_KEY, DEFAULT_CONTINUE_TEXT } from '../limits/logic.js';
import { FIRST_CLAUDE_DIR_ID } from '../claudeDirs/paths.js';
import { DEFAULT_CLAUDE_DIR_KEY, LAST_CLAUDE_DIR_KEY } from '../claudeDirs/keys.js';
import {
  NOTIFICATION_SETTING_KEYS, NOTIFICATIONS_TIP_KEY, NOTIFICATIONS_TIP_PENDING,
} from '@orbital/shared/notifications';

// Resolved relative to this module (not process.cwd()) so `openDb` works
// regardless of where the process is launched from. Only correct while the
// server runs from source: a bundled build puts `import.meta.url` somewhere
// else entirely, so the packaged app passes its own path to `openDb`
// (spec 2026-09-16-electron-wrapper-design § 2).
export const DEFAULT_MIGRATIONS_FOLDER = fileURLToPath(
  new URL('../../drizzle', import.meta.url),
);

export const DEFAULT_SETTINGS: Record<string, string> = {
  default_permission_mode: 'acceptEdits',
  default_project_dir: '',
  confirm_before_clear: 'true',
  /**
   * Name a session Orbital starts from its first message (spec
   * 2026-10-21-name-on-first-message-design). Not `auto_title_sessions`:
   * that row still sits in older databases, left by a removed feature.
   */
  name_sessions_automatically: 'true',
  /**
   * The user's own rules for the names Orbital writes, added to every
   * naming prompt (adr session-names-lead-with-the-task-id). Empty: none.
   */
  session_name_rules: '',
  /**
   * Work in a worktree (spec 2026-11-02-work-in-a-worktree-design § Scope):
   * New Session turns the switch on when another live session works in the
   * chosen checkout. Default-on convention: read as `!== 'false'`.
   */
  worktree_auto_on_when_occupied: 'true',
  /** More files to copy into a new worktree: gitignore-style patterns, one per line. */
  worktree_copy_patterns: '',
  /** Pre-selected in the New session dialog (canvas 4c). A
   * value the catalog does not offer falls back to its first row, client-side. */
  default_model: 'sonnet',
  remember_model_per_project: 'true',
  map_show_model: 'true',
  /**
   * Appearance → whether the map draws the trash, the corner target a
   * dragged body is dropped on to end its session (spec
   * 2026-09-24-sessions-end-only-by-hand-design § 3). Off takes the drag
   * gesture with it; the detail header's End session button stays.
   * Default-on convention: read client-side as `!== 'false'`.
   */
  map_show_trash: 'true',
  /**
   * Where each limit sun sits on the map (spec 2026-10-20-limit-suns-design
   * § 4): a JSON object from the account key (`limitsAccountKey`) to
   * `{ x, y }` in map coordinates. An account without an entry sits at the
   * default place. Positions stay when the suns are turned off.
   */
  map_limit_sun_positions: '{}',
  /**
   * The suns' style (canvas 60a, 60e): `eclipse`, a shadow covering the
   * middle, or `dim`, the middle darkening. Read as `eclipse` unless `dim`.
   */
  map_limit_sun_style: 'eclipse',
  /**
   * Each account's star colour (canvas 60e): a JSON object from the account
   * key to `yellow`, `white`, `blue` or `red`. An account without one takes
   * the first colour no other account holds, in the accounts' order.
   */
  map_limit_sun_colors: '{}',
  /**
   * Appearance → whether ending a session with the detail header's End
   * button also closes the panel. The map's trash leaves the selection
   * alone. Default-on convention: read client-side as `!== 'false'`.
   */
  end_closes_panel: 'true',
  /**
   * Sessions → QUESTIONS → whether a question card shows a review of every
   * answer with a Send button instead of sending with the last answer (spec
   * 2026-10-21-question-card-go-back-design § Setting). One value for the Mac
   * and its phones. Default-on convention: read client-side as `!== 'false'`.
   */
  questions_review_before_send: 'true',
  /**
   * Which releases the group takes (spec
   * 2026-11-02-experimental-release-channel-design): `experimental` or
   * `stable`. Seeded so that every server that knows the setting answers
   * it: a phone takes a read without it as a member too old to know, and
   * keeps its channel. The seeded row's stamp is the column default, below
   * any change made anywhere, so it never wins over a synced `experimental`.
   */
  update_channel: 'stable',
  /**
   * Appearance → default planet size (canvas 5a, `Feature - Planet
   * size.dc.html`). Stored as the normalized multiplier ('0.7'–'1.6', slider
   * step 0.05), not the slider's percent value. Applied client-side in
   * `SpaceMap` — layout and orbits never see it, only drawn body scale.
   */
  planet_scale: '1',
  /** Text size (spec 2026-10-27-text-size-design): the app's step, and the
   * transcript's own, `app` while it follows the app's. */
  text_scale: '1',
  transcript_text_scale: 'app',
  /** Appearance → scale labels with bodies (canvas 5a). Off keeps session
   * names at their fixed 11px mono regardless of `planet_scale`. */
  map_scale_labels: 'false',
  /**
   * Detail panel width in CSS px, dragged via the panel's inner-edge handle.
   * The export's 450px is the default and the double-click reset. Clamped
   * client-side ([360, 60% of the viewport]) — the server just stores it.
   */
  detail_panel_width: '450',
  /** The sidebar's collapsed-to-rail state. Sticky for the same reason as
   * `map_hide_ended`: a rail that springs back open on every reload makes
   * the collapse feel broken. */
  sidebar_collapsed: 'false',
  /**
   * Sidebar width in CSS px, dragged via the panel's inner-edge handle — the
   * mirror of `detail_panel_width`. The export's 300px is the default and the
   * double-click reset. Clamped client-side ([280, 45% of the viewport]) —
   * the server just stores it.
   */
  sidebar_width: '300',
  /**
   * Master switch for the map's context-fill arc (spec `context-fill-arc`,
   * canvas 1h Sessions → MAP). Off hides the arc, its ticks and the
   * `/compact` badge; the detail panel's context readout is unaffected.
   * Default-on convention: read client-side as `!== 'false'`.
   */
  map_show_context: 'true',
  /** First context-fill threshold, percent [1, 99]. Fill above it turns the
   * arc amber. Parsed and clamped client-side (`store.ts`); a `warn >=
   * critical` pair falls back to both defaults there. */
  context_threshold_warn: '50',
  /** Second context-fill threshold, percent [1, 99]. Fill above it turns the
   * arc red (with a pulse) and is when the `/compact` badge can appear. */
  context_threshold_critical: '80',
  /** Whether the `/compact` badge shows past the second threshold, subject
   * to `map_show_context` also being on. Default-on convention. */
  map_show_compact_badge: 'true',
  /**
   * Settings → Appearance → TRANSCRIPT → "Edit diffs" (canvas
   * `Feature - Transcript blocks` 20f). `collapsed` or `expanded`: how an
   * `Edit` or `Write` row arrives in the transcript. An expanded row arrives
   * showing a preview rather than the whole change; opening one by hand is
   * still what shows all of it.
   *
   * In Appearance rather than Sessions because it changes only what is drawn
   * and no session's fate (adr `settings-sections-split-by-kind`). Ships
   * `collapsed`, which is how every tool row has always arrived.
   */
  transcript_edit_diffs: 'collapsed',
  /**
   * Whether an edit the session is blocked on shows its diff without being
   * asked, whatever `transcript_edit_diffs` says. Default-on convention: being
   * asked to approve a change and not being shown it is the case this exists
   * to prevent (spec `2026-09-23-permission-and-plan-decisions-design`).
   */
  transcript_expand_diff_on_permission: 'true',
  /**
   * Settings → Permissions → how a guarded approval is given (canvas
   * `Feature - Transcript blocks` 20b C). Only asks the CLI flags
   * `defaultToNo` are affected; every other ask approves on one click
   * whatever this says.
   *
   * `hold` is the canvas's own gesture and the default. `confirm` is its
   * documented alternative and the one that behaves identically from the
   * keyboard, a mouse and a trackpad. `single` removes the brake entirely —
   * offered because how much friction is worth it is the user's call, not
   * Orbital's.
   */
  permission_guard_gesture: 'hold',
  /**
   * Settings → Appearance → "Session stats in the header" (canvas
   * `Feature - Header gauges` 11c). `bar` draws the stats strip under the
   * context gauge; `button` drops the strip and folds stats into the header's
   * icon row instead, where it opens the same dialog.
   *
   * Per install rather than per session: it is a density preference about how
   * a header is drawn, not a property of any one conversation. Read
   * client-side as `=== 'button'`, so anything unrecognised draws the bar.
   */
  header_session_stats: 'bar',
  /**
   * Settings → Appearance → the PR in the header (canvas `Feature - Branch
   * status` 1g, spec 2026-09-30-branch-pr-and-line-changes-design § Settings).
   * On, the header shows the pull request of the session's branch, looked up
   * with the user's own `gh`. Read as `=== 'true'`, so it is off unless
   * turned on: it spawns `gh`, which goes to the network. When `gh` cannot
   * be used the switch draws off, but the stored choice stays.
   */
  header_pull_request: 'false',
  /**
   * Settings → Appearance → line changes in the header (canvas `Feature -
   * Branch status` 1g, same spec). `branch` shows one total against the
   * parent branch; `split` also shows the uncommitted part on its own. For
   * the server the two are the same reading, drawn differently. Anything
   * else reads as off — the default, since it spawns `git`.
   */
  header_line_changes: 'off',
  /**
   * Settings → Appearance → the pull request beside DONE (spec
   * 2026-12-30-done-says-pull-request-design). Read as `=== 'true'`: it runs
   * `gh` for every session that finished its turn, not only the open ones.
   */
  state_pull_request: 'false',
  /**
   * Settings → Appearance → MAP → "State on the map" (canvas `Feature - State
   * colours` 24a / 24e, ADR state-labels-are-dots-first-on-the-map). `dot`
   * draws each planet's state pill as a small coloured disc that spells the
   * word out on hover; `label` spells it out always. Read client-side as
   * `=== 'label'`, so anything unrecognised draws dots — the default.
   */
  map_state_pills: 'dot',
  /**
   * Absolute path to the Claude Code CLI the runner should spawn. Empty means
   * autodetect: the SDK's bundled binary in dev, the first `claude` on PATH in
   * the packaged app (spec 2026-09-16-electron-wrapper-design §3).
   */
  claude_executable_path: '',
  [CODEX_ENABLED_KEY]: 'false',
  [CODEX_PATH_KEY]: '',
  /**
   * The Claude directory (`claude_dirs.id`) the New session dialog falls
   * back to and a launch without a choice runs under (spec
   * 2026-10-04-multiple-claude-directories-design § 1). An id no longer
   * configured reads as the first directory. The directories themselves
   * replaced the single `claude_directory` row, which `seedClaudeDirs`
   * migrates and drops.
   */
  [DEFAULT_CLAUDE_DIR_KEY]: String(FIRST_CLAUDE_DIR_ID),
  /** The last launch's directory; empty until one launches (spec § 3). */
  [LAST_CLAUDE_DIR_KEY]: '',
  /**
   * Settings → Notifications (spec 2026-09-21-settings-sections-design § 5).
   * Silence by default (spec 2026-10-08-notifications-off-by-default-design
   * § 1): the events and the sound start off, background-only on. Read the
   * same way on every side (`parseNotificationSettings`): an event or the
   * sound only for 'true', background-only off only for 'false'. Migration
   * 0027 wrote the old values out for installs that predate this, so they keep
   * what they had.
   */
  [NOTIFICATION_SETTING_KEYS.needsInput]: 'false',
  [NOTIFICATION_SETTING_KEYS.sessionEnded]: 'false',
  [NOTIFICATION_SETTING_KEYS.sessionFailed]: 'false',
  [NOTIFICATION_SETTING_KEYS.onlyWhenBackground]: 'true',
  [NOTIFICATION_SETTING_KEYS.sound]: 'false',
  /**
   * The desktop's one-time tip (same spec § 3): offered while `pending`.
   * Seeded only on a fresh install; the migration wrote `ended` for every
   * install that existed before, and `PATCH /api/settings` ends it when a
   * notification row changes.
   */
  [NOTIFICATIONS_TIP_KEY]: NOTIFICATIONS_TIP_PENDING,
  /**
   * Settings › Sessions › INSTRUCTIONS (spec
   * 2026-09-30-session-instructions-design § 4). The two switches are
   * default-on, read server-side as `!== 'false'`; the text is appended to
   * every session Orbital starts, trimmed at compose time and stored as
   * typed. No cap: it is the user's own prompt on their own machine.
   */
  session_instructions_tips: 'true',
  session_instructions_custom: 'true',
  session_instructions_custom_text: '',
  /**
   * Mobile remote (spec 2026-09-30-mobile-remote-design). Off by default:
   * nothing connects anywhere until the user turns it on in Settings → Mobile.
   */
  remote_enabled: 'false',
  /** Empty means not set: there is no default relay, and the remote cannot start until the user names one. */
  remote_relay_url: '',
  /** Empty means an open relay; set, the Mac sends it to the relay and the QR carries it to the phone (ADR the-relay-takes-a-shared-secret). */
  remote_relay_secret: '',
  /** Empty means the machine's network name (`macDisplayName`). */
  remote_mac_name: '',
  /**
   * Settings › Sessions › LIMITS (spec 2026-10-03-usage-limits-design §
   * Settings). The switch is default-on, read as `!== 'false'`, and only when
   * a wait fires; a blank text sends `DEFAULT_CONTINUE_TEXT`.
   */
  [AUTO_CONTINUE_KEY]: 'true',
  [CONTINUE_TEXT_KEY]: DEFAULT_CONTINUE_TEXT,
  /**
   * Settings › Sessions › COMPACTION (spec
   * 2026-12-30-auto-compact-window-design). The message about it is for an
   * install that knew Orbital before: its migration wrote `pending` there.
   */
  [AUTO_COMPACT_KEY]: AUTO_COMPACT_FULL,
  [AUTO_COMPACT_NOTICE_KEY]: AUTO_COMPACT_NOTICE_ENDED,
  /**
   * Settings › Updates › "Download updates automatically" (spec
   * 2026-10-08-builds-for-testers-design § Download: asked first, or
   * automatic). Off: the desktop app asks before it downloads a new version.
   * Read by the desktop's main process (`desktop/src/lib/updates.ts`
   * `AUTO_DOWNLOAD_KEY`) as `=== 'true'`. Another member reads and may
   * change it over its channel like any setting but the `remote_` ones;
   * only the desktop app acts on it.
   */
  update_auto_download: 'false',
};

export type OrbitalDb = BetterSQLite3Database<typeof schema> & { $client: Database.Database };

export function openDb(
  dbPath: string,
  migrationsFolder: string = DEFAULT_MIGRATIONS_FOLDER,
): OrbitalDb {
  // Made as the data dir is (`ensureDataDir`, which the server's start runs on
  // it first); a path a test or an override names is never re-moded here.
  mkdirSync(dirname(dbPath), { recursive: true, mode: DATA_DIR_MODE });
  const sqlite = new Database(dbPath);
  sqlite.pragma('journal_mode = WAL');
  const db = drizzle(sqlite, { schema });
  // Throws on a missing folder or a failed migration, and must keep throwing:
  // a database that skipped its migrations is worse than one that won't open.
  migrate(db, { migrationsFolder });
  // Only the two columns every schema of `settings` has: a test opens an older
  // database with the migrations cut short, and a seed naming the stamp
  // columns would not run against it. A new row's stamp is the column default.
  const seed = sqlite.prepare('INSERT OR IGNORE INTO `settings` (`key`, `value`) VALUES (?, ?)');
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) seed.run(key, value);
  // Seeded only while no default exists, never by name: the default can be
  // renamed, and a name-keyed seed re-created it on every boot after that.
  const hasDefault = db.select({ id: tags.id }).from(tags).where(eq(tags.isDefault, 1)).get();
  // Raw SQL naming only the columns the schema of `tags` has, as the
  // settings seed above: Drizzle's insert lists every column of today's
  // schema, which a database cut at an older migration (the migration
  // tests) does not have yet. The group id is set here wherever the column
  // exists, not left to the insert trigger, which a rebuild of the table by
  // a later migration would drop. Its position is the column's default, so
  // on a fresh database it is first.
  if (!hasDefault) {
    const hasUuid = sqlite.prepare("SELECT 1 FROM pragma_table_info('tags') WHERE name = 'uuid'").get() !== undefined;
    if (hasUuid) {
      sqlite.prepare("INSERT INTO `tags` (`name`, `hue`, `is_default`, `uuid`) VALUES ('default', 330, 1, ?) ON CONFLICT (`name`) DO UPDATE SET `is_default` = 1").run(randomUUID());
    } else {
      sqlite.prepare("INSERT INTO `tags` (`name`, `hue`, `is_default`) VALUES ('default', 330, 1) ON CONFLICT (`name`) DO UPDATE SET `is_default` = 1").run();
    }
  }
  // Migration baseline (M12): a fresh or pre-Drizzle database has
  // user_version 0. Drizzle itself tracks applied migrations in its own
  // `__drizzle_migrations` table and never reads/writes this pragma — this
  // stamp exists purely for legacy/rollback compatibility (older orbital
  // builds, or any external tooling, that key off `PRAGMA user_version`),
  // and is never overwritten once a real migration has advanced it past 0.
  const userVersion = sqlite.pragma('user_version', { simple: true }) as number;
  if (userVersion === 0) sqlite.pragma('user_version = 1');
  return db;
}
