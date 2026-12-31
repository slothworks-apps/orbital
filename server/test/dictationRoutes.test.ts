import { describe, it, expect, vi, afterEach } from 'vitest';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import {
  DICTATION_PUT_MAX_BYTES,
  DICTATION_SETTING,
  parseDictationSettings,
  type DictationSettings,
  type DictationModel,
  type DictationStatus,
} from '@orbital/shared/dictation';
import { buildServer } from '../src/index.js';
import { createDictation, dictationAvailable, dictationUnavailableReason, registerDictationRoutes, type DictationDeps } from '../src/dictation/routes.js';
import { DictationEngine, TranscriberError } from '../src/dictation/engine.js';
import { makeTmpDir } from './tmp.js';

type Assets = DictationStatus['assets'];

const PRESENT: Assets = { state: 'present', received: 10, total: 10 };
const MISSING: Assets = { state: 'missing', received: 0, total: 10 };

function fakes(over: { available?: boolean; settings?: Partial<Record<string, string>>; assets?: Assets } = {}) {
  const store = {
    state: vi.fn((): Assets => over.assets ?? PRESENT),
    start: vi.fn(),
    cancel: vi.fn(),
    remove: vi.fn(),
  };
  const engine = {
    warm: vi.fn(),
    transcribe: vi.fn(async (_model: string, _wav: Buffer, _opts: { language: string; prompt: string }): Promise<string> => 'ahoj'),
    running: vi.fn(() => false),
    model: vi.fn((): DictationModel | null => null),
    stop: vi.fn(async () => {}),
  };
  const raw = { [DICTATION_SETTING.enabled]: 'true', ...over.settings };
  const deps: DictationDeps = {
    available: over.available ?? true,
    settings: (): DictationSettings => parseDictationSettings(raw),
    store,
    engine,
  };
  return { store, engine, deps };
}

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function serve(deps: DictationDeps): Promise<FastifyInstance> {
  app = Fastify();
  await app.register(multipart);
  registerDictationRoutes(app, createDictation(deps));
  return app;
}

