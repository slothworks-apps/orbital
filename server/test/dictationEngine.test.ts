import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { IDLE_STOP_MS } from '@orbital/shared/dictation';
import { DictationEngine, KILL_GRACE_MS, TranscriberError } from '../src/dictation/engine.js';
import type { DictationAsset } from '../src/dictation/assets.js';

/** A whisper-server stand-in: the arguments it was started with, the signals it got, its exit. */
class FakeProcess extends EventEmitter {
  stderr = null;
  pid = 4242;
  signals: string[] = [];
  constructor(
    readonly command: string,
    readonly args: string[],
    private readonly ignoresTerm: boolean,
  ) {
    super();
  }
  get killed(): boolean {
    return this.signals.length > 0;
  }
  kill(signal: string = 'SIGTERM'): boolean {
    this.signals.push(signal);
    if (signal === 'SIGTERM' && this.ignoresTerm) return true;
    queueMicrotask(() => this.emit('exit', null, signal));
    return true;
  }
  arg(flag: string): string | undefined {
    const at = this.args.indexOf(flag);
    return at < 0 ? undefined : this.args[at + 1];
  }
}

type Inference = { port: string; path: string; fields: Record<string, string> };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

function setup(
  options: {
    healthy?: () => boolean;
    segments?: string[];
    ignoresTerm?: boolean;
    /** Stands in for whisper-server's answer to `/inference`; the default answers `segments`. */
    inference?: (signal: AbortSignal | undefined) => Promise<Response>;
  } = {},
) {
  const spawned: FakeProcess[] = [];
  const inferences: Inference[] = [];
  const spawnImpl = vi.fn((command: string, args: readonly string[]) => {
    const proc = new FakeProcess(command, [...args], options.ignoresTerm ?? false);
    spawned.push(proc);
    return proc;
  });
  const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname.endsWith('/health')) {
      const healthy = options.healthy?.() ?? true;
      return Response.json({ status: healthy ? 'ok' : 'loading model' }, { status: healthy ? 200 : 503 });
    }
    const form = init?.body as FormData;
    const fields: Record<string, string> = {};
    form.forEach((value, key) => {
      if (typeof value === 'string') fields[key] = value;
    });
    inferences.push({ port: url.port, path: url.pathname, fields });
    if (options.inference) return options.inference(init?.signal ?? undefined);
    const segments = (options.segments ?? [' Ahoj.']).map((text, id) => ({ id, text }));
    return Response.json({ text: segments.map((s) => s.text).join(''), segments });
  });
  const store = { path: (asset: DictationAsset) => `/data/dictation/${asset.name}` };
  const engine = new DictationEngine(store, spawnImpl as never, fetchImpl);
  return { engine, spawned, inferences, spawnImpl };
}

const okAnswer = () => Response.json({ text: ' Ahoj.', segments: [{ id: 0, text: ' Ahoj.' }] });

const wav = Buffer.from('RIFF....WAVE');
const opts = { language: 'cs', prompt: 'commit, branch' };

afterEach(() => {
  vi.useRealTimers();
});

