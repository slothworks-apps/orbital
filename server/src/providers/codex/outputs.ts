import { randomUUID } from 'node:crypto';
import { closeSync, constants, ftruncateSync, lstatSync, mkdirSync, openSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';

/** A session's id is a directory's name here, so it must be one. */
const SAFE_ID = /^[\w-]+$/;

const PRIVATE_DIR = 0o700;
const PRIVATE_FILE = 0o600;

/** One file, new and held open: it is written through its descriptor alone, whatever its path comes to name. */
export class OutputFile {
  private fd: number | null;

  constructor(readonly path: string) {
    const { O_WRONLY, O_APPEND, O_CREAT, O_EXCL, O_NOFOLLOW } = constants;
    this.fd = openSync(path, O_WRONLY | O_APPEND | O_CREAT | O_EXCL | O_NOFOLLOW, PRIVATE_FILE);
  }

  append(text: string): void {
    if (this.fd === null) return;
    const bytes = Buffer.from(text);
    for (let at = 0; at < bytes.length;) at += writeSync(this.fd, bytes, at);
  }

  rewrite(text: string): void {
    if (this.fd === null) return;
    ftruncateSync(this.fd, 0);
    this.append(text);
  }

  close(): void {
    if (this.fd !== null) closeSync(this.fd);
    this.fd = null;
  }
}

/**
 * Where the output of Codex's background commands is kept for the output
 * view. The commands themselves must not be able to write there: Orbital
 * writes outside their sandbox, so one that could swap a file for a link
 * would have Orbital write wherever it points. That rules out the temporary
 * directory, which the workspace sandbox leaves writable.
 */
export class OutputFiles {
  /** Nothing outlives the server that ran the commands, so what an earlier one left is removed. */
  constructor(private readonly root: string) {
    this.remove(root);
  }

  /** Throws where none can be made. */
  create(sessionId: string): OutputFile {
    const dir = this.dirOf(sessionId);
    if (dir === null) throw new Error('not a session id');
    mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR });
    for (const made of [this.root, dir]) if (!lstatSync(made).isDirectory()) throw new Error(`${made} is not a directory`);
    return new OutputFile(join(dir, `${randomUUID()}.output`));
  }

  /** These sessions were deleted. */
  forget(sessionIds: readonly string[]): void {
    for (const id of sessionIds) {
      const dir = this.dirOf(id);
      if (dir !== null) this.remove(dir);
    }
  }

  private dirOf(sessionId: string): string | null {
    return SAFE_ID.test(sessionId) ? join(this.root, sessionId) : null;
  }

  private remove(dir: string): void {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      console.warn('orbital: the output of old commands could not be removed:', error);
    }
  }
}
