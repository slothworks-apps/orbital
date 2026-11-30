/**
 * The sessions an update restart cut off, continued by the next server (spec
 * 2026-10-20-update-restart-keeps-sessions-design § 2). The app asks for the
 * list just before it quits; the next server takes it once at start. A list
 * older than `RESUME_MAX_AGE_MS` belongs to a restart that did not happen as
 * planned, and is dropped rather than sent hours later.
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const RESUME_FILE = 'resume-after-restart.json';
export const RESUME_MAX_AGE_MS = 10 * 60 * 1000;
/** What each continued session is sent, as a turn the user can read. */
export const RESUME_PROMPT =
  'Orbital restarted to install an update while this turn was running. Continue where you left off.';

export function writeResumeList(dataDir: string, ids: string[], now = Date.now()): void {
  writeFileSync(join(dataDir, RESUME_FILE), `${JSON.stringify({ at: now, ids })}\n`);
}

/** The list a restart left, once: the file is gone after this, whatever it held. */
export function takeResumeList(dataDir: string, now = Date.now()): string[] {
  const path = join(dataDir, RESUME_FILE);
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    return [];
  }
  rmSync(path, { force: true });
  try {
    const parsed = JSON.parse(raw) as { at?: unknown; ids?: unknown };
    if (typeof parsed.at !== 'number' || now - parsed.at > RESUME_MAX_AGE_MS || now < parsed.at) return [];
    if (!Array.isArray(parsed.ids)) return [];
    return [...new Set(parsed.ids.filter((id): id is string => typeof id === 'string' && id.length > 0))];
  } catch {
    return [];
  }
}
