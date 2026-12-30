import { describe, it, expect, vi } from 'vitest';
import { existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { makeTmpDir } from './tmp.js';

// Small stand-ins for the pinned assets, so a fake fetch can serve their bytes.
const fake = await vi.hoisted(async () => {
  const { createHash } = await import('node:crypto');
  const bytesOf = (seed: string, length: number) => Buffer.alloc(length, seed);
  const asset = (name: string, body: Buffer, executable?: true) => ({
    name,
    url: `https://example.test/${name}`,
    sha256: createHash('sha256').update(body).digest('hex'),
    bytes: body.length,
    ...(executable ? { executable } : {}),
  });
  const bodies: Record<string, Buffer> = {
    'whisper-server': bytesOf('t', 300),
    'vad.bin': bytesOf('v', 200),
    'small.bin': bytesOf('s', 500),
    'large.bin': bytesOf('l', 700),
  };
  return {
    bodies,
    TRANSCRIBER: asset('whisper-server', bodies['whisper-server'], true),
    VAD_MODEL: asset('vad.bin', bodies['vad.bin']),
    MODELS: {
      'large-v3-turbo-q5_0': asset('small.bin', bodies['small.bin']),
      'large-v3-turbo': asset('large.bin', bodies['large.bin']),
    },
  };
});

vi.mock('../src/dictation/assets.js', () => ({
  TRANSCRIBER: fake.TRANSCRIBER,
  VAD_MODEL: fake.VAD_MODEL,
  MODELS: fake.MODELS,
  assetsFor: (model: 'large-v3-turbo-q5_0' | 'large-v3-turbo') => [fake.TRANSCRIBER, fake.VAD_MODEL, fake.MODELS[model]],
}));

// A write into a `dictation-full` directory fails as a full disk does: with no path on the error.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { Writable } = await import('node:stream');
  return {
    ...actual,
    createWriteStream: ((path: string, options?: unknown) => {
      if (!String(path).includes('dictation-full')) return actual.createWriteStream(path, options as never);
      return new Writable({
        write(_chunk, _encoding, callback) {
          callback(Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC', syscall: 'write' }));
        },
      });
    }) as typeof actual.createWriteStream,
  };
});

const { AssetStore } = await import('../src/dictation/download.js');

const MODEL = 'large-v3-turbo-q5_0' as const;
const TOTAL = 300 + 200 + 500;

function nameOf(input: string | URL | Request): string {
  const url = input instanceof Request ? input.url : input.toString();
  return url.slice(url.lastIndexOf('/') + 1);
}

/** Serves each asset's bytes, passed through `tamper` first. */
function serving(tamper: (name: string, body: Buffer) => Buffer = (_, body) => body): typeof fetch {
  return (async (input: string | URL | Request) => {
    const name = nameOf(input);
    return new Response(new Uint8Array(tamper(name, fake.bodies[name])));
  });
}

/**
 * Serves `stallAt`'s first `head` bytes and then holds the stream open until
 * the request is aborted; everything else in full.
 */
function stalling(stallAt: string, head: number): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const name = nameOf(input);
    const body = fake.bodies[name];
    if (name !== stallAt) return new Response(new Uint8Array(body));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(body.subarray(0, head)));
        init?.signal?.addEventListener('abort', () => controller.error(init.signal!.reason));
      },
    });
    return new Response(stream);
  });
}

async function settled(store: InstanceType<typeof AssetStore>) {
  await vi.waitFor(() => expect(store.state(MODEL).state).not.toBe('downloading'));
  return store.state(MODEL);
}

