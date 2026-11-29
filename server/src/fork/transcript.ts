/**
 * A fork that moves to another member (spec 2026-11-29-fork-and-handoff-design
 * § On another device): the original's transcript arrives as bytes, is staged
 * here, and is forked by the SDK's own `forkSession` over an in-memory store —
 * fresh uuids and a new id, nothing written under the original's id. Only the
 * fork's file is written, where the CLI resumes it from.
 */

import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { forkSession as sdkForkSession } from '@anthropic-ai/claude-agent-sdk';
import { TRANSCRIPT_REF } from '@orbital/shared/remote/messages';

/** A staged transcript no fork-in claimed within this long is dropped. */
export const STAGED_MAX_AGE_MS = 60 * 60 * 1000;

export type ForkSessionFn = typeof sdkForkSession;

/** Transcripts sent by a member, kept by their hash until a fork-in takes one. */
export class TranscriptStaging {
  constructor(private readonly dir: string, private readonly now: () => number = Date.now) {}

  /** Stores the bytes and answers their ref, `<sha256>.jsonl`. */
  stage(bytes: Uint8Array): { ref: string; bytes: number } {
    mkdirSync(this.dir, { recursive: true });
    this.prune();
    const ref = `${createHash('sha256').update(bytes).digest('hex')}.jsonl`;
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

  private prune(): void {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      return;
    }
    for (const name of names) {
      const path = join(this.dir, name);
      const at = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
      if (at !== undefined && this.now() - at > STAGED_MAX_AGE_MS) rmSync(path, { force: true });
    }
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

/**
 * Forks the entries of session `sourceId` as a session in `cwd` and writes
 * the fork under `projectsDir`: `<projectsDir>/<cwd key>/<new id>.jsonl`.
 * Answers the new id.
 */
export async function forkInto(
  entries: Record<string, unknown>[],
  sourceId: string,
  cwd: string,
  projectsDir: string,
  forkSessionFn: ForkSessionFn = sdkForkSession,
): Promise<string> {
  const written: Record<string, unknown>[] = [];
  let projectKey: string | null = null;
  const { sessionId } = await forkSessionFn(sourceId, {
    dir: cwd,
    sessionStore: {
      load: (key) => Promise.resolve(key.sessionId === sourceId && !key.subpath ? entries as never : null),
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
  if (!/^[A-Za-z0-9._-]+$/.test(projectKey)) throw new Error('the fork named an unexpected project directory');
  const dir = join(projectsDir, projectKey);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${randomUUID()}.tmp`);
  writeFileSync(tmp, written.map((e) => JSON.stringify(e)).join('\n') + '\n');
  // Renamed into place in one step: the watcher never reads half a file.
  renameSync(tmp, join(dir, `${sessionId}.jsonl`));
  return sessionId;
}
