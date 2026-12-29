/**
 * Fetches what dictation needs into `<dataDir>/dictation/` and says how far
 * it got (spec 2026-12-29-voice-dictation-design → Transcription on the Mac).
 *
 * Each asset streams into `<name>.part` while its SHA-256 is computed, and is
 * renamed into place only when the hash matches the pinned one; a part never
 * counts as downloaded. The hash it was verified against is kept beside it
 * in `<name>.sha256`, so a file pinned to an older hash shows as outdated.
 *
 * Written with Node's fetch and fs streams only: they set no
 * `com.apple.quarantine` attribute, and macOS kills a quarantined
 * whisper-server.
 */
import { createHash } from 'node:crypto';
import { createWriteStream, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import type { DictationModel, DictationStatus } from '@orbital/shared/dictation';
import { MODELS, TRANSCRIBER, assetsFor, type DictationAsset } from './assets.js';

type Assets = DictationStatus['assets'];
/** Why a download failed: the network, the bytes that came, or the disk they went to. */
type DownloadErrorCode = 'network' | 'checksum' | 'disk';

class DownloadError extends Error {
  constructor(
    readonly code: DownloadErrorCode,
    /** What the error log keeps beside the code: an HTTP status, the cause's words. */
    readonly info: { status?: number; cause?: string } = {},
  ) {
    super(info.cause ? `${code}: ${info.cause}` : info.status !== undefined ? `${code}: HTTP ${info.status}` : code);
  }
}

/** A download that failed, with what the code alone does not say, for the error log. */
export type DownloadFailure = {
  model: DictationModel;
  code: DownloadErrorCode;
  /** The asset being fetched when it failed; null when the directory itself could not be made. */
  asset: string | null;
  url: string | null;
  /** The HTTP status of an answer that was not ok. */
  status?: number;
  /** Bytes of that asset received before it failed, and how many were expected. */
  received: number;
  expected: number | null;
  /** The underlying error's words. */
  cause: string;
};

const causeOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

type Run = {
  model: DictationModel;
  controller: AbortController;
  /** Bytes of the asset being fetched so far; finished ones are counted from the disk. */
  current: number;
};

export type AssetStoreOptions = {
  /** A local whisper-server (`transcriberOverride`) used in place of `TRANSCRIBER`, never fetched. */
  transcriber?: string | null;
  /** Told of every download that failed (not one cancelled), with its reason: the server records it. */
  onFailure?: (failure: DownloadFailure) => void;
};

export class AssetStore {
  private run: Run | null = null;
  private failure: { model: DictationModel; error: DownloadErrorCode } | null = null;
  /** The last run, settled: a new one waits for it, so two never write the same part. */
  private settling: Promise<void> = Promise.resolve();

  constructor(
    private readonly dir: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly options: AssetStoreOptions = {},
  ) {
    this.removeParts();
  }

  /** Where `asset` lives once downloaded. */
  path(asset: DictationAsset): string {
    if (asset.name === TRANSCRIBER.name && this.options.transcriber) return this.options.transcriber;
    return join(this.dir, asset.name);
  }

  /** How far what `model` needs has got, in bytes across all of it. */
  state(model: DictationModel): Assets {
    const needed = this.needed(model);
    const total = needed.reduce((sum, asset) => sum + asset.bytes, 0);
    const onDisk = needed.map((asset) => ({ asset, state: this.onDisk(asset) }));
    let received = onDisk.reduce((sum, { asset, state }) => sum + (state === 'present' ? asset.bytes : 0), 0);

    if (this.run?.model === model) {
      received += this.run.current;
      return { state: 'downloading', received, total };
    }
    if (this.failure?.model === model) return { state: 'failed', received, total, error: this.failure.error };
    if (onDisk.some(({ state }) => state === 'missing')) return { state: 'missing', received, total };
    if (onDisk.some(({ state }) => state === 'outdated')) return { state: 'outdated', received, total };
    return { state: 'present', received, total };
  }

  /** Fetches whatever `model` needs that is missing or outdated; a download of another model is cancelled. */
  start(model: DictationModel): void {
    if (this.run?.model === model) return;
    this.cancel();
    this.failure = null;
    const run: Run = { model, controller: new AbortController(), current: 0 };
    this.run = run;
    this.settling = this.settling.then(() => this.download(run));
  }

  /** Stops the download under way; its part is deleted and nothing counts as failed. */
  cancel(): void {
    this.run?.controller.abort();
    this.run = null;
  }

  /** Deletes `model`'s file; the transcriber and the voice-activity model stay, both models use them. */
  remove(model: DictationModel): void {
    if (this.run?.model === model) this.cancel();
    if (this.failure?.model === model) this.failure = null;
    const file = this.path(MODELS[model]);
    rmSync(file, { force: true });
    rmSync(sidecar(file), { force: true });
  }

  private needed(model: DictationModel): DictationAsset[] {
    return assetsFor(model).filter((asset) => !(asset.name === TRANSCRIBER.name && this.options.transcriber));
  }

  /** Present only when the file is there and was verified against the hash pinned now. */
  private onDisk(asset: DictationAsset): 'present' | 'outdated' | 'missing' {
    const file = this.path(asset);
    if (!existsSync(file)) return 'missing';
    let verified: string;
    try {
      verified = readFileSync(sidecar(file), 'utf8').trim();
    } catch {
      return 'missing';
    }
    return verified === asset.sha256 ? 'present' : 'outdated';
  }

  private async download(run: Run): Promise<void> {
    const { signal } = run.controller;
    let fetching: DictationAsset | null = null;
    try {
      asDiskError(() => mkdirSync(this.dir, { recursive: true }));
      for (const asset of this.needed(run.model)) {
        if (signal.aborted) return;
        if (this.onDisk(asset) === 'present') continue;
        fetching = asset;
        await this.fetchOne(asset, run);
      }
    } catch (err) {
      if (!signal.aborted && this.run === run) {
        const code = errorCode(err);
        this.failure = { model: run.model, error: code };
        this.options.onFailure?.({
          model: run.model,
          code,
          asset: fetching?.name ?? null,
          url: fetching?.url ?? null,
          ...(err instanceof DownloadError && err.info.status !== undefined ? { status: err.info.status } : {}),
          received: run.current,
          expected: fetching?.bytes ?? null,
          cause: err instanceof DownloadError ? (err.info.cause ?? err.message) : causeOf(err),
        });
      }
    } finally {
      if (this.run === run) this.run = null;
    }
  }

  private async fetchOne(asset: DictationAsset, run: Run): Promise<void> {
    const { signal } = run.controller;
    const file = this.path(asset);
    const part = `${file}.part`;
    const hash = createHash('sha256');
    run.current = 0;
    try {
      const response = await this.fetchImpl(asset.url, { signal }).catch((err: unknown) => {
        throw new DownloadError('network', { cause: causeOf(err) });
      });
      if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => {});
        throw new DownloadError('network', { status: response.status, ...(response.body ? {} : { cause: 'no body' }) });
      }
      const verify = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          run.current += chunk.length;
          // More than the pinned size can never match: stop before it fills the disk.
          if (run.current > asset.bytes) return callback(new DownloadError('checksum', { cause: `more than the pinned ${asset.bytes} bytes` }));
          hash.update(chunk);
          callback(null, chunk);
        },
      });
      // A write error (ENOSPC, EACCES…) is the disk's, whatever pipeline rethrows it as.
      let writeFailed: Error | null = null;
      const out = createWriteStream(part).once('error', (err) => {
        writeFailed = err;
      });
      await pipeline(Readable.fromWeb(response.body as WebReadableStream), verify, out, { signal }).catch((err) => {
        throw writeFailed ? new DownloadError('disk', { cause: causeOf(writeFailed) }) : err;
      });
      const digest = hash.digest('hex');
      if (digest !== asset.sha256) throw new DownloadError('checksum', { cause: `sha256 ${digest}, pinned ${asset.sha256}` });

      asDiskError(() => {
        if (asset.executable) chmodSync(part, 0o755);
        // Sidecar out first: a file left without one counts as missing, never as present.
        rmSync(sidecar(file), { force: true });
        renameSync(part, file);
        // Through a part of its own, so a sidecar is whole or absent.
        writeFileSync(`${sidecar(file)}.part`, asset.sha256);
        renameSync(`${sidecar(file)}.part`, sidecar(file));
      });
      run.current = 0;
    } catch (err) {
      rmSync(part, { force: true });
      throw err;
    }
  }

  /** Parts left by a run that never finished: an interrupted download starts over. */
  private removeParts(): void {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      return;
    }
    for (const name of names) if (name.endsWith('.part')) rmSync(join(this.dir, name), { force: true });
  }
}

function sidecar(file: string): string {
  return `${file}.sha256`;
}

/** Runs `write`, any error it throws reported as the disk's. */
function asDiskError(write: () => void): void {
  try {
    write();
  } catch (err) {
    throw new DownloadError('disk', { cause: causeOf(err) });
  }
}

/** Errors from the disk are tagged where they arise; anything untagged broke the stream from the network. */
function errorCode(err: unknown): DownloadErrorCode {
  return err instanceof DownloadError ? err.code : 'network';
}