/** A multipart body with one file part. */
function upload(bytes: Buffer): { payload: Buffer; headers: Record<string, string> } {
  const boundary = '----orbital-test';
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="speech.wav"\r\nContent-Type: audio/wav\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return { payload: Buffer.concat([head, bytes, tail]), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

const ROUTES = [
  ['POST', '/api/dictation/download'],
  ['DELETE', '/api/dictation/download'],
  ['DELETE', '/api/dictation/model'],
  ['POST', '/api/dictation/warm'],
  ['POST', '/api/dictation/transcribe'],
] as const;

describe('dictationAvailable', () => {
  it('is the Mac on Apple silicon from macOS 13.3 (Darwin 22.4) on', () => {
    expect(dictationAvailable('darwin', 'arm64', '22.4.0')).toBe(true);
    expect(dictationAvailable('darwin', 'arm64', '22.6.0')).toBe(true);
    expect(dictationAvailable('darwin', 'arm64', '25.0.0')).toBe(true);
    expect(dictationAvailable('darwin', 'arm64', '22.3.0')).toBe(false);
    expect(dictationAvailable('darwin', 'arm64', '21.6.0')).toBe(false);
  });

  it('is nothing else', () => {
    expect(dictationAvailable('darwin', 'x64', '24.0.0')).toBe(false);
    expect(dictationAvailable('linux', 'arm64', '24.0.0')).toBe(false);
    expect(dictationAvailable('win32', 'x64', '10.0.22631')).toBe(false);
    expect(dictationAvailable('darwin', 'arm64', '')).toBe(false);
    expect(dictationAvailable('darwin', 'arm64', 'nonsense')).toBe(false);
  });

  it('names why not: not macOS, an Intel Mac, a macOS before 13.3', () => {
    expect(dictationUnavailableReason('linux', 'x64', '6.8.0')).toBe('not_macos');
    expect(dictationUnavailableReason('darwin', 'x64', '24.0.0')).toBe('not_apple_silicon');
    expect(dictationUnavailableReason('darwin', 'arm64', '22.3.0')).toBe('macos_too_old');
    expect(dictationUnavailableReason('darwin', 'arm64', '22.4.0')).toBeNull();
  });
});

describe('GET /api/dictation', () => {
  it('reports the current model, its assets and whether it is ready', async () => {
    const { deps, store } = fakes({ settings: { [DICTATION_SETTING.model]: 'large-v3-turbo' } });
    const res = await (await serve(deps)).inject({ method: 'GET', url: '/api/dictation' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      available: true, enabled: true, ready: true, model: 'large-v3-turbo', assets: PRESENT, running: false,
    });
    expect(store.state).toHaveBeenCalledWith('large-v3-turbo');
  });

  it('is not ready while off, without assets, or off the Mac', async () => {
    for (const over of [
      { settings: { [DICTATION_SETTING.enabled]: 'false' } },
      { assets: MISSING },
      { available: false },
    ]) {
      const { deps } = fakes(over);
      const res = await (await serve(deps)).inject({ method: 'GET', url: '/api/dictation' });
      expect(res.json().ready, JSON.stringify(over)).toBe(false);
      await app!.close();
      app = undefined;
    }
  });

  it('says why it is unavailable, and nothing of it on a Mac that can', async () => {
    const off = fakes({ available: false });
    off.deps.unavailableReason = 'not_apple_silicon';
    expect((await (await serve(off.deps)).inject({ method: 'GET', url: '/api/dictation' })).json()).toMatchObject({
      available: false, unavailableReason: 'not_apple_silicon',
    });
    await app!.close();
    const on = fakes();
    on.deps.unavailableReason = null;
    expect((await (await serve(on.deps)).inject({ method: 'GET', url: '/api/dictation' })).json()).not.toHaveProperty('unavailableReason');
  });
});

describe('the routes that act', () => {
  it('answer 409 unavailable off the Mac, and touch nothing', async () => {
    const { deps, store, engine } = fakes({ available: false });
    const server = await serve(deps);
    for (const [method, url] of ROUTES) {
      const res = await server.inject({ method, url, ...(url.endsWith('transcribe') ? upload(Buffer.from('RIFF')) : {}) });
      expect(res.statusCode, `${method} ${url}`).toBe(409);
      expect(res.json(), `${method} ${url}`).toEqual({ error: 'unavailable' });
    }
    expect(store.start).not.toHaveBeenCalled();
    expect(store.remove).not.toHaveBeenCalled();
    expect(engine.warm).not.toHaveBeenCalled();
    expect(engine.transcribe).not.toHaveBeenCalled();
  });

  it('download, warm and transcribe answer 409 off while the switch is off', async () => {
    const { deps, store, engine } = fakes({ settings: { [DICTATION_SETTING.enabled]: 'false' } });
    const server = await serve(deps);
    for (const [method, url] of ROUTES.filter(([method]) => method === 'POST')) {
      const res = await server.inject({ method, url, ...(url.endsWith('transcribe') ? upload(Buffer.from('RIFF')) : {}) });
      expect(res.statusCode, `${method} ${url}`).toBe(409);
      expect(res.json(), `${method} ${url}`).toEqual({ error: 'off' });
    }
    expect(store.start).not.toHaveBeenCalled();
    expect(engine.warm).not.toHaveBeenCalled();
    expect(engine.transcribe).not.toHaveBeenCalled();
  });

  it('cancel and delete work with the switch off: freeing the disk needs no switch', async () => {
    const { deps, store } = fakes({ settings: { [DICTATION_SETTING.enabled]: 'false' } });
    const server = await serve(deps);
    expect((await server.inject({ method: 'DELETE', url: '/api/dictation/download' })).statusCode).toBe(200);
    expect(store.cancel).toHaveBeenCalled();
    expect((await server.inject({ method: 'DELETE', url: '/api/dictation/model' })).statusCode).toBe(200);
    expect(store.remove).toHaveBeenCalledWith('large-v3-turbo-q5_0');
  });

  it('warm and transcribe answer 409 not_ready without the assets; download still starts', async () => {
    const { deps, store, engine } = fakes({ assets: MISSING });
    const server = await serve(deps);
    for (const [method, url] of [['POST', '/api/dictation/warm'], ['POST', '/api/dictation/transcribe']] as const) {
      const res = await server.inject({ method, url, ...(url.endsWith('transcribe') ? upload(Buffer.from('RIFF')) : {}) });
      expect(res.statusCode, url).toBe(409);
      expect(res.json(), url).toEqual({ error: 'not_ready' });
    }
    expect(engine.warm).not.toHaveBeenCalled();
    const res = await server.inject({ method: 'POST', url: '/api/dictation/download' });
    expect(res.statusCode).toBe(202);
    expect(store.start).toHaveBeenCalledWith('large-v3-turbo-q5_0');
  });

  it('download, cancel and delete act on the current model', async () => {
    const { deps, store } = fakes({ settings: { [DICTATION_SETTING.model]: 'large-v3-turbo' } });
    const server = await serve(deps);
    expect((await server.inject({ method: 'POST', url: '/api/dictation/download' })).statusCode).toBe(202);
    expect(store.start).toHaveBeenCalledWith('large-v3-turbo');
    expect((await server.inject({ method: 'DELETE', url: '/api/dictation/download' })).statusCode).toBe(200);
    expect(store.cancel).toHaveBeenCalled();
    expect((await server.inject({ method: 'DELETE', url: '/api/dictation/model' })).statusCode).toBe(200);
    expect(store.remove).toHaveBeenCalledWith('large-v3-turbo');
  });

  it('deleting the model stops the transcriber only when that model is loaded', async () => {
    const { deps, engine } = fakes();
    const server = await serve(deps);
    engine.model.mockReturnValue('large-v3-turbo');
    await server.inject({ method: 'DELETE', url: '/api/dictation/model' });
    expect(engine.stop).not.toHaveBeenCalled();
    engine.model.mockReturnValue('large-v3-turbo-q5_0');
    await server.inject({ method: 'DELETE', url: '/api/dictation/model' });
    expect(engine.stop).toHaveBeenCalledTimes(1);
  });

  it('warm starts the current model', async () => {
    const { deps, engine } = fakes();
    const res = await (await serve(deps)).inject({ method: 'POST', url: '/api/dictation/warm' });
    expect(res.statusCode).toBe(204);
    expect(engine.warm).toHaveBeenCalledWith('large-v3-turbo-q5_0');
  });
});

describe('POST /api/dictation/transcribe', () => {
  it('passes the language and vocabulary from the settings, not the request', async () => {
    const { deps, engine } = fakes({
      settings: { [DICTATION_SETTING.language]: 'en', [DICTATION_SETTING.vocabulary]: 'Orbital, rebase' },
    });
    const wav = Buffer.from('RIFF....WAVE');
    const res = await (await serve(deps)).inject({ method: 'POST', url: '/api/dictation/transcribe?language=cs&prompt=x', ...upload(wav) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ text: 'ahoj' });
    expect(engine.transcribe).toHaveBeenCalledWith('large-v3-turbo-q5_0', wav, { language: 'en', prompt: 'Orbital, rebase' });
  });

  it('adds the names a command may say only to a recording of a command', async () => {
    const { deps, engine } = fakes({ settings: { [DICTATION_SETTING.vocabulary]: 'rebase' } });
    const dictation = createDictation({ ...deps, commandNames: () => 'relay, infra' });
    await dictation.transcribeForMember(Buffer.from('RIFF'));
    expect(engine.transcribe.mock.calls[0]![2].prompt).toBe('rebase');
    await dictation.transcribeForMember(Buffer.from('RIFF'), true);
    expect(engine.transcribe.mock.calls[1]![2].prompt).toBe('rebase, relay, infra');
  });

  it('an empty vocabulary is passed empty, not replaced by the default list', async () => {
    const { deps, engine } = fakes({ settings: { [DICTATION_SETTING.vocabulary]: '' } });
    await (await serve(deps)).inject({ method: 'POST', url: '/api/dictation/transcribe', ...upload(Buffer.from('RIFF')) });
    expect(engine.transcribe.mock.calls[0]?.[2]).toEqual({ language: 'auto', prompt: '' });
  });

  it('refuses a recording over DICTATION_PUT_MAX_BYTES with 413, an empty one or none with 400', async () => {
    const { deps, engine } = fakes();
    const server = await serve(deps);
    const big = await server.inject({ method: 'POST', url: '/api/dictation/transcribe', ...upload(Buffer.alloc(DICTATION_PUT_MAX_BYTES + 1)) });
    expect(big.statusCode).toBe(413);
    expect(big.json().error).toBe('too_large');
    const empty = await server.inject({ method: 'POST', url: '/api/dictation/transcribe', ...upload(Buffer.alloc(0)) });
    expect(empty.statusCode).toBe(400);
    expect(empty.json()).toEqual({ error: 'empty_file' });
    const none = await server.inject({
      method: 'POST', url: '/api/dictation/transcribe',
      payload: '------orbital-test--\r\n', headers: { 'content-type': 'multipart/form-data; boundary=----orbital-test' },
    });
    expect(none.statusCode).toBe(400);
    expect(engine.transcribe).not.toHaveBeenCalled();
  });

  it('takes a recording of exactly DICTATION_PUT_MAX_BYTES', async () => {
    const { deps } = fakes();
    const res = await (await serve(deps)).inject({ method: 'POST', url: '/api/dictation/transcribe', ...upload(Buffer.alloc(DICTATION_PUT_MAX_BYTES)) });
    expect(res.statusCode).toBe(200);
  });

  it('answers 502 failed when the transcriber fails', async () => {
    const { deps, engine } = fakes();
    engine.transcribe.mockRejectedValueOnce(new TranscriberError('exited'));
    const res = await (await serve(deps)).inject({ method: 'POST', url: '/api/dictation/transcribe', ...upload(Buffer.from('RIFF')) });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: 'failed' });
  });
});

