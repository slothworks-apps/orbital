import { join } from 'node:path';
import { AUTO_COMPACT_CLAUDE, FULL_WINDOW_TOKENS, parseAutoCompact } from '@orbital/shared/autoCompact';
import { claudeJsonPathFor } from '../../claudeDirs/paths.js';
import { readObject } from '../../mcp/mcpjson.js';
import { settingsSources } from '../../runner/hookCommand.js';

/** The windows a settings file names, for every model or for one (where `/autocompact` saves it). */
function namedWindows(settings: Record<string, unknown> | null): unknown[] {
  const perModel = settings?.modelSettings;
  const models = perModel && typeof perModel === 'object' ? Object.values(perModel) : [];
  return [settings, ...models]
    .map((m) => (m && typeof m === 'object' ? (m as Record<string, unknown>).autoCompactWindow : undefined))
    .filter((w) => w !== undefined);
}

const namesWindow = (settings: Record<string, unknown> | null): boolean => namedWindows(settings).length > 0;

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
 * `atMost` bounds all of it: the sooner of the two holds.
 */
export function autoCompactWindowFor(setting: string | null | undefined, claudeDir: string, cwd: string, atMost: number | null = null): number | null {
  const choice = parseAutoCompact(setting);
  if (typeof choice === 'number') return atMost === null ? choice : Math.min(choice, atMost);
  const named = settingsSources(cwd, claudeDir).flatMap(namedWindows);
  if (atMost !== null) return Math.min(atMost, ...named.filter((w) => typeof w === 'number'));
  return choice === AUTO_COMPACT_CLAUDE || named.length > 0 ? null : FULL_WINDOW_TOKENS;
}
