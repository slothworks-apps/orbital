import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import { and, eq } from 'drizzle-orm';
import type { OrbitalDb } from '../db/database.js';
import { sessions, sweptSessions } from '../db/schema.js';
import type { TerminalSession } from '../providers/types.js';
import { regenerateRuleTags } from '../tags/rules.js';
import { derivedTitle } from '../transcript/parser.js';

export interface IndexedProfile {
  provider: string;
  claudeDirId: number;
  /** Whether a directory is configured: the profile takes over the sessions of one that is not. */
  isConfigured(claudeDirId: number): boolean;
  /** Nothing is written once this is aborted. */
  signal?: AbortSignal;
}

/** How many sessions are written before anything else gets its turn: the first listing has all there ever were. */
const SLICE = 100;

/**
 * Writes the sessions people have in another provider's programs into the
 * index, as the transcript indexer writes Claude Code's. Such a session has
 * the provider's own id here too, so that it is the same one however often it
 * is found, and stays away once it was swept. One that Orbital started, and
 * somebody went on with elsewhere, is the session it was. Answers with the id
 * of each, by the provider's; a swept one that has not moved since has none.
 */
export async function indexProviderSessions(
  db: OrbitalDb, found: readonly TerminalSession[], profile: IndexedProfile,
): Promise<Map<string, string>> {
  const known = new Map<string, string>();
  let ruleInputsChanged = false;
  for (let from = 0; from < found.length; from += SLICE) {
    if (from > 0) await yieldToEventLoop();
    if (profile.signal?.aborted) return known;
    if (indexSlice(db, found.slice(from, from + SLICE), profile, known)) ruleInputsChanged = true;
  }
  if (ruleInputsChanged) regenerateRuleTags(db);
  return known;
}

/** Adds what it found to `known`. Whether something the tag rules go by changed. */
function indexSlice(db: OrbitalDb, found: readonly TerminalSession[], profile: IndexedProfile, known: Map<string, string>): boolean {
  let ruleInputsChanged = false;
  db.transaction((tx) => {
    for (const session of found) {
      const { providerSessionId: theirs, name, firstPrompt, cwd, model } = session;
      const lastAt = Date.parse(session.updatedAt);
      const row = tx.select({
        id: sessions.id, source: sessions.source, claudeDirId: sessions.claudeDirId, title: sessions.title, titleSource: sessions.titleSource,
        cwd: sessions.cwd, lastAt: sessions.lastAt, relocatedOffset: sessions.relocatedOffset,
      }).from(sessions).where(and(eq(sessions.provider, profile.provider), eq(sessions.providerSessionId, theirs))).get();
      if (!row) {
        const swept = tx.select({ at: sweptSessions.sweptAt }).from(sweptSessions).where(eq(sweptSessions.id, theirs)).get();
        if (swept && lastAt <= swept.at) continue;
        if (swept) tx.delete(sweptSessions).where(eq(sweptSessions.id, theirs)).run();
        tx.insert(sessions).values({
          id: theirs, projectDir: '', cwd, source: 'terminal', provider: profile.provider, providerSessionId: theirs, claudeDirId: profile.claudeDirId,
          title: name ?? derivedTitle(firstPrompt), firstAt: Date.parse(session.createdAt), lastAt, resolvedModel: model,
        }).run();
        ruleInputsChanged = true;
        known.set(theirs, theirs);
        continue;
      }
      known.set(theirs, row.id);
      const adopted = row.claudeDirId !== profile.claudeDirId && !profile.isConfigured(row.claudeDirId);
      const terminals = row.source === 'terminal';
      const title = row.titleSource !== 'derived' ? row.title : terminals ? name ?? (row.title || derivedTitle(firstPrompt)) : row.title;
      // A session moved to another folder keeps the folder the move wrote.
      const inFolder = terminals && row.relocatedOffset === null ? cwd : row.cwd;
      if (!adopted && title === row.title && inFolder === row.cwd && (row.lastAt ?? 0) >= lastAt) continue;
      if (title !== row.title || inFolder !== row.cwd) ruleInputsChanged = true;
      tx.update(sessions).set({
        title, cwd: inFolder, lastAt: Math.max(row.lastAt ?? 0, lastAt),
        ...(adopted ? { claudeDirId: profile.claudeDirId } : {}),
        ...(terminals && model !== null ? { resolvedModel: model } : {}),
      }).where(eq(sessions.id, row.id)).run();
    }
  });
  return ruleInputsChanged;
}

/**
 * The provider's ids of its sessions that are in no profile there is: the
 * profile was removed, or its path changed. One of them that is found in a
 * profile is that one's.
 */
export function orphansOf(db: OrbitalDb, provider: string, configured: readonly number[]): string[] {
  return db.select({ id: sessions.providerSessionId, claudeDirId: sessions.claudeDirId }).from(sessions)
    .where(eq(sessions.provider, provider)).all()
    .flatMap(({ id, claudeDirId }) => (id !== null && !configured.includes(claudeDirId) ? [id] : []));
}
