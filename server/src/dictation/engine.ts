/**
 * The transcriber (spec 2026-12-29-voice-dictation-design → Transcription on
 * the Mac): whisper.cpp's `whisper-server`, fetched by `AssetStore`, started
 * on demand on a free local port, under a random request path, and stopped after `IDLE_STOP_MS` without a
 * recording, when the model changes, and on `stop`, which Orbital's server
 * calls when it closes.
 *
 * Calls for the model already running share its process. The Mac and the
 * phone may use different models: a call for another model waits until every
 * call before it has settled, and only then switches, so no call loses its
 * process to another's model.
 *
 * Every request carries its own language and vocabulary prompt: the
 * release `TRANSCRIBER` is built from reads both on `/inference` and returns
 * to the command line's values after each, so a change of language needs no
 * restart. `-l` on the command line is only the fallback for a request
 * without one.
 */
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { DICTATION_REQUEST_TIMEOUT_MS, IDLE_STOP_MS, type DictationModel } from '@orbital/shared/dictation';
import { MODELS, TRANSCRIBER, VAD_MODEL } from './assets.js';
import type { AssetStore } from './download.js';
import { dropHallucinations } from './hallucinations.js';

/** How long a model may take to load before the start counts as failed. */
const READY_TIMEOUT_MS = 60_000;
/** The wait between two looks at `/health` while the model loads. */
const HEALTH_POLL_MS = 150;
/** How long one look at `/health` may take. */
const HEALTH_REQUEST_TIMEOUT_MS = 2_000;
/**
 * How long one transcription may take: as long as the phone waits for its
 * text (`DICTATION_REQUEST_TIMEOUT_MS`), which gives up then anyway. On Metal
 * even `MAX_RECORDING_MS` of speech on the full model transcribes well inside
 * it. Past it the process is stopped and the next call starts a fresh one.
 */
const INFERENCE_TIMEOUT_MS = DICTATION_REQUEST_TIMEOUT_MS;
/** whisper-server finishes the work under way on SIGTERM; past this it gets SIGKILL. */
export const KILL_GRACE_MS = 3_000;
/** How long a failed request waits for the process's exit, to tell a crash from a refusal. */
const EXIT_SETTLE_MS = 250;
/** How much of the process's last stderr is kept for a failure's detail. */
const STDERR_TAIL_CHARS = 4096;
/** The random bytes of each process's `--request-path`: past guessing. */
const SECRET_BYTES = 16;
/** The process's language when a request names none; every request here names one. */
const FALLBACK_LANGUAGE = 'auto';

type SpawnImpl = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

/**
 * Why a transcription failed: the process went away, never got ready, was
 * stopped, took longer than `INFERENCE_TIMEOUT_MS`, or refused the recording.
 */
export type TranscriberErrorCode = 'exited' | 'unready' | 'stopped' | 'timeout' | 'inference';

export class TranscriberError extends Error {
  constructor(
    readonly code: TranscriberErrorCode,
    detail?: string,
  ) {
    super(detail ? `${code}: ${detail}` : code);
  }
}

/** Calls for one model, in a row; the next phase starts once all of them have settled. */
type Phase = {
  model: DictationModel;
  /** Resolves when this phase's turn has come. */
  turn: Promise<void>;
  /** Its calls not yet settled; a settled one leaves, so a phase that lasts all day holds none of its past. */
  calls: Set<Promise<unknown>>;
};