describe('AssetStore', () => {
  it('downloads every asset of the model, verified, the transcriber made executable', async () => {
    const dir = makeTmpDir('dictation');
    const store = new AssetStore(dir, serving());
    expect(store.state(MODEL)).toEqual({ state: 'missing', received: 0, total: TOTAL });

    store.start(MODEL);
    expect(await settled(store)).toEqual({ state: 'present', received: TOTAL, total: TOTAL });
    expect(readdirSync(dir).filter((f) => f.endsWith('.part'))).toEqual([]);
    expect(statSync(store.path(fake.TRANSCRIBER)).mode & 0o111).not.toBe(0);
    expect(store.state('large-v3-turbo').state).toBe('missing');
  });

  it('fails on a checksum mismatch and leaves no file behind', async () => {
    const dir = makeTmpDir('dictation');
    const flipped = serving((name, body) => {
      if (name !== 'vad.bin') return body;
      const copy = Buffer.from(body);
      copy[17] ^= 0xff;
      return copy;
    });
    const store = new AssetStore(dir, flipped);

    store.start(MODEL);
    expect(await settled(store)).toMatchObject({ state: 'failed', error: 'checksum' });
    expect(existsSync(store.path(fake.VAD_MODEL))).toBe(false);
    expect(existsSync(`${store.path(fake.VAD_MODEL)}.part`)).toBe(false);
  });

  it('fails as the network when the fetch is refused or answered with an error', async () => {
    const refused = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    const notFound = (async () => new Response('gone', { status: 404 })) as typeof fetch;

    for (const fetchImpl of [refused, notFound]) {
      const store = new AssetStore(makeTmpDir('dictation'), fetchImpl);
      store.start(MODEL);
      expect(await settled(store)).toMatchObject({ state: 'failed', error: 'network' });
    }
  });

  it('tells its onFailure why, beyond the code: the asset, its URL, the HTTP status, the bytes so far', async () => {
    const failures: unknown[] = [];
    const notFound = (async () => new Response('gone', { status: 404 })) as typeof fetch;
    const store = new AssetStore(makeTmpDir('dictation'), notFound, { onFailure: (f) => failures.push(f) });
    store.start(MODEL);
    await settled(store);
    expect(failures).toEqual([
      expect.objectContaining({
        model: MODEL,
        code: 'network',
        asset: 'whisper-server',
        url: 'https://example.test/whisper-server',
        status: 404,
        received: 0,
        expected: 300,
      }),
    ]);

    const full: { code?: string; cause?: string }[] = [];
    const onFull = new AssetStore(makeTmpDir('dictation-full'), serving(), { onFailure: (f) => full.push(f) });
    onFull.start(MODEL);
    await settled(onFull);
    expect(full).toEqual([expect.objectContaining({ code: 'disk', cause: expect.stringMatching(/ENOSPC/) })]);
  });

  it('fails as the disk when the disk is full', async () => {
    const store = new AssetStore(makeTmpDir('dictation-full'), serving());
    store.start(MODEL);
    expect(await settled(store)).toMatchObject({ state: 'failed', error: 'disk' });
  });

  it('counts progress across every asset of the model', async () => {
    const store = new AssetStore(makeTmpDir('dictation'), stalling('small.bin', 120));

    store.start(MODEL);
    await vi.waitFor(() => expect(store.state(MODEL)).toEqual({ state: 'downloading', received: 300 + 200 + 120, total: TOTAL }));
    store.cancel();
  });

  it('cancelled mid-stream, is missing again with no part left', async () => {
    const dir = makeTmpDir('dictation');
    const store = new AssetStore(dir, stalling('small.bin', 120));

    store.start(MODEL);
    await vi.waitFor(() => expect(store.state(MODEL).received).toBe(300 + 200 + 120));
    store.cancel();
    await vi.waitFor(() => expect(readdirSync(dir).filter((f) => f.endsWith('.part'))).toEqual([]));
    expect(store.state(MODEL).state).toBe('missing');
  });

  it('started again right after a cancel, finishes with no part left', async () => {
    const dir = makeTmpDir('dictation');
    const stallOnce = stalling('small.bin', 120);
    let stalled = false;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      if (nameOf(input) !== 'small.bin' || stalled) return serving()(input, init);
      stalled = true;
      return stallOnce(input, init);
    }) as typeof fetch;
    const store = new AssetStore(dir, fetchImpl);

    store.start(MODEL);
    await vi.waitFor(() => expect(store.state(MODEL).received).toBe(300 + 200 + 120));
    store.cancel();
    store.start(MODEL);
    expect(await settled(store)).toEqual({ state: 'present', received: TOTAL, total: TOTAL });
    expect(readdirSync(dir).filter((f) => f.endsWith('.part'))).toEqual([]);
  });

  it('removes a stray part when it starts, and never counts it as present', () => {
    const dir = makeTmpDir('dictation');
    writeFileSync(join(dir, 'small.bin.part'), fake.bodies['small.bin']);

    const store = new AssetStore(dir, serving());
    expect(existsSync(join(dir, 'small.bin.part'))).toBe(false);
    expect(store.state(MODEL).state).toBe('missing');
  });

  it('is outdated when a file on disk was verified against another hash', async () => {
    const dir = makeTmpDir('dictation');
    const store = new AssetStore(dir, serving());
    store.start(MODEL);
    await settled(store);

    const old = createHash('sha256').update('an older build').digest('hex');
    writeFileSync(`${store.path(fake.TRANSCRIBER)}.sha256`, old);
    expect(new AssetStore(dir, serving()).state(MODEL).state).toBe('outdated');
  });

  it('removes the model only, keeping what both models share', async () => {
    const dir = makeTmpDir('dictation');
    const store = new AssetStore(dir, serving());
    store.start(MODEL);
    await settled(store);

    store.remove(MODEL);
    expect(existsSync(store.path(fake.MODELS[MODEL]))).toBe(false);
    expect(existsSync(store.path(fake.TRANSCRIBER))).toBe(true);
    expect(existsSync(store.path(fake.VAD_MODEL))).toBe(true);
    expect(store.state(MODEL)).toEqual({ state: 'missing', received: 500, total: TOTAL });
  });

  it('with a local transcriber, never fetches it and points at it', async () => {
    const dir = makeTmpDir('dictation');
    const fetched: string[] = [];
    const base = serving();
    const recording = (async (input: string | URL | Request, init?: RequestInit) => {
      fetched.push(nameOf(input));
      return base(input, init);
    }) as typeof fetch;
    const store = new AssetStore(dir, recording, { transcriber: '/opt/whisper/whisper-server' });

    store.start(MODEL);
    expect(await settled(store)).toEqual({ state: 'present', received: 200 + 500, total: 200 + 500 });
    expect(fetched).toEqual(['vad.bin', 'small.bin']);
    expect(store.path(fake.TRANSCRIBER)).toBe('/opt/whisper/whisper-server');
  });
});
