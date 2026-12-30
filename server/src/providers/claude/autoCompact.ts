import { join } from 'node:path';
import { AUTO_COMPACT_CLAUDE, AUTO_COMPACT_FULL, FULL_WINDOW_TOKENS, parseAutoCompact } from '@orbital/shared/autoCompact';
import { localSettingsPath, readObject } from '../../mcp/mcpjson.js';

/** Whether a settings file names a window, for every model or for one (where `/autocompact` saves it). */
function namesWindow(settings: Record<string, unknown> | null): boolean {
  if (!settings) return false;
  if (settings.autoCompactWindow !== undefined) return true;
  const perModel = settings.modelSettings;
  if (!perModel || typeof perModel !== 'object') return false;
  return Object.values(perModel).some((m) => m && typeof m === 'object' && (m as Record<string, unknown>).autoCompactWindow !== undefined);
}

/** Whether the user set a window in Claude Code itself: in their settings, or in the project's when `cwd` is given. */
export function hasOwnAutoCompactWindow(claudeDir: string, cwd?: string): boolean {
  return [
    join(claudeDir, 'settings.json'),
    ...(cwd === undefined ? [] : [join(cwd, '.claude', 'settings.json'), localSettingsPath(cwd)]),
  ].some((path) => namesWindow(readObject(path)));
}

/**
 * The window a session starts with, or null to leave it to the CLI. What
 * Orbital sends beats every settings file, so the default steps aside for a
 * window the user set there; one picked in Orbital does not. The
 * `CLAUDE_CODE_AUTO_COMPACT_WINDOW` variable beats both in the CLI itself.
 */
export function autoCompactWindowFor(setting: string | null | undefined, claudeDir: string, cwd: string): number | null {
  const choice = parseAutoCompact(setting);
  if (choice === AUTO_COMPACT_CLAUDE) return null;
  if (choice !== AUTO_COMPACT_FULL) return choice;
  return hasOwnAutoCompactWindow(claudeDir, cwd) ? null : FULL_WINDOW_TOKENS;
}
