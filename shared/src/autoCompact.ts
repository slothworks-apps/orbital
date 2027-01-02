/**
 * When a session compacts by itself (spec 2026-12-30-auto-compact-window-design).
 */

/** `AUTO_COMPACT_FULL`, `AUTO_COMPACT_CLAUDE`, or a token count. */
export const AUTO_COMPACT_KEY = 'auto_compact_window';

/**
 * The default: the model's whole window, unless the user's Claude Code
 * settings name one of their own.
 */
export const AUTO_COMPACT_FULL = 'full';
/** Orbital says nothing, and Claude Code decides. */
export const AUTO_COMPACT_CLAUDE = 'claude';

/** The largest window there is; the CLI caps it at the model's own. */
export const FULL_WINDOW_TOKENS = 1_000_000;
/** The smallest the CLI takes. */
const MIN_WINDOW_TOKENS = 100_000;

/** The setting, read: anything unrecognised is the default. */
export function parseAutoCompact(raw: string | null | undefined): typeof AUTO_COMPACT_FULL | typeof AUTO_COMPACT_CLAUDE | number {
  if (raw === AUTO_COMPACT_CLAUDE) return AUTO_COMPACT_CLAUDE;
  const tokens = Number(raw);
  return Number.isInteger(tokens) && tokens >= MIN_WINDOW_TOKENS ? Math.min(tokens, FULL_WINDOW_TOKENS) : AUTO_COMPACT_FULL;
}

/**
 * When a crew's members compact unless the crew says otherwise. Each step
 * reads the whole conversation again, and that is most of what a crew costs
 * (spec 2027-01-02-a-crew-keeps-its-members-small-design).
 */
export const MEMBER_WINDOW_DEFAULT = '200000';

/** What a crew can be set to: `AUTO_COMPACT_FULL` or a token count. */
export function isMemberWindow(raw: unknown): raw is string {
  return raw === AUTO_COMPACT_FULL || (typeof raw === 'string' && typeof parseAutoCompact(raw) === 'number');
}

/** The setting a member starts with: its crew's, or the user's own where that is sooner. */
export function memberWindowOf(crews: string | null | undefined, users: string | null | undefined): string {
  const own = isMemberWindow(crews) ? crews : MEMBER_WINDOW_DEFAULT;
  if (own === AUTO_COMPACT_FULL) return users ?? AUTO_COMPACT_FULL;
  const general = parseAutoCompact(users);
  return String(typeof general === 'number' ? Math.min(general, Number(own)) : own);
}

/** The CLI's own command for it, by name. Orbital neither lists nor sends it: the setting takes its place. */
export const AUTO_COMPACT_COMMAND = 'autocompact';

/** Whether a message is that command, alone or with a size after it. */
export function isAutoCompactCommand(text: string): boolean {
  return new RegExp(`^/${AUTO_COMPACT_COMMAND}(\\s|$)`).test(text.trim());
}

/**
 * The one-time message that Claude Code now compacts sooner: `pending` on an
 * install from before Orbital kept the window, `ended` once answered and on
 * every new install.
 */
export const AUTO_COMPACT_NOTICE_KEY = 'auto_compact_notice';
export const AUTO_COMPACT_NOTICE_PENDING = 'pending';
export const AUTO_COMPACT_NOTICE_ENDED = 'ended';
