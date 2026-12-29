/**
 * The transcriber (spec 2026-12-29-voice-dictation-design → Transcription on
 * the Mac): whisper.cpp's `whisper-server`, fetched by `AssetStore`, started
 * on demand on a free local port and stopped after `IDLE_STOP_MS` without a
 * recording, when the model changes, and on `stop`, which Orbital's server calls when it
 * closes.
 *
 * Every request carries its own language and vocabulary prompt: the
 * release `TRANSCRIBER` is built from reads both on `/inference` and returns to the command line's
 * values after each, so a change of language needs no restart. `-l` on the
 * command line is only the fallback for a request without one.
 */
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { createServer } from 'node:net';
import { IDLE_STOP_MS, type DictationModel } from '@orbital/shared/dictation';
import { MODELS, TRANSCRIBER, VAD_MODEL } from './assets.js';
import type { AssetStore } from './download.js';
import { dropHallucinations } from './hallucinations.js';

/** How long a model may take to load before the start counts as failed. */
const READY_TIMEOUT_MS = 60_000;
/** The wait between two looks at `/health` while the model loads. */
const HEALTH_POLL_MS = 150;
/** The process's language when a request names none; every request here names one. */
const FALLBACK_LANGUAGE = 'auto';

type SpawnImpl = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

/** Why a transcription failed: the process went away, never got ready, was stopped, or refused the recording. */
export type TranscriberErrorCode = 'exited' | 'unready' | 'stopped' | 'inference';

export class TranscriberError extends Error {
  constructor(
    readonly code: TranscriberErrorCode,
    detail?: string,
  ) {
    super(detail ? `${code}: ${detail}` : code);
  }
}

type Run = {
  model: DictationModel;
  proc: ChildProcess | null;
  port: number;
  /** Stopped by `stop`, or the process has exited: nothing waits for it any longer. */
  over: boolean;
  /** Settles once the model is loaded; shared by everyone who asked while it started. */
  ready: Promise<void>;
};

/** A port on 127.0.0.1 nobody listens on right now. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class DictationEngine {
  private run: Run | null = null;
  private idle: NodeJS.Timeout | null = null;

  constructor(
    private readonly store: Pick<AssetStore, 'path'>,
    private readonly spawnImpl: SpawnImpl = spawn,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  /** Starts loading `model` without waiting for it, so it loads while the user speaks. */
  warm(model: DictationModel): void {
    this.ensure(model).catch(() => {});
  }

  /** The text of `wav`, without the endings Whisper invents for silence. */
  async transcribe(model: DictationModel, wav: Buffer, opts: { language: string; prompt: string }): Promise<string> {
    const run = await this.ensure(model);
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'dictation.wav');
    form.append('response_format', 'verbose_json');
    form.append('temperature', '0');
    // Always sent, even empty: a request that fails early leaves its own values behind for the next.
    form.append('language', opts.language);
    form.append('prompt', opts.prompt);
    try {
      let res: Response;
      try {
        res = await this.fetchImpl(`http://127.0.0.1:${run.port}/inference`, { method: 'POST', body: form });
      } catch (err) {
        throw run.over ? new TranscriberError('exited') : new TranscriberError('inference', String(err));
      }
      if (!res.ok) throw new TranscriberError('inference', `status ${res.status}`);
      const body = (await res.json()) as { error?: string; text?: string; segments?: { text: string }[] };
      if (body.error) throw new TranscriberError('inference', body.error);
      return dropHallucinations(body.segments ?? [{ text: body.text ?? '' }]);
    } finally {
      if (this.run === run) this.touch();
    }
  }

  /** Whether a transcriber process is up, loading or loaded. */
  running(): boolean {
    return this.run?.proc != null;
  }

  /** Stops the process, if any; calls waiting for its start are rejected. */
  stop(): void {
    const run = this.forget();
    if (!run || run.over) return;
    run.over = true;
    run.proc?.kill();
  }

  /** Lets go of the current run and its idle timer, and returns it. */
  private forget(): Run | null {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    const run = this.run;
    this.run = null;
    return run;
  }

  private ensure(model: DictationModel): Promise<Run> {
    if (this.run?.model !== model) {
      this.stop();
      this.run = this.start(model);
    }
    this.touch();
    const run = this.run;
    return run.ready.then(() => run);
  }

  private start(model: DictationModel): Run {
    const run: Run = { model, proc: null, port: 0, over: false, ready: Promise.resolve() };
    run.ready = (async () => {
      const port = await freePort();
      if (run.over) throw new TranscriberError('stopped');
      const args = [
        '--host', '127.0.0.1',
        '--port', String(port),
        '-m', this.store.path(MODELS[model]),
        '--vad',
        '--vad-model', this.store.path(VAD_MODEL),
        '-l', FALLBACK_LANGUAGE,
      ];
      const proc = this.spawnImpl(this.store.path(TRANSCRIBER), args, { stdio: ['ignore', 'ignore', 'pipe'] });
      run.proc = proc;
      run.port = port;
      proc.stderr?.resume();
      const ended = new Promise<never>((_, reject) => {
        const end = (error: TranscriberError) => {
          run.over = true;
          if (this.run === run) this.forget();
          reject(error);
        };
        // `on`, not `once`: a failed kill emits `error` again, and an unheard `error` throws.
        proc.on('error', (err) => end(new TranscriberError('exited', err.message)));
        proc.once('exit', (code, signal) => end(new TranscriberError('exited', `code ${code}, signal ${signal}`)));
      });
      // The process may exit long after its start has settled; nothing waits on this then.
      ended.catch(() => {});
      await Promise.race([ended, this.waitHealthy(run)]);
    })();
    // A failed start is let go: its process, if any, is killed and the next call starts afresh.
    run.ready.catch(() => {
      if (this.run === run) this.stop();
    });
    return run;
  }

  /** Resolves once `/health` answers ok; gives up when the run is over or after `READY_TIMEOUT_MS`. */
  private async waitHealthy(run: Run): Promise<void> {
    const deadline = Date.now() + READY_TIMEOUT_MS;
    while (!run.over) {
      try {
        const res = await this.fetchImpl(`http://127.0.0.1:${run.port}/health`);
        if (res.ok) return;
      } catch {
        // Not listening yet.
      }
      if (Date.now() >= deadline) throw new TranscriberError('unready');
      await sleep(HEALTH_POLL_MS);
    }
    throw new TranscriberError('stopped');
  }

  private touch(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => this.stop(), IDLE_STOP_MS);
    this.idle.unref();
  }
}
