import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import type { ImageWriter } from '../images/store.js';
import { CHAIN_TYPES } from './liveBranch.js';
import { parseTranscriptLine, questionAnswersOf, storedImage, type TranscriptEntry } from './parser.js';
import { readTranscriptBranch, type BranchRead } from './rewind.js';

/** How much is read at once: between two of them a `warm` lets other requests in. */
const CHUNK_BYTES = 8 * 1024 * 1024;
/** The last bytes before the place reading stopped at: still there, the file was only appended to. */
const GUARD_BYTES = 256;
const NEWLINE = 0x0a;
/** The CLI's logs of its own requests: a quarter of a large transcript, and nothing of the conversation. */
const REQUEST_LOG = Buffer.from('{"type":"api-request-blob"');

interface Held {
  ino: number;
  /** Where the last whole line ends. */
  offset: number;
  guard: Buffer;
  entries: TranscriptEntry[];
  /** Of the file `value` was read from. */
  stamp: string;
  value: BranchRead;
}

/** What the conversation needs of an entry: its images stored rather than held, and no second copy of a result. */
function slim(e: TranscriptEntry, images: ImageWriter | undefined): TranscriptEntry | null {
  if (!CHAIN_TYPES.has(e.type)) return null;
  if (e.type === 'progress') return { type: e.type, uuid: e.uuid, parentUuid: e.parentUuid, isSidechain: e.isSidechain };
  if (e.toolUseResult !== undefined) {
    const answers = questionAnswersOf(e.toolUseResult);
    if (answers) e.toolUseResult = { answers };
    else delete e.toolUseResult;
  }
  const withoutBytes = (content: unknown): void => {
    if (!Array.isArray(content)) return;
    content.forEach((block, i) => {
      if (block?.type === 'image') content[i] = storedImage(block, images);
      else if (block?.type === 'tool_result') withoutBytes(block.content);
    });
  };
  withoutBytes(e.message?.content);
  withoutBytes((e.attachment as { prompt?: unknown } | undefined)?.prompt);
  return e;
}

/**
 * Transcripts as their live branch, each read whole once and after that only
 * where the CLI appended to it. Some are hundreds of megabytes, nearly all
 * of it images, and the one being read on a phone is usually the one being
 * written: reading it whole again for every new message held the server for
 * seconds each time.
 *
 * What it returns is shared between callers, so nothing may change it.
 */
export class TranscriptReader {
  private held = new Map<string, Held>();
  private warming = new Map<string, Promise<void>>();

  constructor(private readonly max: number, private readonly images?: ImageWriter) {}

  /** The file's live branch. Throws when it cannot be read. */
  read(path: string): BranchRead {
    const steps = this.steps(path);
    let step = steps.next();
    while (!step.done) step = steps.next();
    return step.value;
  }

  /** Reads the file a part at a time, so that `read` after it has next to nothing to do. */
  async warm(path: string): Promise<void> {
    const running = this.warming.get(path);
    if (running) return running;
    const run = (async () => {
      const steps = this.steps(path);
      while (!steps.next().done) await new Promise((resolve) => setImmediate(resolve));
    })().finally(() => this.warming.delete(path));
    this.warming.set(path, run);
    return run;
  }

  /** The next read starts from the beginning of the file, and stores its images again. */
  forget(path: string): void {
    this.held.delete(path);
  }

  private *steps(path: string): Generator<void, BranchRead> {
    const fd = openSync(path, 'r');
    try {
      const st = fstatSync(fd);
      const stamp = `${st.size}:${st.mtimeMs}`;
      const known = this.held.get(path);
      if (known && known.stamp === stamp && known.ino === st.ino) {
        this.keep(path, known);
        return known.value;
      }
      const from = known && known.ino === st.ino && appendedTo(fd, st.size, known) ? known : null;
      const entries = from ? from.entries.slice() : [];
      let offset = from ? from.offset : 0;
      let rest: Buffer = Buffer.alloc(0);
      const take = (line: Buffer): void => {
        if (line.subarray(0, REQUEST_LOG.length).equals(REQUEST_LOG)) return;
        const entry = parseTranscriptLine(line.toString('utf8'));
        const kept = entry && slim(entry, this.images);
        if (kept) entries.push(kept);
      };
      let at = offset;
      while (at < st.size) {
        const chunk = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, st.size - at));
        const got = readSync(fd, chunk, 0, chunk.length, at);
        if (got === 0) break;
        at += got;
        const bytes = rest.length ? Buffer.concat([rest, chunk.subarray(0, got)]) : chunk.subarray(0, got);
        let start = 0;
        for (let end = bytes.indexOf(NEWLINE); end !== -1; end = bytes.indexOf(NEWLINE, start)) {
          take(bytes.subarray(start, end));
          start = end + 1;
        }
        offset += start;
        rest = bytes.subarray(start);
        if (at < st.size) yield;
      }
      const whole = entries.length;
      // A last line without its newline may still be being written: shown if it reads, and read again next time.
      if (rest.length) take(rest);
      const value = readTranscriptBranch(entries, this.images);
      entries.length = whole;
      this.keep(path, { ino: st.ino, offset, guard: bytesBefore(fd, offset), entries, stamp, value });
      return value;
    } finally {
      closeSync(fd);
    }
  }

  private keep(path: string, held: Held): void {
    this.held.delete(path);
    this.held.set(path, held);
    while (this.held.size > this.max) this.held.delete(this.held.keys().next().value as string);
  }
}

function bytesBefore(fd: number, offset: number): Buffer {
  const length = Math.min(GUARD_BYTES, offset);
  const bytes = Buffer.alloc(length);
  return bytes.subarray(0, readSync(fd, bytes, 0, length, offset - length));
}

const appendedTo = (fd: number, size: number, held: Held): boolean =>
  size >= held.offset && bytesBefore(fd, held.offset).equals(held.guard);
