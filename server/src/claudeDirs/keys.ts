import { DEFAULT_PROVIDER } from '@orbital/shared/providers';

/** Settings key: the directory the dialog falls back to, and the one a launch without a choice uses. */
export const DEFAULT_CLAUDE_DIR_KEY = 'default_claude_dir';
/**
 * Settings key: the default profile of a provider other than Claude. Of this
 * device alone, like the profile it names.
 */
export const defaultProfileKey = (provider: string): string => `${DEFAULT_PROFILE_PREFIX}${provider}`;
const DEFAULT_PROFILE_PREFIX = 'default_profile_';
/** The provider whose default profile the setting holds, Claude's own key included; null for any other setting. */
export function providerOfDefaultKey(key: string): string | null {
  if (key === DEFAULT_CLAUDE_DIR_KEY) return DEFAULT_PROVIDER;
  return key.startsWith(DEFAULT_PROFILE_PREFIX) ? key.slice(DEFAULT_PROFILE_PREFIX.length) : null;
}
/** Settings key: the profile the last New session launch chose for a provider other than Claude. */
export const lastProfileKey = (provider: string): string => `new_session_last_profile_${provider}`;
/** Settings key: the directory the last New session launch chose. */
export const LAST_CLAUDE_DIR_KEY = 'new_session_last_claude_dir';
/** The single-directory setting row 1 replaces; read once when row 1 is seeded, then dropped. */
export const RETIRED_CLAUDE_DIRECTORY_KEY = 'claude_directory';