describe('DictationEngine', () => {
  it('killNow SIGKILLs a process still alive, one being stopped included, and none that exited', async () => {
    const { engine, spawned } = setup({ ignoresTerm: true });
    await engine.transcribe('large-v3-turbo-q5_0', wav, opts);
    expect(engine.model()).toBe('large-v3-turbo-q5_0');
    void engine.stop();
    expect(engine.model()).toBeNull();
    engine.killNow();
    expect(spawned[0].signals).toEqual(['SIGTERM', 'SIGKILL']);
    await new Promise((r) => setTimeout(r, 0));
    engine.killNow();
    expect(spawned[0].signals).toEqual(['SIGTERM', 'SIGKILL']);
  });

  it('starts whisper-server once for calls that arrive while it starts', async () => {
    const { engine, spawned, inferences } = setup();
    const [a, b] = await Promise.all([
      engine.transcribe('large-v3-turbo-q5_0', wav, opts),
      engine.transcribe('large-v3-turbo-q5_0', wav, opts),
    ]);
    expect([a, b]).toEqual(['Ahoj.', 'Ahoj.']);
    expect(spawned).toHaveLength(1);
    const proc = spawned[0];
    expect(proc.command).toBe('/data/dictation/whisper-server');
    expect(proc.arg('--host')).toBe('127.0.0.1');
    expect(Number(proc.arg('--port'))).toBeGreaterThan(0);
    expect(proc.arg('-m')).toBe('/data/dictation/ggml-large-v3-turbo-q5_0.bin');
    expect(proc.args).toContain('--vad');
    expect(proc.arg('--vad-model')).toBe('/data/dictation/ggml-silero-v5.1.2.bin');
    expect(proc.arg('-l')).toBeDefined();
    expect(inferences.map((i) => i.port)).toEqual([proc.arg('--port'), proc.arg('--port')]);
    expect(inferences[0].fields).toEqual({
      response_format: 'verbose_json',
      temperature: '0',
      language: 'cs',
      prompt: 'commit, branch',
      no_context: 'true',
    });
    expect(engine.running()).toBe(true);
    void engine.stop();
  });

  it('sends each call its own language without a restart', async () => {
    const { engine, spawned, inferences } = setup();
    await engine.transcribe('large-v3-turbo-q5_0', wav, opts);
    await engine.transcribe('large-v3-turbo-q5_0', wav, { language: 'auto', prompt: '' });
    expect(spawned).toHaveLength(1);
    expect(inferences[1].fields).toMatchObject({ language: 'auto', prompt: '' });
    void engine.stop();
  });

  it('drops the invented ending from the text', async () => {
    const { engine } = setup({ segments: [' Commitni to.', ' Titulky vytvořil JohnyX.'] });
    expect(await engine.transcribe('large-v3-turbo-q5_0', wav, opts)).toBe('Commitni to.');
    void engine.stop();
  });

  it('stops the process after IDLE_STOP_MS without a recording', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { engine, spawned } = setup();
    await engine.transcribe('large-v3-turbo-q5_0', wav, opts);
    vi.advanceTimersByTime(IDLE_STOP_MS - 1);
    expect(spawned[0].killed).toBe(false);
    await engine.transcribe('large-v3-turbo-q5_0', wav, opts);
    vi.advanceTimersByTime(IDLE_STOP_MS - 1);
    expect(spawned[0].killed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(spawned[0].killed).toBe(true);
    expect(engine.running()).toBe(false);
  });

  it('warming starts the process without a recording, and the idle timer stops it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { engine, spawned } = setup();
    engine.warm('large-v3-turbo-q5_0');
    await vi.waitFor(() => expect(spawned).toHaveLength(1));
    vi.advanceTimersByTime(IDLE_STOP_MS);
    expect(spawned[0].killed).toBe(true);
  });

  it('a call for another model waits for the calls before it, then switches', async () => {
    const answer = deferred<Response>();
    let calls = 0;
    const { engine, spawned } = setup({
      inference: () => (++calls === 1 ? answer.promise : Promise.resolve(okAnswer())),
    });
    const first = engine.transcribe('large-v3-turbo-q5_0', wav, opts);
    const other = engine.transcribe('large-v3-turbo', wav, opts);
    await vi.waitFor(() => expect(calls).toBe(1));
    expect(spawned).toHaveLength(1);
    answer.resolve(okAnswer());
    expect(await first).toBe('Ahoj.');
    expect(await other).toBe('Ahoj.');
    expect(spawned).toHaveLength(2);
    expect(spawned[0].killed).toBe(true);
    void engine.stop();
  });

  it('stops the process and starts another when the model changes', async () => {
    const { engine, spawned } = setup();
    await engine.transcribe('large-v3-turbo-q5_0', wav, opts);
    await engine.transcribe('large-v3-turbo', wav, opts);
    expect(spawned).toHaveLength(2);
    expect(spawned[0].killed).toBe(true);
    expect(spawned[1].arg('-m')).toBe('/data/dictation/ggml-large-v3-turbo.bin');
    expect(spawned[1].killed).toBe(false);
    void engine.stop();
    expect(spawned[1].killed).toBe(true);
  });

  it('switches model for a warm only once the call before it has settled', async () => {
    const answer = deferred<Response>();
    const { engine, spawned } = setup({ inference: () => answer.promise });
    const first = engine.transcribe('large-v3-turbo-q5_0', wav, opts);
    await vi.waitFor(() => expect(spawned).toHaveLength(1));
    engine.warm('large-v3-turbo');
    await new Promise((r) => setTimeout(r, 20));
    expect(spawned).toHaveLength(1);
    expect(spawned[0].killed).toBe(false);
    answer.resolve(okAnswer());
    expect(await first).toBe('Ahoj.');
    await vi.waitFor(() => expect(spawned).toHaveLength(2));
    expect(spawned[0].killed).toBe(true);
    expect(spawned[1].arg('-m')).toBe('/data/dictation/ggml-large-v3-turbo.bin');
    void engine.stop();
  });

  it('rejects every waiting call when the process exits while it starts', async () => {
    const { engine, spawned } = setup({ healthy: () => false });
    const a = engine.transcribe('large-v3-turbo-q5_0', wav, opts);
    const b = engine.transcribe('large-v3-turbo-q5_0', wav, opts);
    await vi.waitFor(() => expect(spawned).toHaveLength(1));
    spawned[0].emit('exit', 1, null);
    await expect(a).rejects.toMatchObject({ code: 'exited' });
    await expect(b).rejects.toMatchObject({ code: 'exited' });
    expect(spawned).toHaveLength(1);
    expect(engine.running()).toBe(false);
  });

  it('starts a new process for the next call after one exited', async () => {
    const { engine, spawned } = setup();
    await engine.transcribe('large-v3-turbo-q5_0', wav, opts);
    spawned[0].emit('exit', null, 'SIGKILL');
    expect(engine.running()).toBe(false);
    expect(await engine.transcribe('large-v3-turbo-q5_0', wav, opts)).toBe('Ahoj.');
    expect(spawned).toHaveLength(2);
    void engine.stop();
  });

  it('rejects the calls waiting for the start as stopped when the engine is stopped', async () => {
    const { engine, spawned } = setup({ healthy: () => false });
    const pending = engine.transcribe('large-v3-turbo-q5_0', wav, opts);
    const queued = engine.transcribe('large-v3-turbo-q5_0', wav, opts);
    await vi.waitFor(() => expect(spawned).toHaveLength(1));
    void engine.stop();
    await expect(pending).rejects.toMatchObject({ code: 'stopped' });
    await expect(queued).rejects.toMatchObject({ code: 'stopped' });
    expect(spawned).toHaveLength(1);
    expect(spawned[0].killed).toBe(true);
  });

  it('kills a process that ignores SIGTERM after KILL_GRACE_MS', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { engine, spawned } = setup({ ignoresTerm: true });
    await engine.transcribe('large-v3-turbo-q5_0', wav, opts);
    void engine.stop();
    expect(spawned[0].signals).toEqual(['SIGTERM']);
    vi.advanceTimersByTime(KILL_GRACE_MS - 1);
    expect(spawned[0].signals).toEqual(['SIGTERM']);
    vi.advanceTimersByTime(1);
    expect(spawned[0].signals).toEqual(['SIGTERM', 'SIGKILL']);
  });

  it('resolves stop only once a process that ignores SIGTERM has been killed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { engine, spawned } = setup({ ignoresTerm: true });
    await engine.transcribe('large-v3-turbo-q5_0', wav, opts);
    let stopped = false;
    const stopping = engine.stop().then(() => {
      stopped = true;
    });
    await Promise.resolve();
    vi.advanceTimersByTime(KILL_GRACE_MS - 1);
    await Promise.resolve();
    expect(stopped).toBe(false);
    vi.advanceTimersByTime(1);
    await stopping;
    expect(spawned[0].signals).toEqual(['SIGTERM', 'SIGKILL']);
    // A second stop has nothing left to wait for.
    await engine.stop();
  });

  it('resolves stop at once when there is no process', async () => {
    const { engine } = setup();
    await expect(engine.stop()).resolves.toBeUndefined();
  });

  it('sends no SIGKILL to a process that exited on SIGTERM', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { engine, spawned } = setup();
    await engine.transcribe('large-v3-turbo-q5_0', wav, opts);
    await engine.stop();
    vi.advanceTimersByTime(2 * KILL_GRACE_MS);
    expect(spawned[0].signals).toEqual(['SIGTERM']);
  });

  it('stops a process whose transcription times out, and starts afresh for the next call', async () => {
    let calls = 0;
    const { engine, spawned } = setup({
      inference: async () => {
        calls += 1;
        if (calls === 1) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
        return okAnswer();
      },
    });
    await expect(engine.transcribe('large-v3-turbo-q5_0', wav, opts)).rejects.toMatchObject({ code: 'timeout' });
    expect(spawned[0].killed).toBe(true);
    expect(await engine.transcribe('large-v3-turbo-q5_0', wav, opts)).toBe('Ahoj.');
    expect(spawned).toHaveLength(2);
    void engine.stop();
  });

  it("treats Node's own headers timeout as a timeout: the run is stopped and the next call starts fresh", async () => {
    let calls = 0;
    const { engine, spawned } = setup({
      inference: async () => {
        calls += 1;
        if (calls === 1) {
          const cause = Object.assign(new Error('Headers Timeout Error'), {
            name: 'HeadersTimeoutError',
            code: 'UND_ERR_HEADERS_TIMEOUT',
          });
          throw new TypeError('fetch failed', { cause });
        }
        return okAnswer();
      },
    });
    await expect(engine.transcribe('large-v3-turbo-q5_0', wav, opts)).rejects.toMatchObject({ code: 'timeout' });
    expect(spawned[0].signals).toEqual(['SIGTERM']);
    expect(await engine.transcribe('large-v3-turbo-q5_0', wav, opts)).toBe('Ahoj.');
    expect(spawned).toHaveLength(2);
    await engine.stop();
  });

  it('tells a crash during the request from a refusal', async () => {
    let proc: FakeProcess | undefined;
    const crashing = setup({
      inference: async () => {
        proc?.emit('exit', null, 'SIGSEGV');
        throw new TypeError('fetch failed');
      },
    });
    crashing.spawnImpl.mockImplementationOnce((command: string, args: readonly string[]) => {
      proc = new FakeProcess(command, [...args], false);
      crashing.spawned.push(proc);
      return proc;
    });
    await expect(crashing.engine.transcribe('large-v3-turbo-q5_0', wav, opts)).rejects.toMatchObject({ code: 'exited' });

    const refusing = setup({ inference: async () => new Response('not json', { status: 200 }) });
    const error = await refusing.engine.transcribe('large-v3-turbo-q5_0', wav, opts).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TranscriberError);
    expect(error).toMatchObject({ code: 'inference' });
    void refusing.engine.stop();
  });

  it('rejects when the binary cannot be started', async () => {
    const { engine, spawned } = setup({ healthy: () => false });
    const pending = engine.transcribe('large-v3-turbo-q5_0', wav, opts);
    await vi.waitFor(() => expect(spawned).toHaveLength(1));
    spawned[0].pid = undefined as never;
    spawned[0].emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));
    await expect(pending).rejects.toMatchObject({ code: 'exited', message: expect.stringMatching(/ENOENT/) });
    expect(engine.running()).toBe(false);
  });

  it('signals a process that is still alive when it reports an error', async () => {
    const { engine, spawned } = setup({ healthy: () => false });
    const pending = engine.transcribe('large-v3-turbo-q5_0', wav, opts);
    await vi.waitFor(() => expect(spawned).toHaveLength(1));
    spawned[0].emit('error', new Error('write EPIPE'));
    await expect(pending).rejects.toMatchObject({ code: 'exited', message: expect.stringMatching(/EPIPE/) });
    expect(spawned[0].signals).toEqual(['SIGTERM']);
    expect(engine.running()).toBe(false);
  });

  it('puts every route of each process under its own random request path', async () => {
    const { engine, spawned, inferences } = setup();
    await engine.transcribe('large-v3-turbo-q5_0', wav, opts);
    await engine.stop();
    await engine.transcribe('large-v3-turbo-q5_0', wav, opts);
    const [a, b] = spawned.map((proc) => proc.arg('--request-path'));
    expect(a).toMatch(/^\/[0-9a-f]{32}$/);
    expect(b).toMatch(/^\/[0-9a-f]{32}$/);
    expect(a).not.toBe(b);
    expect(inferences.map((i) => i.path)).toEqual([`${a}/inference`, `${b}/inference`]);
    await engine.stop();
  });
});
