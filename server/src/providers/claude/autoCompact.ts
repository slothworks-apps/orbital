import { join } from 'node:path';
import { AUTO_COMPACT_CLAUDE, AUTO_COMPACT_FULL, FULL_WINDOW_TOKENS, parseAutoCompact } from '@orbital/shared/autoCompact';
import { claudeJsonPathFor } from '../../claudeDirs/paths.js';
import { readObject } from '../../mcp/mcpjson.js';
import { settingsSources } from '../../runner/hookCommand.js';

/** Whether a settings file names a window, for every model or for one (where `/autocompact` saves it). */
function namesWindow(settings: Record<string, unknown> | null): boolean {
  if (!settings) return false;
  if (settings.autoCompactWindow !== undefined) return true;
  const perModel = settings.modelSettings;
  if (!perModel || typeof perModel !== 'object') return false;
  return Object.values(perModel).some((m) => m && typeof m === 'object' && (m as Record<string, unknown>).autoCompactWindow !== undefined);
}

/** Whether one of the CLI's variables sets the window or switches compacting off, whatever the settings say. */
function variablesDecide(env: Record<string, unknown>): boolean {
  return Boolean(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW)
    || [env.DISABLE_AUTO_COMPACT, env.DISABLE_COMPACT].some((v) => typeof v === 'string' && /^(1|true|yes|on)$/i.test(v));
}

/**
 * Whether the user has decided about compaction in Claude Code itself: a
 * window of their own, compacting by itself switched off, or one of the
 * CLI's variables. Orbital's default changes nothing for them.
 */
export function decidesOwnCompaction(claudeDir: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const settings = readObject(join(claudeDir, 'settings.json'));
  const settingsEnv = (settings?.env ?? {}) as Record<string, unknown>;
  return namesWindow(settings)
    || settings?.autoCompactEnabled === false
    // Where the CLI's own `/config` kept the switch before it was a setting.
    || readObject(claudeJsonPathFor(claudeDir))?.autoCompactEnabled === false
    || variablesDecide(env) || variablesDecide(settingsEnv);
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
  return settingsSources(cwd, claudeDir).some(namesWindow) ? null : FULL_WINDOW_TOKENS;
}