describe('transcribeForMember', () => {
  it('reads the settings as the route does', async () => {
    const { deps, engine } = fakes({ settings: { [DICTATION_SETTING.language]: 'auto', [DICTATION_SETTING.vocabulary]: 'Claude' } });
    const wav = Buffer.from('RIFF');
    expect(await createDictation(deps).transcribeForMember(wav)).toEqual({ text: 'ahoj' });
    expect(engine.transcribe).toHaveBeenCalledWith('large-v3-turbo-q5_0', wav, { language: 'auto', prompt: 'Claude' });
  });

  it('names why it did not transcribe', async () => {
    const wav = Buffer.from('RIFF');
    expect(await createDictation(fakes({ available: false }).deps).transcribeForMember(wav)).toEqual({ error: 'unavailable' });
    expect(await createDictation(fakes({ settings: { [DICTATION_SETTING.enabled]: 'false' } }).deps).transcribeForMember(wav))
      .toEqual({ error: 'off' });
    expect(await createDictation(fakes({ assets: MISSING }).deps).transcribeForMember(wav)).toEqual({ error: 'not_ready' });
    const failing = fakes();
    failing.engine.transcribe.mockRejectedValueOnce(new Error('boom'));
    expect(await createDictation(failing.deps).transcribeForMember(wav)).toEqual({ error: 'failed' });
  });

  it('hands a failure, with its reason, to be recorded; a stopped transcriber is no failure', async () => {
    const { deps, engine } = fakes();
    const recorded: { message: string; detail: string | null; context: Record<string, unknown> }[] = [];
    deps.onTranscriptionFailed = (failure) => recorded.push(failure);
    const dictation = createDictation(deps);
    engine.transcribe.mockRejectedValueOnce(new TranscriberError('exited', 'code 1, signal null\nggml_metal_init: error'));
    expect(await dictation.transcribeForMember(Buffer.from('RIFF'))).toEqual({ error: 'failed' });
    engine.transcribe.mockRejectedValueOnce(new TranscriberError('stopped'));
    expect(await dictation.transcribeForMember(Buffer.from('RIFF'))).toEqual({ error: 'failed' });
    expect(recorded).toHaveLength(1);
    expect(recorded[0].context).toMatchObject({ code: 'exited', model: 'large-v3-turbo-q5_0', bytes: 4 });
    expect(recorded[0].detail).toMatch(/ggml_metal_init/);
  });

  it('close cancels a download and waits for the transcriber to stop', async () => {
    const { deps, store, engine } = fakes();
    await createDictation(deps).close();
    expect(store.cancel).toHaveBeenCalled();
    expect(engine.stop).toHaveBeenCalled();
  });
});

