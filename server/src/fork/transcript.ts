/**
 * A fork that moves to another member (spec 2026-11-29-fork-and-handoff-design
 * § On another device; adr a-fork-moves-as-the-sdks-own-fork-over-a-memory-store):
 * the original's transcript arrives as bytes, is staged here, and is forked
 * by the SDK's own `forkSession` over an in-memory store — fresh uuids and a
 * new id, nothing written under the original's id. Only the fork's file is
 * written, where the CLI resumes it from.
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { forkSession as sdkForkSession } from '@anthropic-ai/claude-agent-sdk';
import { TRANSCRIPT_PUT_MAX_BYTES, TRANSCRIPT_REF } from '@orbital/shared/remote/messages';

/** A staged transcript no fork-in claimed within this long is dropped. */
export const STAGED_MAX_AGE_MS = 60 * 60 * 1000;
/** All staged transcripts together: a member cannot fill the disk with uploads nobody claims. */
export const STAGED_MAX_TOTAL_BYTES = 4 * TRANSCRIPT_PUT_MAX_BYTES;

export type ForkSessionFn = typeof sdkForkSession;

/** Transcripts sent by a member, each under a ref of its own until a fork-in takes it. */
export class TranscriptStaging {
  constructor(private readonly dir: string, private readonly now: () => number = Date.now) {}

  /** Whether `bytes` more would still fit under `STAGED_MAX_TOTAL_BYTES`, once the stale are gone. */
  fits(bytes: number): boolean {
    return this.prune() + bytes <= STAGED_MAX_TOTAL_BYTES;
  }

  /**
   * Stores the bytes and answers a ref of its own, `<64 hex>.jsonl`: two
   * forks of the same unchanged transcript are two staged files, so the
   * first fork-in to take one does not leave the other with nothing. Null
   * when it would not fit.
   */
  stage(bytes: Uint8Array): { ref: string; bytes: number } | null {
    mkdirSync(this.dir, { recursive: true });
    if (!this.fits(bytes.length)) return null;
    const ref = `${randomBytes(32).toString('hex')}.jsonl`;
    writeFileSync(join(this.dir, ref), bytes);
    return { ref, bytes: bytes.length };
  }

  /** The staged bytes, removed as they are read; null for a ref that names nothing. */
  take(ref: string): Buffer | null {
    if (!TRANSCRIPT_REF.test(ref)) return null;
    const path = join(this.dir, ref);
    let bytes: Buffer;
    try {
      bytes = readFileSync(path);
    } catch {
      return null;
    }
    rmSync(path, { force: true });
    return bytes;
  }

  /** Drops what is too old; answers the bytes still staged. */
  private prune(): number {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      return 0;
    }
    let total = 0;
    for (const name of names) {
      const path = join(this.dir, name);
      const st = statSync(path, { throwIfNoEntry: false });
      if (!st) continue;
      if (this.now() - st.mtimeMs > STAGED_MAX_AGE_MS) rmSync(path, { force: true });
      else total += st.size;
    }
    return total;
  }
}

/** The JSONL lines of a transcript as entries; a line that does not parse is left out, as the CLI skips it. */
export function transcriptEntries(bytes: Uint8Array): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const line of Buffer.from(bytes).toString('utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const entry: unknown = JSON.parse(line);
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) out.push(entry as Record<string, unknown>);
    } catch {
      // A torn last line, as a live transcript can end with.
    }
  }
  return out;
}

/** The session id the entries carry, the first one that names any. */
export function sessionIdOf(entries: Record<string, unknown>[]): string | null {
  for (const entry of entries) if (typeof entry.sessionId === 'string') return entry.sessionId;
  return null;
}

/** `<projectsDir>/<some project>/<id>.jsonl`, for a session not indexed yet; null when no project folder holds it. */
export function findTranscript(projectsDir: string, id: string): string | null {
  let projects: string[];
  try {
    projects = readdirSync(projectsDir);
  } catch {
    return null;
  }
  for (const project of projects) {
    const path = join(projectsDir, project, `${id}.jsonl`);
    if (statSync(path, { throwIfNoEntry: false })?.isFile()) return path;
  }
  return null;
}

/** A project directory name the fork may be written under: one plain segment. */
export function safeProjectKey(key: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(key) && key !== '.' && key !== '..';
}

/**
 * Forks the entries of session `sourceId` as a session in `cwd` and writes
 * the fork under `projectsDir`: `<projectsDir>/<cwd key>/<new id>.jsonl`.
 * Each entry's `cwd` becomes the new one: the indexer reads a session's
 * folder from its transcript, and the original's is a path on another
 * machine. Answers the new id and the file written.
 */
export async function forkInto(
  entries: Record<string, unknown>[],
  sourceId: string,
  cwd: string,
  projectsDir: string,
  forkSessionFn: ForkSessionFn = sdkForkSession,
): Promise<{ sessionId: string; path: string }> {
  const moved = entries.map((e) => (typeof e.cwd === 'string' ? { ...e, cwd } : e));
  const written: Record<string, unknown>[] = [];
  let projectKey: string | null = null;
  const { sessionId } = await forkSessionFn(sourceId, {
    dir: cwd,
    sessionStore: {
      load: (key) => Promise.resolve(key.sessionId === sourceId && !key.subpath ? moved as never : null),
      append: (key, batch) => {
        // Subagent files are not part of a fork: only the main transcript carries over.
        if (!key.subpath) {
          projectKey = key.projectKey;
          written.push(...(batch as Record<string, unknown>[]));
        }
        return Promise.resolve();
      },
    },
  });
  if (!projectKey || written.length === 0) throw new Error('the fork came back empty');
  if (!safeProjectKey(projectKey)) throw new Error('the fork named an unexpected project directory');
  const dir = join(projectsDir, projectKey);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${randomUUID()}.tmp`);
  const path = join(dir, `${sessionId}.jsonl`);
  writeFileSync(tmp, written.map((e) => JSON.stringify(e)).join('\n') + '\n');
  // Renamed into place in one step: the watcher never reads half a file.
  renameSync(tmp, path);
  return { sessionId, path };
}
