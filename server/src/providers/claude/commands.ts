import type { SessionCommand } from '../types.js';

/**
 * Keeps what the popup can use and drops what it cannot. Anything without a
 * name is not a command anyone could type, and the CLI's own `argumentHint`
 * is frequently `''` — an absent field says "none" more honestly.
 */
export function shapeCommands(raw: unknown[]): SessionCommand[] {
  const out: SessionCommand[] = [];
  for (const entry of raw) {
    const c = entry as { name?: unknown; description?: unknown; argumentHint?: unknown; aliases?: unknown };
    if (typeof c?.name !== 'string' || !c.name) continue;
    const aliases = Array.isArray(c.aliases) ? c.aliases.filter((a): a is string => typeof a === 'string') : [];
    out.push({
      name: c.name,
      description: typeof c.description === 'string' ? c.description : '',
      ...(typeof c.argumentHint === 'string' && c.argumentHint ? { argumentHint: c.argumentHint } : {}),
      ...(aliases.length ? { aliases } : {}),
    });
  }
  return out;
}