type Run = {
  model: DictationModel;
  proc: ChildProcess | null;
  port: number;
  /**
   * A random path every route of this process sits under (`--request-path`):
   * whisper-server takes no key and listens on TCP only, so the path is what
   * keeps a web page that finds the port out (ADR dictation-fetches-its-transcriber).
   */
  secret: string;
  /** Stopped, or its process has exited: nothing waits for it any longer. */
  over: boolean;
  /** Ended by `stopRun`, not by the process itself. */
  stopped: boolean;
  exited: boolean;
  /** Resolves when the process has exited. */
  exit: Promise<void>;
  /** The last `STDERR_TAIL_CHARS` the process wrote. */
  stderr: string;
  /** Settles once the model is loaded. */
  ready: Promise<void>;
  /** Set by `stopRun` once it has signalled the process; resolves when it is gone. */
  released: Promise<void> | null;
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

/**
 * Whether a request gave up waiting: our own signal (`TimeoutError`), or
 * Node's fetch giving up on the answer's headers first (its own limit,
 * reported as `fetch failed` caused by `HeadersTimeoutError`).
 */
function isTimeout(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'TimeoutError') return true;
  const cause = err.cause as { name?: string; code?: string } | undefined;
  return cause?.name === 'HeadersTimeoutError' || cause?.code === 'UND_ERR_HEADERS_TIMEOUT';
}

/** The engines `killOnExit` was given; weakly, so a closed server's engine can still be collected. */
const killedOnExit = new Set<WeakRef<DictationEngine>>();
let exitListener: (() => void) | null = null;

/**
 * Makes the process's `exit` SIGKILL whatever `engine` still has alive. The
 * listener stays until the process exits: removing it when the server closes
 * would open a window in which a call that arrives late spawns a process
 * nothing kills. One listener serves every engine, so a test suite that
 * builds many servers does not pile them up.
 */
export function killOnExit(engine: DictationEngine): void {
  for (const ref of killedOnExit) if (!ref.deref()) killedOnExit.delete(ref);
  killedOnExit.add(new WeakRef(engine));
  if (exitListener) return;
  exitListener = () => {
    for (const ref of killedOnExit) ref.deref()?.killNow();
  };
  process.on('exit', exitListener);
}

export class DictationEngine {
  private run: Run | null = null;
  private idle: NodeJS.Timeout | null = null;
  /** The latest phase; a call for its model joins it. */
  private phase: Phase | null = null;
  /** Bumped by `stop`: a call waiting for its turn then is rejected instead of starting a process again. */
  private epoch = 0;
  /** Every process spawned and not yet exited, one being stopped included: what `killNow` kills. */
  private readonly live = new Set<ChildProcess>();