describe('closing', () => {
  it('stops the transcriber before waiting for a transcription in flight, which then ends', async () => {
    const { deps, engine, store } = fakes();
    let reject!: (err: Error) => void;
    engine.transcribe.mockImplementationOnce(() => new Promise<string>((_, r) => (reject = r)));
    engine.stop.mockImplementation(async () => reject(new TranscriberError('stopped')));
    const server = await serve(deps);
    await server.listen({ port: 0, host: '127.0.0.1' });
    const address = server.addresses()[0];
    const { payload, headers } = upload(Buffer.from('RIFF'));
    const pending = fetch(`http://127.0.0.1:${address.port}/api/dictation/transcribe`, { method: 'POST', body: new Uint8Array(payload), headers });
    await vi.waitFor(() => expect(engine.transcribe).toHaveBeenCalled());
    await server.close();
    app = undefined;
    expect(engine.stop).toHaveBeenCalled();
    expect(store.cancel).toHaveBeenCalled();
    expect((await pending).status).toBe(502);
  });

  it('once close has begun, a member recording answers unavailable and starts no transcriber', async () => {
    // The phone channel stops after the dictation does: a recording's last chunk can land in between.
    const { deps, engine } = fakes();
    const dictation = createDictation(deps);
    const closed = dictation.close();
    expect(await dictation.transcribeForMember(Buffer.from('RIFF'))).toEqual({ error: 'unavailable' });
    expect(dictation.refusal('ready')).toBe('unavailable');
    await closed;
    expect(await dictation.transcribeForMember(Buffer.from('RIFF'))).toEqual({ error: 'unavailable' });
    expect(engine.transcribe).not.toHaveBeenCalled();
    expect(engine.warm).not.toHaveBeenCalled();
  });
});

