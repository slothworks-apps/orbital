import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { IDLE_STOP_MS } from '@orbital/shared/dictation';
import { DictationEngine } from '../src/dictation/engine.js';
import type { DictationAsset } from '../src/dictation/assets.js';

/** A whisper-server stand-in: the arguments it was started with, and its exit when killed. */
class FakeProcess extends EventEmitter {
  stderr = null;
  killed = false;
  constructor(readonly command: string, readonly args: string[]) {
    super();
  }
  kill(): boolean {
    this.killed = true;
    queueMicrotask(() => this.emit('exit', null, 'SIGTERM'));
    return true;
  }
  arg(flag: string): string | undefined {
    const at = this.args.indexOf(flag);
    return at < 0 ? undefined : this.args[at + 1];
  }
}

type Inference = { port: string; fields: Record<string, string> };

function setup(options: { healthy?: () => boolean; segments?: string[] } = {}) {
  const spawned: FakeProcess[] = [];
  const inferences: Inference[] = [];
  const spawnImpl = vi.fn((command: string, args: readonly string[]) => {
    const proc = new FakeProcess(command, [...args]);
    spawned.push(proc);
    return proc;
  });
  const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === '/health') {
      const healthy = options.healthy?.() ?? true;
      return new Response(healthy ? '{"status":"ok"}' : '{"status":"loading model"}', { status: healthy ? 200 : 503 });
    }
    const form = init?.body as FormData;
    const fields: Record<string, string> = {};
    form.forEach((value, key) => {
      if (typeof value === 'string') fields[key] = value;
    });
    inferences.push({ port: url.port, fields });
    const segments = (options.segments ?? [' Ahoj.']).map((text, id) => ({ id, text }));
    return Response.json({ text: segments.map((s) => s.text).join(''), segments });
  });
  const store = { path: (asset: DictationAsset) => `/data/dictation/${asset.name}` };
  const engine = new DictationEngine(store, spawnImpl as never, fetchImpl as never);
  return { engine, spawned, inferences, spawnImpl };
}

const wav = Buffer.from('RIFF....WAVE');
const opts = { language: 'cs', prompt: 'commit, branch' };

afterEach(() => {
  vi.useRealTimers();
});

describe('DictationEngine', () => {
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
    });
    expect(engine.running()).toBe(true);
    engine.stop();
  });

  it('sends each call its own language without a restart', async () => {
    const { engine, spawned, inferences } = setup();
    await engine.transcribe('large-v3-turbo-q5_0', wav, opts);
    await engine.transcribe('large-v3-turbo-q5_0', wav, { language: 'auto', prompt: '' });
    expect(spawned).toHaveLength(1);
    expect(inferences[1].fields).toMatchObject({ language: 'auto', prompt: '' });
    engine.stop();
  });

  it('drops the invented ending from the text', async () => {
    const { engine } = setup({ segments: [' Commitni to.', ' Titulky vytvořil JohnyX.'] });
    expect(await engine.transcribe('large-v3-turbo-q5_0', wav, opts)).toBe('Commitni to.');
    engine.stop();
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

  it('stops the process and starts another when the model changes', async () => {
    const { engine, spawned } = setup();
    await engine.transcribe('large-v3-turbo-q5_0', wav, opts);
    await engine.transcribe('large-v3-turbo', wav, opts);
    expect(spawned).toHaveLength(2);
    expect(spawned[0].killed).toBe(true);
    expect(spawned[1].arg('-m')).toBe('/data/dictation/ggml-large-v3-turbo.bin');
    expect(spawned[1].killed).toBe(false);
    engine.stop();
    expect(spawned[1].killed).toBe(true);
  });

  it('rejects every waiting call when the process exits while it starts', async () => {
    const { engine, spawned } = setup({ healthy: () => false });
    const a = engine.transcribe('large-v3-turbo-q5_0', wav, opts);
    const b = engine.transcribe('large-v3-turbo-q5_0', wav, opts);
    await vi.waitFor(() => expect(spawned).toHaveLength(1));
    spawned[0].emit('exit', 1, null);
    await expect(a).rejects.toThrow(/exited/);
    await expect(b).rejects.toThrow(/exited/);
    expect(engine.running()).toBe(false);
  });

  it('starts a new process for the next call after one exited', async () => {
    const { engine, spawned } = setup();
    await engine.transcribe('large-v3-turbo-q5_0', wav, opts);
    spawned[0].emit('exit', null, 'SIGKILL');
    expect(engine.running()).toBe(false);
    expect(await engine.transcribe('large-v3-turbo-q5_0', wav, opts)).toBe('Ahoj.');
    expect(spawned).toHaveLength(2);
    engine.stop();
  });

  it('rejects a call waiting for the start when the engine is stopped', async () => {
    const { engine, spawned } = setup({ healthy: () => false });
    const pending = engine.transcribe('large-v3-turbo-q5_0', wav, opts);
    await vi.waitFor(() => expect(spawned).toHaveLength(1));
    engine.stop();
    await expect(pending).rejects.toThrow();
    expect(spawned[0].killed).toBe(true);
  });

  it('rejects when the binary cannot be started', async () => {
    const { engine, spawned } = setup({ healthy: () => false });
    const pending = engine.transcribe('large-v3-turbo-q5_0', wav, opts);
    await vi.waitFor(() => expect(spawned).toHaveLength(1));
    spawned[0].emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));
    await expect(pending).rejects.toThrow(/ENOENT/);
    expect(engine.running()).toBe(false);
  });
});