  constructor(
    private readonly store: Pick<AssetStore, 'path'>,
    private readonly spawnImpl: SpawnImpl = spawn,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  /** Starts loading `model` without waiting for it, so it loads while the user speaks; after the calls before it. */
  warm(model: DictationModel): void {
    this.call(model, async () => {}).catch(() => {});
  }

  /** The text of `wav`, without the endings Whisper invents for silence. */
  transcribe(model: DictationModel, wav: Buffer, opts: { language: string; prompt: string }): Promise<string> {
    return this.call(model, (run) => this.transcribeOn(run, wav, opts));
  }

  /** Whether a transcriber process is up, loading or loaded. */
  running(): boolean {
    return this.run?.proc != null;
  }

  /** The model whose process is up, loading or loaded; null when none is. */
  model(): DictationModel | null {
    return this.run?.proc != null ? this.run.model : null;
  }

  /**
   * SIGKILLs every process still alive, at once and synchronously: for a
   * server exiting without the time `stop` takes (a second signal, a close
   * past its deadline), so no whisper-server outlives it.
   */
  killNow(): void {
    for (const proc of this.live) proc.kill('SIGKILL');
  }

  /**
   * Stops the process, if any; calls waiting for it are rejected. Resolves
   * once the process has exited, at once when there is none; it never
   * rejects, so a caller may leave it unawaited.
   */
  stop(): Promise<void> {
    this.epoch += 1;
    this.phase = null;
    return this.run ? this.stopRun(this.run) : Promise.resolve();
  }

  /** Runs `task` on `model`'s process once it is that model's turn. */
  private call<T>(model: DictationModel, task: (run: Run) => Promise<T>): Promise<T> {
    const epoch = this.epoch;
    const phase = this.phaseFor(model);
    const result = phase.turn.then(() => {
      if (epoch !== this.epoch) throw new TranscriberError('stopped');
      return task(this.switchTo(model));
    });
    phase.calls.add(result);
    const leave = () => phase.calls.delete(result);
    result.then(leave, leave);
    return result;
  }

  private phaseFor(model: DictationModel): Phase {
    const previous = this.phase;
    if (previous?.model === model) return previous;
    const turn = previous
      ? previous.turn.then(() => Promise.allSettled([...previous.calls])).then(() => {})
      : Promise.resolve();
    this.phase = { model, turn, calls: new Set() };
    return this.phase;
  }

  private async transcribeOn(run: Run, wav: Buffer, opts: { language: string; prompt: string }): Promise<string> {
    await run.ready;
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'dictation.wav');
    form.append('response_format', 'verbose_json');
    form.append('temperature', '0');
    // Always sent, even empty: a request that fails early leaves its own values behind for the next.
    form.append('language', opts.language);
    form.append('prompt', opts.prompt);
    // Otherwise whisper-server feeds the text of earlier recordings to this one: a changed
    // vocabulary would hardly show, and one misheard word would keep coming back.
    form.append('no_context', 'true');
    try {
      let res: Response;
      try {
        res = await this.fetchImpl(`http://127.0.0.1:${run.port}${run.secret}/inference`, {
          method: 'POST',
          body: form,
          signal: AbortSignal.timeout(INFERENCE_TIMEOUT_MS),
        });
      } catch (err) {
        throw await this.requestFailure(run, err);
      }
      if (!res.ok) throw new TranscriberError('inference', `status ${res.status}`);
      let body: { error?: string; text?: string; segments?: { text: string }[] };
      try {
        body = (await res.json()) as typeof body;
      } catch (err) {
        throw await this.requestFailure(run, err);
      }
      if (body.error) throw new TranscriberError('inference', body.error);
      return dropHallucinations(body.segments ?? [{ text: body.text ?? '' }]);
    } finally {
      if (this.run === run) this.touch();
    }
  }

  /** What a request that threw means: a stuck process (stopped), a crash, or a refusal. */
  private async requestFailure(run: Run, err: unknown): Promise<TranscriberError> {
    if (isTimeout(err)) {
      void this.stopRun(run);
      return new TranscriberError('timeout', `no answer after ${INFERENCE_TIMEOUT_MS} ms`);
    }
    await Promise.race([run.exit, sleep(EXIT_SETTLE_MS)]);
    if (run.stopped) return new TranscriberError('stopped');
    if (run.exited) return new TranscriberError('exited', run.stderr);
    return new TranscriberError('inference', String(err));
  }

  /** The run for `model`, started if it is not the current one; the current one is stopped then. */
  private switchTo(model: DictationModel): Run {
    if (this.run?.model !== model) {
      if (this.run) void this.stopRun(this.run);
      this.run = this.start(model);
    }
    this.touch();
    return this.run;
  }

  /**
   * Lets go of `run` and ends its process: SIGTERM, then SIGKILL after
   * `KILL_GRACE_MS`. Resolves when the process has exited, or one more
   * `KILL_GRACE_MS` after the SIGKILL if no exit is ever reported, so a
   * closing server is never held up for good.
   */
  private stopRun(run: Run): Promise<void> {
    if (this.run === run) {
      if (this.idle) clearTimeout(this.idle);
      this.idle = null;
      this.run = null;
    }
    if (run.released) return run.released;
    if (run.over) return Promise.resolve();
    run.over = true;
    run.stopped = true;
    const proc = run.proc;
    if (!proc || run.exited) return Promise.resolve();
    run.released = new Promise<void>((resolve) => {
      let timer: NodeJS.Timeout | null = null;
      void run.exit.then(() => {
        if (timer) clearTimeout(timer);
        resolve();
      });
      proc.kill('SIGTERM');
      timer = setTimeout(() => {
        proc.kill('SIGKILL');
        timer = setTimeout(resolve, KILL_GRACE_MS);
      }, KILL_GRACE_MS);
    });
    return run.released;
  }