describe('settingsChanged', () => {
  it('cancels a download and stops the transcriber when the switch is off, and leaves both alone when on', () => {
    const on = fakes();
    createDictation(on.deps).settingsChanged();
    expect(on.engine.stop).not.toHaveBeenCalled();
    expect(on.store.cancel).not.toHaveBeenCalled();
    const off = fakes({ settings: { [DICTATION_SETTING.enabled]: 'false' } });
    createDictation(off.deps).settingsChanged();
    expect(off.engine.stop).toHaveBeenCalled();
    expect(off.store.cancel).toHaveBeenCalled();
  });

  it('follows a PATCH of the switch through the settings route', async () => {
    const dir = makeTmpDir('dictation-switch');
    app = await buildServer({ dbPath: join(dir, 'index.db'), claudeDir: dir, dataDir: dir });
    const stop = vi.spyOn(DictationEngine.prototype, 'stop');
    try {
      await app.inject({ method: 'PATCH', url: '/api/settings', payload: { [DICTATION_SETTING.enabled]: 'true' } });
      expect(stop).not.toHaveBeenCalled();
      await app.inject({ method: 'PATCH', url: '/api/settings', payload: { [DICTATION_SETTING.enabled]: 'false' } });
      expect(stop).toHaveBeenCalledTimes(1);
    } finally {
      stop.mockRestore();
    }
  });
});

describe('the token guard', () => {
  it('covers every dictation route', async () => {
    const dir = makeTmpDir('dictation-guard');
    const TOKEN = 'test-token-0123456789';
    app = await buildServer({ dbPath: join(dir, 'index.db'), claudeDir: dir, dataDir: dir, apiToken: TOKEN });
    for (const [method, url] of [['GET', '/api/dictation'], ...ROUTES] as const) {
      const res = await app.inject({ method, url });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
    const authorized = await app.inject({ method: 'GET', url: '/api/dictation', headers: { authorization: `Bearer ${TOKEN}` } });
    expect(authorized.statusCode).toBe(200);
    expect(authorized.json().enabled).toBe(false);
  });
});
