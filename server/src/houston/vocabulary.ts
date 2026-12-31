/**
 * The names a spoken command may say, for Whisper: heard without them, a
 * project or a tag comes out as the nearest common word, and the model then
 * has nothing to match. Read on this Mac and given to its own transcriber.
 */
import { basename } from 'node:path';
import { desc, ne } from 'drizzle-orm';
import type { OrbitalDb } from '../db/database.js';
import { harnessTemplates, sessions, tags } from '../db/schema.js';
import { inTemporary } from './routes.js';

/** Whisper reads only the end of a long prompt, so past this the user's own vocabulary would fall out of it. */
const NAMES_MAX_CHARS = 400;
/** How many of the newest sessions are looked through for the projects in use. */
const ROWS_READ = 200;

/** Names in the order given, once each, as many as fit. */
export function joinNames(names: readonly string[]): string {
  const seen = new Set<string>();
  let out = '';
  for (const raw of names) {
    const name = raw.trim();
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    const next = out ? `${out}, ${name}` : name;
    if (next.length > NAMES_MAX_CHARS) break;
    out = next;
  }
  return out;
}

export function commandNames(db: OrbitalDb): string {
  const folders = db.select({ cwd: sessions.cwd }).from(sessions).where(ne(sessions.cwd, ''))
    .orderBy(desc(sessions.lastAt)).limit(ROWS_READ).all()
    .filter(({ cwd }) => !inTemporary(cwd)).map(({ cwd }) => basename(cwd));
  return joinNames([
    'Houston', 'harness', 'Opus', 'Sonnet', 'Haiku',
    ...db.select({ name: tags.name }).from(tags).all().map((t) => t.name),
    ...db.select({ name: harnessTemplates.name }).from(harnessTemplates).all().map((t) => t.name),
    ...folders,
  ]);
}