  private start(model: DictationModel): Run {
    let exited!: () => void;
    const run: Run = {
      model,
      proc: null,
      port: 0,
      secret: `/${randomBytes(SECRET_BYTES).toString('hex')}`,
      over: false,
      stopped: false,
      exited: false,
      exit: new Promise<void>((resolve) => (exited = resolve)),
      stderr: '',
      ready: Promise.resolve(),
      released: null,
    };
    run.ready = (async () => {
      const port = await freePort();
      if (run.over) throw new TranscriberError('stopped');
      const args = [
        '--host', '127.0.0.1',
        '--port', String(port),
        '--request-path', run.secret,
        '-m', this.store.path(MODELS[model]),
        '--vad',
        '--vad-model', this.store.path(VAD_MODEL),
        '-l', FALLBACK_LANGUAGE,
      ];
      const proc = this.spawnImpl(this.store.path(TRANSCRIBER), args, { stdio: ['ignore', 'ignore', 'pipe'] });
      run.proc = proc;
      run.port = port;
      this.live.add(proc);
      proc.stderr?.setEncoding('utf8');
      proc.stderr?.on('data', (chunk: string) => {
        run.stderr = (run.stderr + chunk).slice(-STDERR_TAIL_CHARS);
      });
      const ended = new Promise<never>((_, reject) => {
        const end = (detail: string, gone: boolean) => {
          const stoppedBefore = run.stopped;
          if (gone) {
            this.live.delete(proc);
            run.exited = true;
            exited();
            // Over before `stopRun`, so it only lets go: the process ended on its own, or was already being stopped.
            run.over = true;
            if (this.run === run) void this.stopRun(run);
          } else {
            // An `error` from a process still alive (a failed kill, a broken pipe): `stopRun`
            // signals it, and is a no-op when it is already being stopped.
            void this.stopRun(run);
          }
          if (stoppedBefore) reject(new TranscriberError('stopped'));
          else reject(new TranscriberError('exited', [detail, run.stderr].filter(Boolean).join('\n')));
        };
        // `on`, not `once`: a failed kill emits `error` again, and an unheard `error` throws.
        // A spawn that failed emits `error` and no `exit`: there is no process to wait for.
        proc.on('error', (err) => end(err.message, proc.pid === undefined));
        proc.once('exit', (code, signal) => end(`code ${code}, signal ${signal}`, true));
      });
      // The process may exit long after its start has settled; nothing waits on this then.
      ended.catch(() => {});
      await Promise.race([ended, this.waitHealthy(run)]);
    })();
    // A failed start is let go: its process, if any, is ended and the next call starts afresh.
    run.ready.catch(() => void this.stopRun(run));
    return run;
  }

  /** Resolves once `/health` answers ok; gives up when the run is over or after `READY_TIMEOUT_MS`. */
  private async waitHealthy(run: Run): Promise<void> {
    const deadline = Date.now() + READY_TIMEOUT_MS;
    while (!run.over) {
      try {
        const res = await this.fetchImpl(`http://127.0.0.1:${run.port}${run.secret}/health`, {
          signal: AbortSignal.timeout(HEALTH_REQUEST_TIMEOUT_MS),
        });
        const body = (await res.json()) as { status?: string };
        if (res.ok && body.status === 'ok') return;
      } catch {
        // Not listening yet.
      }
      if (Date.now() >= deadline) throw new TranscriberError('unready', run.stderr);
      await sleep(HEALTH_POLL_MS);
    }
    throw new TranscriberError('stopped');
  }

  private touch(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      if (this.run) void this.stopRun(this.run);
    }, IDLE_STOP_MS);
    this.idle.unref();
  }
}
