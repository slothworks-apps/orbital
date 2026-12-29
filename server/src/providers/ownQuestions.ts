import { DEFAULT_PROVIDER } from '@orbital/shared/providers';
import { eq } from 'drizzle-orm';
import type { OrbitalDb } from '../db/database.js';
import { sessions } from '../db/schema.js';
import { profileOf } from './profiles.js';
import type { ProviderRegistry } from './registry.js';
import type { HelperQuery } from './types.js';

/** Asks a session's own provider; the text of the answer, or a rejection with the sentence that says why there is none. */
export type AskProvider = (query: OwnQuestion) => Promise<string>;

export interface OwnQuestion extends Omit<HelperQuery, 'claudeDirId' | 'copyOf'> {
  /** Asks a copy of the session's conversation. */
  ofConversation?: boolean;
}

/**
 * Where Orbital's own questions about a session go: to the session's provider
 * under its profile, never to another's
 * (adr orbitals-own-questions-go-to-the-sessions-provider). Null for one of
 * Claude's, which is asked in Orbital's own ways.
 */
export function ownQuestions(
  db: OrbitalDb, providers: Pick<ProviderRegistry, 'driver' | 'has' | 'capabilitiesOf' | 'refusal'>,
): (sessionId: string) => AskProvider | null {
  return (sessionId) => {
    const row = db.select({ provider: sessions.provider, claudeDirId: sessions.claudeDirId, providerSessionId: sessions.providerSessionId })
      .from(sessions).where(eq(sessions.id, sessionId)).get();
    if (!row || row.provider === DEFAULT_PROVIDER) return null;
    const refusal = providers.refusal(row.provider, 'A question of Orbital\'s own', 'helperQueries');
    if (refusal) throw refusal;
    const driver = providers.driver(row.provider, 'A question of Orbital\'s own');
    return async ({ ofConversation, ...query }) => {
      if (ofConversation && row.providerSessionId === null) throw new Error('The conversation has not begun yet.');
      if (!driver.helperQuery) throw new Error(`${driver.name} has no way to answer Orbital's own questions.`);
      const answer = await driver.helperQuery({
        ...query, ...profileOf(row), ...(ofConversation ? { copyOf: row.providerSessionId! } : {}),
      });
      if (!answer.ok) throw new Error(answer.error);
      return answer.text;
    };
  };
}
