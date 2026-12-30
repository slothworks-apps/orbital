import { DEFAULT_PROVIDER } from '@orbital/shared/providers';
import { startMode } from '../providers/modes.js';
import type { ProviderRegistry } from '../providers/registry.js';
import type { SessionRow } from '../types.js';

/**
 * The permission mode a session of `provider` starts in, from the word stored
 * for it or asked for (`startMode`). Without a word it is the user's default,
 * which is a mode of Claude's; another provider's session takes its own
 * provider's. Without a driver nothing starts, and the word is only shown.
 */
export function launchMode(
  ctx: { runner: { providers: Pick<ProviderRegistry, 'modesOf'> }; settings: { get(key: string): string | null | undefined } },
  provider: string,
  word: string | null | undefined,
): string {
  const modes = ctx.runner.providers.modesOf(provider);
  if (!modes) return word ?? '';
  return startMode(modes, word || (provider === DEFAULT_PROVIDER ? ctx.settings.get('default_permission_mode') : null));
}

/** What a resume of a row's session names beside its mode and model: whose it is, and what only that provider reads. */
export function resumeOn(row: Pick<SessionRow, 'provider' | 'provider_session_id' | 'effort'>): {
  provider: string; effort?: string; providerSessionId?: string;
} {
  return {
    provider: row.provider,
    ...(row.effort !== null ? { effort: row.effort } : {}),
    ...(row.provider_session_id !== null ? { providerSessionId: row.provider_session_id } : {}),
  };
}
