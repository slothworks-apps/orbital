import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateIdentity, deviceId } from '@orbital/shared/remote/keys';
import { startHandshake, type SessionCipher } from '@orbital/shared/remote/handshake';
import {
  BLOB_CHUNK_BYTES, FILE_PATH_MAX_CHARS, PROTOCOL_VERSION, TRANSCRIPT_MEDIA_TYPE, chunkBlob, decodeInner, encodeInner,
  type AnswerMessage, type HelloMessage,
} from '@orbital/shared/remote/messages';
import { NEEDS_INPUT_SETTLE_MS } from '@orbital/shared/notifications';
import { DICTATION_MEDIA_TYPE, DICTATION_PUT_MAX_BYTES } from '@orbital/shared/dictation';
import { PHONE_KNOWS_APP_TOO_OLD } from '@orbital/shared/remote/version';
import { PAIR_NAME_MAX_CHARS } from '@orbital/shared/remote/relayApi';
import { MAX_INNER_BYTES, type Channel } from '@orbital/shared/remote/channel';
import { capabilitiesOf, osName } from '@orbital/shared/remote/device';
import { Hub } from '../src/api/hub.js';
import { sessions } from '../src/db/schema.js';
import { FILE_PREVIEW_MAX_BYTES } from '../src/files/preview.js';
import { createImageStore } from '../src/images/store.js';
import { DeviceWatcher } from '../src/remote/deviceWatcher.js';
import { PHONE_TEXT_PREVIEW_MAX_BYTES, createPhoneFileReader, type PhoneFileReader } from '../src/remote/phoneFiles.js';
import { openDeviceChannel } from '../src/remote/deviceChannel.js';
import { serverHello } from '../src/remote/identity.js';
import { BLOB_PUT_MAX_BYTES, type InjectFn, type ServingHalfOptions } from '../src/remote/servingHalf.js';
import { wakeToken } from '../src/remote/wake.js';
import { makeTmpDir, openTmpDb } from './tmp.js';

const allOn = { needsInput: true, sessionEnded: true, sessionFailed: true, onlyWhenBackground: true, sound: true };

/** The server's hello in `build()`: what a shipped phone reads, and what names this device to one that knows groups. */
const macHello = {
  t: 'hello', protocol: PROTOCOL_VERSION, server: '0.15.0', macName: 'studio', app: 'orbital-desktop/0.15.0',
  version: '0.15.0', kind: 'desktop', os: osName(process.platform), name: 'studio',
  capabilities: capabilitiesOf('desktop'),
};

/** A phone on the other end: completes the handshake and speaks the inner codec. */
function makePhone(mac: ReturnType<typeof generateIdentity>, session: () => Channel) {
  const me = generateIdentity();
  let hs = startHandshake(me, mac.publicKey, 'initiator');
  let cipher: SessionCipher | null = null;
  const out: (AnswerMessage | HelloMessage)[] = [];
  const blobs: { id: number; seq: number; last: boolean; bytes: Uint8Array }[] = [];
  const onMacBody = (body: Uint8Array) => {
    if (!cipher) {
      cipher = hs.complete(body);
      return;
    }
    const inner = decodeInner(cipher.open(body)!)!;
    if (inner.kind === 'json') out.push(inner.value as AnswerMessage | HelloMessage);
    else blobs.push(inner);
  };
  const send = (value: unknown) => session().receive(cipher!.seal(encodeInner({ kind: 'json', value })));
  const sendBlob = (chunk: ReturnType<typeof chunkBlob>[number]) => session().receive(cipher!.seal(encodeInner(chunk)));
  /** What a phone does on a new socket: forget the keys and handshake again, same identity. */
  const rehandshake = () => {
    hs = startHandshake(me, mac.publicKey, 'initiator');
    cipher = null;
    session().receive(hs.message!);
  };
  return { me, hs, out, blobs, onMacBody, send, sendBlob, rehandshake, hasCipher: () => cipher !== null };
}

function build(opts: {
  inject?: InjectFn; handshake?: boolean; files?: PhoneFileReader; minPhoneVersion?: string;
  atMac?: () => boolean; foreign?: (sessionId: string) => boolean;
  peerKind?: string | null; forkIn?: { fits(bytes: number): boolean; stage(bytes: Uint8Array): { ref: string; bytes: number } | null };
  getGrants?: () => string | undefined; hidden?: (sessionId: string) => boolean;
  dictation?: ServingHalfOptions['dictation'];
} = {}) {
  const mac = generateIdentity();
  const hub = new Hub({ heartbeatIntervalMs: 60_000 });
  const dir = makeTmpDir('remote');
  const images = createImageStore(dir);
  // The closure reads `session` only once a message flows, after it is built below.
  const phone = makePhone(mac, () => session);
  const notifications = { current: allOn, get: () => notifications.current, set: (s: typeof allOn) => { notifications.current = s; } };
  const onSeen = vi.fn();
  const onClose = vi.fn();
  const onAppVersion = vi.fn();
  const session: Channel = openDeviceChannel({
    deviceId: deviceId(phone.me.publicKey), identity: mac, peerKey: phone.me.publicKey, role: 'responder',
    hello: serverHello({ serverVersion: '0.15.0', name: 'studio', kind: 'desktop' }), hub,
    inject: opts.inject ?? (async () => ({ statusCode: 500, body: '{}' })),
    images, imagesDir: dir, files: opts.files ?? (() => ({ status: 404 })),
    notifications, send: phone.onMacBody, onSeen, onAppVersion, minPhoneVersion: opts.minPhoneVersion,
    atMac: opts.atMac, foreign: opts.foreign, peerKind: opts.peerKind, forkIn: opts.forkIn, getGrants: opts.getGrants,
    dictation: opts.dictation,
    hidden: opts.hidden,
  });
  session.on((e) => { if (e.type === 'closed') onClose(); });
  // The initiator's half exists from the start; only the responder's waits for `complete`.
  if (opts.handshake !== false) session.receive(phone.hs.message!);
  return { mac, hub, images, session, phone, notifications, onSeen, onClose, onAppVersion };
}

describe('device channel, served by this server', () => {
  it('completes the handshake and answers hello with the protocol, server version, Mac name and its kind', () => {
    const { phone } = build();
    expect(phone.hasCipher()).toBe(true);
    phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'orbital-mobile/0.1.0' });
    expect(phone.out).toEqual([{
      t: 'hello', protocol: PROTOCOL_VERSION, server: '0.15.0', macName: 'studio', app: 'orbital-desktop/0.15.0',
      version: '0.15.0', kind: 'desktop', os: osName(process.platform), name: 'studio',
      capabilities: capabilitiesOf('desktop'),
    }]);
  });
  it('legacy phone hello: a shipped phone greets, is served, and uploads from id 1', async () => {
    const { phone, images } = build();
    phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'orbital-mobile/0.4.0' });
    expect(phone.out[0]).toMatchObject({ t: 'hello', server: '0.15.0', macName: 'studio' });
    const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(100, 2)]);
    phone.send({ t: 'blob_put', id: 1, mediaType: 'image/png', bytes: png.length });
    for (const chunk of chunkBlob(1, new Uint8Array(png))) phone.sendBlob(chunk);
    expect(phone.out.at(-1)).toMatchObject({ t: 'blob_put_done', id: 1 });
    expect(images.read((phone.out.at(-1) as any).entry.ref)).not.toBeNull();
  });
  it('a protocol mismatch answers bye and closes', () => {
    const { phone, onClose } = build();
    phone.send({ t: 'hello', protocol: PROTOCOL_VERSION + 1, app: 'x' });
    expect(phone.out).toEqual([{ t: 'bye', reason: 'protocol' }]);
    expect(onClose).toHaveBeenCalled();
  });
  it('refuses an app below the minimum with app_too_old and the minimum, and reports it', () => {
    const { phone, onClose, onAppVersion } = build({ minPhoneVersion: '9.0.0' });
    phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: `orbital-mobile/${PHONE_KNOWS_APP_TOO_OLD}` });
    expect(phone.out).toEqual([{ t: 'bye', reason: 'app_too_old', needed: '9.0.0' }]);
    expect(onClose).toHaveBeenCalled();
    expect(onAppVersion).toHaveBeenCalledWith({ version: PHONE_KNOWS_APP_TOO_OLD, needed: '9.0.0' });
  });
  it('refuses an app too old to know app_too_old with bye protocol', () => {
    const { phone, onAppVersion } = build({ minPhoneVersion: '9.0.0' });
    phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'orbital-mobile/0.3.2' });
    expect(phone.out).toEqual([{ t: 'bye', reason: 'protocol' }]);
    expect(onAppVersion).toHaveBeenCalledWith({ version: '0.3.2', needed: '9.0.0' });
  });
  it('greets an app at the minimum, and one whose hello names no version, and reports no refusal', () => {
    for (const app of ['orbital-mobile/9.0.0', 'orbital-mobile/test']) {
      const { phone, onAppVersion } = build({ minPhoneVersion: '9.0.0' });
      phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app });
      expect(phone.out).toMatchObject([{ t: 'hello' }]);
      expect(onAppVersion).toHaveBeenCalledWith(null);
    }
  });
  it('subscribes to hub topics and forwards their frames verbatim', () => {
    const { phone, hub } = build();
    phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
    phone.send({ t: 'ws', type: 'subscribe', topic: 'sessions' });
    hub.publish('sessions', { event: 'status', sessionId: 's1', status: 'working' });
    hub.publish('session:s1', { event: 'message' });
    expect(phone.out.at(-1)).toEqual({ t: 'ws', frame: { topic: 'sessions', event: 'status', sessionId: 's1', status: 'working' } });
    phone.send({ t: 'ws', type: 'unsubscribe', topic: 'sessions' });
    expect(hub.subscriberCount('sessions')).toBe(0);
  });
  it('answers a presence subscription with the current state, then forwards changes', () => {
    let atMac = true;
    const { phone, hub } = build({ atMac: () => atMac });
    phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
    phone.send({ t: 'ws', type: 'subscribe', topic: 'presence' });
    expect(phone.out.at(-1)).toEqual({ t: 'ws', frame: { topic: 'presence', event: 'state', atMac: true } });
    atMac = false;
    hub.publish('presence', { event: 'state', atMac: false });
    expect(phone.out.at(-1)).toEqual({ t: 'ws', frame: { topic: 'presence', event: 'state', atMac: false } });
  });
  it('http goes through inject only when allowed, and answers 403 otherwise', async () => {
    const inject = vi.fn(async (req: { method: string; url: string }) => ({ statusCode: 200, body: JSON.stringify({ url: req.url }) }));
    const { phone } = build({ inject });
    phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
    phone.send({ t: 'http', id: 1, method: 'GET', path: '/api/sessions?limit=2' });
    phone.send({ t: 'http', id: 2, method: 'GET', path: '/api/files/image?path=/etc/passwd' });
    await new Promise((r) => setTimeout(r, 0));
    expect(inject).toHaveBeenCalledTimes(1);
    phone.send({ t: 'http', id: 3, method: 'GET', path: '/api/sessions', bySession: true });
    expect(inject.mock.calls.map(([req]) => (req as { bySession?: boolean }).bySession)).toEqual([false, true]);
    // The asking device rides along, for `DEVICE_HEADER`.
    expect(inject.mock.calls[0][0]).toMatchObject({ method: 'GET', url: '/api/sessions?limit=2', device: deviceId(phone.me.publicKey) });
    expect(phone.out).toContainEqual({ t: 'http_res', id: 1, status: 200, body: { url: '/api/sessions?limit=2' } });
    expect(phone.out).toContainEqual({ t: 'http_res', id: 2, status: 403, body: { error: 'not_allowed' } });
  });
  it('subscribes only to allowlisted topics', () => {
    const { phone, hub } = build();
    phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
    for (const topic of ['remote', 'settings', 'session:', 'sessionsX']) phone.send({ t: 'ws', type: 'subscribe', topic });
    for (const topic of ['remote', 'settings', 'session:', 'sessionsX']) expect(hub.subscriberCount(topic)).toBe(0);
    hub.publish('remote', { event: 'pair_request', phone: 'p' });
    expect(phone.out).toEqual([macHello]);
    for (const topic of ['errors', 'session:s1', 'subagent:s1:a1', 'task-output:s1:t1']) {
      phone.send({ t: 'ws', type: 'subscribe', topic });
      expect(hub.subscriberCount(topic)).toBe(1);
    }
  });
  it('never passes on another member\'s session: no upsert with a machine, no frame or subscription about a foreign id', () => {
    const { phone, hub } = build({ foreign: (id) => id === 'theirs' });
    phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
    phone.send({ t: 'ws', type: 'subscribe', topic: 'sessions' });
    phone.send({ t: 'ws', type: 'subscribe', topic: 'session:theirs' });
    phone.send({ t: 'ws', type: 'subscribe', topic: 'subagent:theirs:a1' });
    expect(hub.subscriberCount('session:theirs')).toBe(0);
    expect(hub.subscriberCount('subagent:theirs:a1')).toBe(0);
    hub.publish('sessions', { event: 'upsert', session: { id: 'theirs', machine: { id: 'b' } } });
    hub.publish('sessions', { event: 'status', sessionId: 'theirs', status: 'working' });
    hub.publish('sessions', { event: 'remove', sessionId: 'theirs' });
    expect(phone.out).toEqual([macHello]);
    hub.publish('sessions', { event: 'status', sessionId: 'mine', status: 'working' });
    expect(phone.out.at(-1)).toEqual({ t: 'ws', frame: { topic: 'sessions', event: 'status', sessionId: 'mine', status: 'working' } });
  });
  it('a hub frame too large for one relay frame becomes a dropped notice naming the message', () => {
    const { phone, hub } = build();
    phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
    phone.send({ t: 'ws', type: 'subscribe', topic: 'session:s1' });
    hub.publish('session:s1', { event: 'message', message: { id: 'm1', text: 'x'.repeat(MAX_INNER_BYTES) } });
    expect(phone.out.at(-1)).toEqual({ t: 'ws', frame: { topic: 'session:s1', event: 'dropped', reason: 'too_large', id: 'm1' } });
  });
  it('a fresh handshake from the same phone replaces the keys, and the phone greets again', () => {
    const { phone, hub, session, onClose } = build();
    phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
    phone.send({ t: 'ws', type: 'subscribe', topic: 'sessions' });
    expect(hub.subscriberCount('sessions')).toBe(1);
    phone.rehandshake();
    expect(phone.hasCipher()).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    // The old connection's subscriptions are gone; nothing but hello counts until hello.
    expect(hub.subscriberCount('sessions')).toBe(0);
    phone.out.length = 0;
    phone.send({ t: 'ws', type: 'subscribe', topic: 'sessions' });
    expect(hub.subscriberCount('sessions')).toBe(0);
    phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
    expect(phone.out).toEqual([macHello]);
    phone.send({ t: 'ws', type: 'subscribe', topic: 'sessions' });
    expect(hub.subscriberCount('sessions')).toBe(1);
    expect(session.ready).toBe(true);
  });
  it('a handshake signed by another identity does not reset the channel', () => {
    const { phone, mac, session } = build();
    phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
    session.receive(startHandshake(generateIdentity(), mac.publicKey, 'initiator').message!);
    phone.send({ t: 'notifications_get' });
    expect(phone.out.at(-1)).toEqual({ t: 'notifications', settings: allOn });
    expect(session.ready).toBe(true);
  });
  it('an http answer too large for one frame answers 413 instead', async () => {
    const big = JSON.stringify({ text: 'x'.repeat(MAX_INNER_BYTES) });
    const { phone } = build({ inject: async () => ({ statusCode: 200, body: big }) });
    phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
    phone.send({ t: 'http', id: 7, method: 'GET', path: '/api/sessions?limit=2' });
    await new Promise((r) => setTimeout(r, 0));
    expect(phone.out.at(-1)).toEqual({ t: 'http_res', id: 7, status: 413, body: { error: 'too_large' } });
  });
  it('blob_get streams a stored image in chunks; a missing ref answers 404', async () => {
    const { phone, images } = build();
    phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
    const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(BLOB_CHUNK_BYTES + 10, 1)]);
    const entry = images.putBytes('image/png', png)!;
    phone.send({ t: 'blob_get', id: 7, ref: entry.ref });
    await new Promise((r) => setTimeout(r, 0));
    expect(phone.out).toContainEqual({ t: 'blob_meta', id: 7, status: 200, bytes: png.length, mediaType: 'image/png' });
    expect(phone.blobs.map((b) => [b.id, b.seq, b.last])).toEqual([[7, 0, false], [7, 1, true]]);
    expect(Buffer.concat(phone.blobs.map((b) => b.bytes))).toEqual(png);
    phone.send({ t: 'blob_get', id: 8, ref: 'f'.repeat(64) + '.png' });
    await new Promise((r) => setTimeout(r, 0));
    expect(phone.out).toContainEqual({ t: 'blob_meta', id: 8, status: 404 });
  });
  it('drops an answer awaited across a reconnect: the new connection reuses its request ids', async () => {
    let answerHttp!: (res: { statusCode: number; body: string }) => void;
    const { phone, images } = build({ inject: () => new Promise((r) => { answerHttp = r; }) });
    phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
    const entry = images.putBytes('image/png', Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(100, 1)]))!;
    phone.send({ t: 'http', id: 1, method: 'GET', path: '/api/sessions?limit=2' });
    phone.send({ t: 'blob_get', id: 2, ref: entry.ref, edge: 512 });
    phone.rehandshake();
    phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
    phone.out.length = 0;
    answerHttp({ statusCode: 200, body: '{"old":true}' });
    // Asked again on the new connection, under the same id: only this answer arrives.
    phone.send({ t: 'blob_get', id: 2, ref: entry.ref, edge: 512 });
    await vi.waitFor(() => expect(phone.out.some((m) => m.t === 'blob_meta' && m.id === 2)).toBe(true));
    await new Promise((r) => setTimeout(r, 0));
    expect(phone.out.filter((m) => m.t === 'blob_meta' && m.id === 2)).toHaveLength(1);
    expect(phone.out.some((m) => m.t === 'http_res')).toBe(false);
  });
  it('blob_put assembles chunks into the image store and answers the entry', async () => {
    const { phone, images } = build();
    phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
    const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(100, 2)]);
    phone.send({ t: 'blob_put', id: 3, mediaType: 'image/png', bytes: png.length });
    for (const chunk of chunkBlob(3, new Uint8Array(png))) phone.sendBlob(chunk);
    await new Promise((r) => setTimeout(r, 0));
    const done = phone.out.find((m) => m.t === 'blob_put_done');
    expect(done).toMatchObject({ t: 'blob_put_done', id: 3, entry: { bytes: png.length } });
    expect(images.read((done as any).entry.ref)).not.toBeNull();
    phone.send({ t: 'blob_put', id: 4, mediaType: 'text/plain', bytes: 1 });
    phone.sendBlob({ kind: 'blob', id: 4, seq: 0, last: true, bytes: new Uint8Array([1]) });
    await new Promise((r) => setTimeout(r, 0));
    expect(phone.out).toContainEqual({ t: 'blob_put_done', id: 4, error: 'not_image' });
  });
  it('notifications round-trip and seen reaches the watcher hook', () => {
    const { phone, notifications, onSeen } = build();
    phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
    phone.send({ t: 'notifications_get' });
    expect(phone.out.at(-1)).toEqual({ t: 'notifications', settings: allOn });
    phone.send({ t: 'notifications_set', settings: { ...allOn, sessionEnded: false } });
    expect(notifications.current.sessionEnded).toBe(false);
    expect(phone.out.at(-1)).toEqual({ t: 'notifications', settings: { ...allOn, sessionEnded: false } });
    phone.send({ t: 'seen', sessionId: 's9' });
    expect(onSeen).toHaveBeenCalledWith('s9');
  });
  it('ignores everything before hello except hello, and a tampered body', () => {
    const { phone, session, hub } = build();
    phone.send({ t: 'ws', type: 'subscribe', topic: 'sessions' });
    expect(phone.out).toEqual([]);
    session.receive(new Uint8Array([0, 1, 2]));
    expect(phone.out).toEqual([]);
    expect(hub.subscriberCount('sessions')).toBe(0);
  });
  it('a first frame that is not a valid handshake closes the channel', () => {
    const { session, onClose, phone } = build({ handshake: false });
    session.receive(crypto.getRandomValues(new Uint8Array(96)));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(session.ready).toBe(false);
    expect(phone.hasCipher()).toBe(false);
  });
  it('close tears down the hub subscription and stops all output', () => {
    const { phone, hub, session } = build();
    phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
    phone.send({ t: 'ws', type: 'subscribe', topic: 'sessions' });
    expect(hub.subscriberCount('sessions')).toBe(1);
    session.close();
    expect(hub.subscriberCount('sessions')).toBe(0);
    const before = phone.out.length;
    hub.publish('sessions', { event: 'status', sessionId: 's1', status: 'working' });
    expect(phone.out).toHaveLength(before);
  });
  // Spec 2026-11-29-fork-and-handoff-design § On another device.
  it('takes a transcript for a fork from a member, never from a phone', () => {
    const staged: string[] = [];
    const forkIn = { fits: () => true, stage: (b: Uint8Array) => { staged.push(Buffer.from(b).toString()); return { ref: `${'a'.repeat(64)}.jsonl`, bytes: b.length }; } };
    const bytes = new Uint8Array(Buffer.from('{"sessionId":"s"}\n'));
    const phone = build({ peerKind: 'phone', forkIn }).phone;
    phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'orbital-mobile/0.27.0' });
    phone.send({ t: 'blob_put', id: 1, mediaType: TRANSCRIPT_MEDIA_TYPE, bytes: bytes.length });
    expect(phone.out).toContainEqual({ t: 'blob_put_done', id: 1, error: 'not_image' });
    const member = build({ peerKind: 'desktop', forkIn }).phone;
    member.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'orbital-desktop/0.51.0' });
    member.send({ t: 'blob_put', id: 1, mediaType: TRANSCRIPT_MEDIA_TYPE, bytes: bytes.length });
    for (const chunk of chunkBlob(1, bytes)) member.sendBlob(chunk);
    expect(member.out.at(-1)).toEqual({ t: 'blob_put_done', id: 1, entry: { ref: `${'a'.repeat(64)}.jsonl`, bytes: bytes.length } });
    expect(staged).toEqual(['{"sessionId":"s"}\n']);
  });

  it('takes no transcript from a member that may not start sessions here', () => {
    const staged: number[] = [];
    const forkIn = { fits: () => true, stage: (b: Uint8Array) => { staged.push(b.length); return { ref: `${'a'.repeat(64)}.jsonl`, bytes: b.length }; } };
    let memberId = '';
    const { phone: member } = build({ peerKind: 'desktop', forkIn, getGrants: () => JSON.stringify({ [memberId]: { spawn: false } }) });
    memberId = deviceId(member.me.publicKey);
    member.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'orbital-desktop/0.51.0' });
    member.send({ t: 'blob_put', id: 1, mediaType: TRANSCRIPT_MEDIA_TYPE, bytes: 1 });
    expect(member.out).toContainEqual({ t: 'blob_put_done', id: 1, error: 'not_image' });
    expect(staged).toEqual([]);
  });

  it('blob_put refuses a fifth open upload, an overrun and a short upload', () => {
    const { phone } = build();
    phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
    for (let id = 1; id <= 5; id++) phone.send({ t: 'blob_put', id, mediaType: 'image/png', bytes: 10 });
    expect(phone.out).toContainEqual({ t: 'blob_put_done', id: 5, error: 'busy' });
    phone.sendBlob({ kind: 'blob', id: 1, seq: 0, last: false, bytes: new Uint8Array(11) });
    expect(phone.out).toContainEqual({ t: 'blob_put_done', id: 1, error: 'too_large' });
    phone.sendBlob({ kind: 'blob', id: 2, seq: 0, last: true, bytes: new Uint8Array(9) });
    expect(phone.out).toContainEqual({ t: 'blob_put_done', id: 2, error: 'size_mismatch' });
  });
  // Spec 2026-12-29-voice-dictation-design § Phone.
  describe('a recording for dictation', () => {
    const wav = new Uint8Array(Buffer.from('RIFF....WAVEfmt '));
    const answered = (out: unknown[], id: number) => out.filter((m) => (m as { t: string; id?: number }).t === 'blob_put_done' && (m as { id: number }).id === id);
    function sendRecording(phone: ReturnType<typeof build>['phone'], id: number, bytes = wav) {
      phone.send({ t: 'blob_put', id, mediaType: DICTATION_MEDIA_TYPE, bytes: bytes.length });
      for (const chunk of chunkBlob(id, bytes)) phone.sendBlob(chunk);
    }

    it('is transcribed in memory and answered with the text, never stored as an image', async () => {
      const heard: Buffer[] = [];
      const dictation = { transcribeForMember: vi.fn(async (b: Buffer) => { heard.push(b); return { text: 'ahoj' }; }) };
      const { phone, images } = build({ peerKind: 'phone', dictation });
      const putBytes = vi.spyOn(images, 'putBytes');
      phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
      sendRecording(phone, 1);
      await vi.waitFor(() => expect(answered(phone.out, 1)).toEqual([{ t: 'blob_put_done', id: 1, text: 'ahoj' }]));
      expect(Buffer.concat(heard)).toEqual(Buffer.from(wav));
      expect(putBytes).not.toHaveBeenCalled();
    });

    it("passes the Mac's refusal through as the error", async () => {
      const dictation = { transcribeForMember: async () => ({ error: 'not_ready' as const }) };
      const { phone } = build({ dictation });
      phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
      sendRecording(phone, 1);
      await vi.waitFor(() => expect(answered(phone.out, 1)).toEqual([{ t: 'blob_put_done', id: 1, error: 'not_ready' }]));
    });

    it('answers failed when the transcription throws', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const dictation = { transcribeForMember: async () => { throw new Error('gone'); } };
      const { phone } = build({ dictation });
      phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
      sendRecording(phone, 1);
      await vi.waitFor(() => expect(answered(phone.out, 1)).toEqual([{ t: 'blob_put_done', id: 1, error: 'failed' }]));
      warn.mockRestore();
    });

    it('is refused as forbidden without the sessions grant, before any byte is held', () => {
      const dictation = { transcribeForMember: vi.fn(async () => ({ text: 'x' })) };
      let id = '';
      const { phone } = build({ dictation, getGrants: () => JSON.stringify({ [id]: { sessions: false } }) });
      id = deviceId(phone.me.publicKey);
      phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
      sendRecording(phone, 1);
      expect(answered(phone.out, 1)).toEqual([{ t: 'blob_put_done', id: 1, error: 'forbidden' }]);
      expect(dictation.transcribeForMember).not.toHaveBeenCalled();
    });

    it('has its own cap: past DICTATION_PUT_MAX_BYTES too_large, past the image cap still taken', () => {
      const dictation = { transcribeForMember: vi.fn(async () => ({ text: 'x' })) };
      const { phone } = build({ dictation });
      phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
      phone.send({ t: 'blob_put', id: 1, mediaType: DICTATION_MEDIA_TYPE, bytes: DICTATION_PUT_MAX_BYTES + 1 });
      expect(answered(phone.out, 1)).toEqual([{ t: 'blob_put_done', id: 1, error: 'too_large' }]);
      phone.send({ t: 'blob_put', id: 2, mediaType: DICTATION_MEDIA_TYPE, bytes: BLOB_PUT_MAX_BYTES + 1 });
      expect(answered(phone.out, 2)).toEqual([]);
    });

    it('drops the answer when the channel was reset during the transcription', async () => {
      let finish: (v: { text: string }) => void = () => {};
      const dictation = { transcribeForMember: vi.fn(() => new Promise<{ text: string }>((r) => { finish = r; })) };
      const { phone } = build({ dictation });
      phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
      sendRecording(phone, 1);
      expect(dictation.transcribeForMember).toHaveBeenCalledTimes(1);
      phone.rehandshake();
      phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
      finish({ text: 'late' });
      await new Promise((r) => setTimeout(r, 0));
      expect(answered(phone.out, 1)).toEqual([]);
    });

    it('ends at not_image on a Mac that does not transcribe, as an older Mac answers', () => {
      const { phone } = build();
      phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
      sendRecording(phone, 1);
      expect(answered(phone.out, 1)).toEqual([{ t: 'blob_put_done', id: 1, error: 'not_image' }]);
    });
  });

  it('names this server with its name cut to PAIR_NAME_MAX_CHARS, so its hello always parses', () => {
    const long = 'm'.repeat(PAIR_NAME_MAX_CHARS + 20);
    const hello = serverHello({ serverVersion: '0.15.0', name: long, kind: 'desktop' });
    expect(hello.name).toBe(long.slice(0, PAIR_NAME_MAX_CHARS));
    expect(hello.macName).toBe(long.slice(0, PAIR_NAME_MAX_CHARS));
  });
  it('logs a frame it could not send, naming the device, and carries on', () => {
    const mac = generateIdentity();
    const phone = makePhone(mac, () => channel);
    let failing = false;
    const channel: Channel = openDeviceChannel({
      deviceId: 'dev1', identity: mac, peerKey: phone.me.publicKey, role: 'responder',
      hello: serverHello({ serverVersion: '0.15.0', name: 'studio', kind: 'desktop' }), hub: new Hub({ heartbeatIntervalMs: 60_000 }),
      inject: async () => ({ statusCode: 500, body: '{}' }), images: createImageStore(makeTmpDir('remote')), imagesDir: '',
      files: () => ({ status: 404 }), notifications: { get: () => allOn, set: () => {} }, onSeen: () => {},
      send: (body) => {
        if (failing) throw new Error('socket gone');
        phone.onMacBody(body);
      },
    });
    channel.receive(phone.hs.message!);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    failing = true;
    expect(() => phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' })).not.toThrow();
    expect(warn).toHaveBeenCalledWith('[remote] device dev1: send failed: socket gone');
    warn.mockRestore();
  });
  it('a throwing hook answers the request instead of throwing out of receive', () => {
    const { phone, images, onSeen } = build();
    phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(images, 'putBytes').mockImplementation(() => { throw new Error('disk full'); });
    onSeen.mockImplementation(() => { throw new Error('boom'); });
    phone.send({ t: 'blob_put', id: 6, mediaType: 'image/png', bytes: 1 });
    expect(() => phone.sendBlob({ kind: 'blob', id: 6, seq: 0, last: true, bytes: new Uint8Array(1) })).not.toThrow();
    expect(phone.out).toContainEqual({ t: 'blob_put_done', id: 6, error: 'internal' });
    expect(() => phone.send({ t: 'seen', sessionId: 's1' })).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});

/** A PNG whose IHDR says `w`×`h`, padded to `bytes` so it can span chunks. */
function pngOf(w: number, h: number, bytes = 64): Buffer {
  const b = Buffer.alloc(Math.max(bytes, 24), 1);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}

/**
 * A real session row, a real transcript and the real reader the service
 * builds: the confinement under test is the one a phone meets. The cwd and
 * the outside dir are in the OS temp dir, which on macOS is a symlink
 * (`/var` → `/private/var`), so a named path is read through its realpath.
 */
function fileWorld(opts: { hidden?: (sessionId: string) => boolean } = {}) {
  const db = openTmpDb('phone-files');
  const projectsDir = makeTmpDir('phone-projects');
  const cwd = makeTmpDir('phone-cwd');
  const outside = makeTmpDir('phone-outside');
  const named = join(outside, 'shot.png');
  writeFileSync(named, pngOf(3, 2));
  writeFileSync(join(outside, 'secret.png'), pngOf(1, 1));
  writeFileSync(join(outside, 'secret.txt'), 'never named');
  mkdirSync(join(projectsDir, 'p'));
  writeFileSync(
    join(projectsDir, 'p', 'sf.jsonl'),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: `Saved ${named}` }] } }) + '\n',
  );
  db.insert(sessions).values({ id: 'sf', projectDir: 'p', cwd, title: 'files', lastAt: 1, source: 'web' }).run();
  const { phone } = build({ ...opts, files: createPhoneFileReader(db, (id, projectDir) => join(projectsDir, projectDir, `${id}.jsonl`)) });
  phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
  let nextId = 1;
  /** One `file_get`; its `blob_meta`, and its bytes reassembled. */
  const get = (path: string, as: 'image' | 'text' | 'pdf', session = 'sf', edge?: number) => {
    const id = nextId++;
    phone.send({ t: 'file_get', id, session, path, as, ...(edge !== undefined ? { edge } : {}) });
    const meta = phone.out.find((m) => m.t === 'blob_meta' && m.id === id);
    const chunks = phone.blobs.filter((b) => b.id === id);
    return { meta, chunks, bytes: Buffer.concat(chunks.map((c) => c.bytes)) };
  };
  return { cwd, outside, named, phone, get };
}

describe('device channel file_get', () => {
  it('reads a text file inside the cwd', () => {
    const { cwd, get } = fileWorld();
    writeFileSync(join(cwd, 'notes.md'), '# hi\n');
    const res = get('notes.md', 'text');
    expect(res.meta).toEqual({ t: 'blob_meta', id: 1, status: 200, bytes: 5, mediaType: 'text/plain; charset=utf-8', size: 5 });
    expect(res.bytes.toString()).toBe('# hi\n');
    expect(get(join(cwd, 'notes.md'), 'text').bytes.toString()).toBe('# hi\n');
  });
  it('refuses a path outside the cwd that the session never named', () => {
    const { cwd, outside, get } = fileWorld();
    expect(get(join(outside, 'secret.png'), 'image')).toMatchObject({ meta: { status: 403 }, chunks: [] });
    expect(get(join(outside, 'secret.txt'), 'text')).toMatchObject({ meta: { status: 403 }, chunks: [] });
    expect(get('/etc/passwd', 'text')).toMatchObject({ meta: { status: 403 }, chunks: [] });
    // Spelled to climb out, and through a symlink inside the cwd: the realpath decides.
    const climb = join('..', outside.split('/').pop()!, 'secret.txt');
    expect(get(climb, 'text').meta).toMatchObject({ status: 403 });
    symlinkSync(join(outside, 'secret.txt'), join(cwd, 'link.txt'));
    expect(get('link.txt', 'text')).toMatchObject({ meta: { status: 403 }, chunks: [] });
    // Naming one file outside opens that file, not its neighbours.
    expect(get(join(outside, 'shot.png.bak'), 'image').meta).toMatchObject({ status: 404 });
  });
  it('reads an absolute path the transcript named, through its realpath, with its pixel size', () => {
    const { named, get } = fileWorld();
    const res = get(named, 'image');
    expect(res.meta).toEqual({ t: 'blob_meta', id: 1, status: 200, bytes: 64, mediaType: 'image/png', size: 64, w: 3, h: 2 });
    expect(res.bytes.equals(pngOf(3, 2))).toBe(true);
  });
  it('sends the file itself, as it is, when asked for a thumbnail it cannot make', async () => {
    const { named, phone, get } = fileWorld();
    get(named, 'image', 'sf', 512);
    await vi.waitFor(() => expect(phone.out.some((m) => m.t === 'blob_meta' && m.id === 1)).toBe(true));
    const meta = phone.out.find((m) => m.t === 'blob_meta' && m.id === 1);
    expect(meta).toEqual({ t: 'blob_meta', id: 1, status: 200, bytes: 64, mediaType: 'image/png', size: 64, w: 3, h: 2 });
    expect(Buffer.concat(phone.blobs.filter((b) => b.id === 1).map((c) => c.bytes)).equals(pngOf(3, 2))).toBe(true);
  });
  it('drops a thumbnail answer awaited across a reconnect', async () => {
    const { named, phone } = fileWorld();
    phone.send({ t: 'file_get', id: 1, session: 'sf', path: named, as: 'image', edge: 512 });
    phone.rehandshake();
    phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
    phone.out.length = 0;
    phone.send({ t: 'file_get', id: 1, session: 'sf', path: named, as: 'image', edge: 512 });
    await vi.waitFor(() => expect(phone.out.some((m) => m.t === 'blob_meta' && m.id === 1)).toBe(true));
    await new Promise((r) => setTimeout(r, 0));
    expect(phone.out.filter((m) => m.t === 'blob_meta' && m.id === 1)).toHaveLength(1);
  });
  it('answers 404 for a missing file and for an unknown session', () => {
    const { named, get } = fileWorld();
    expect(get('nope.md', 'text')).toMatchObject({ meta: { status: 404 }, chunks: [] });
    expect(get(named, 'image', 'no-such-session')).toMatchObject({ meta: { status: 404 }, chunks: [] });
  });
  it('has nothing of a session whose provider is switched off', () => {
    const { cwd, get } = fileWorld({ hidden: (id) => id === 'sf' });
    writeFileSync(join(cwd, 'notes.md'), '# hi');
    expect(get('notes.md', 'text')).toMatchObject({ meta: { status: 404 }, chunks: [] });
  });
  it('answers 413 with the size for text over the phone cap, and 415 for binary as text', () => {
    const { cwd, get } = fileWorld();
    writeFileSync(join(cwd, 'big.log'), 'x'.repeat(PHONE_TEXT_PREVIEW_MAX_BYTES + 1));
    expect(get('big.log', 'text')).toMatchObject({ meta: { status: 413, size: PHONE_TEXT_PREVIEW_MAX_BYTES + 1 }, chunks: [] });
    writeFileSync(join(cwd, 'blob.dat'), Buffer.from([1, 0, 2]));
    expect(get('blob.dat', 'text')).toMatchObject({ meta: { status: 415, mediaType: 'binary', size: 3 }, chunks: [] });
  });
  it('answers 415 for a file that is not an image when an image was asked', () => {
    const { cwd, get } = fileWorld();
    writeFileSync(join(cwd, 'notes.md'), '# hi');
    expect(get('notes.md', 'image')).toMatchObject({ meta: { status: 415 }, chunks: [] });
  });
  it('reads a PDF as bytes within the image bounds, under the desktop cap rather than the phone text one', () => {
    const { cwd, outside, get } = fileWorld();
    const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(PHONE_TEXT_PREVIEW_MAX_BYTES + 1)]);
    writeFileSync(join(cwd, 'report.pdf'), pdf);
    const res = get('report.pdf', 'pdf');
    expect(res.meta).toMatchObject({ status: 200, mediaType: 'application/pdf', size: pdf.length });
    expect(res.bytes.equals(pdf)).toBe(true);
    writeFileSync(join(outside, 'secret.pdf'), '%PDF-1.4');
    expect(get(join(outside, 'secret.pdf'), 'pdf')).toMatchObject({ meta: { status: 403 }, chunks: [] });
    expect(get('ghost.pdf', 'pdf')).toMatchObject({ meta: { status: 404 }, chunks: [] });
    writeFileSync(join(cwd, 'huge.pdf'), Buffer.alloc(FILE_PREVIEW_MAX_BYTES + 1));
    expect(get('huge.pdf', 'pdf')).toMatchObject({ meta: { status: 413, size: FILE_PREVIEW_MAX_BYTES + 1 }, chunks: [] });
  });
  it('answers 415 when the kind asked for and the file disagree, PDF or image', () => {
    const { cwd, named, get } = fileWorld();
    writeFileSync(join(cwd, 'report.pdf'), '%PDF-1.4');
    expect(get('report.pdf', 'image')).toMatchObject({ meta: { status: 415 }, chunks: [] });
    expect(get(named, 'pdf')).toMatchObject({ meta: { status: 415 }, chunks: [] });
    writeFileSync(join(cwd, 'notes.md'), '# hi');
    expect(get('notes.md', 'pdf')).toMatchObject({ meta: { status: 415 }, chunks: [] });
  });
  it('sends a large image in chunks, in order', () => {
    const { cwd, get } = fileWorld();
    const png = pngOf(640, 480, BLOB_CHUNK_BYTES * 2 + 5);
    writeFileSync(join(cwd, 'big.png'), png);
    const res = get('big.png', 'image');
    expect(res.meta).toMatchObject({ status: 200, bytes: png.length, size: png.length, w: 640, h: 480 });
    expect(res.chunks.map((c) => [c.seq, c.last])).toEqual([[0, false], [1, false], [2, true]]);
    expect(res.bytes.equals(png)).toBe(true);
  });
  it('drops a malformed file_get without an answer', () => {
    const { phone, named } = fileWorld();
    const before = phone.out.length;
    for (const bad of [
      { t: 'file_get', id: 1, session: 'sf', path: `${named}\n` },
      { t: 'file_get', id: 2, session: 'sf', path: `${named}\u0000.txt`, as: 'text' },
      { t: 'file_get', id: 3, session: 'sf', path: `/${'a'.repeat(FILE_PATH_MAX_CHARS)}`, as: 'text' },
      { t: 'file_get', id: 4, session: 'sf', path: named },
      { t: 'file_get', id: 5, session: 'sf', path: named, as: 'video' },
      { t: 'file_get', id: 6, session: 'sf', path: '', as: 'text' },
      { t: 'file_get', id: 7, session: 's\tf', path: named, as: 'image' },
    ]) phone.send(bad);
    expect(phone.out.length).toBe(before);
    expect(phone.blobs).toEqual([]);
  });
  it('a reader that throws answers 500 instead of throwing out of receive', () => {
    const { phone } = build({ files: () => { throw new Error('EACCES'); } });
    phone.send({ t: 'hello', protocol: PROTOCOL_VERSION, app: 'x' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => phone.send({ t: 'file_get', id: 9, session: 'sf', path: 'a.md', as: 'text' })).not.toThrow();
    expect(phone.out.at(-1)).toEqual({ t: 'blob_meta', id: 9, status: 500 });
    warn.mockRestore();
  });
});

describe('DeviceWatcher', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** A status frame, then the settle a stop waits out before it is reported. */
  const settleTo = (hub: Hub, sessionId: string, status: string) => {
    hub.publish('sessions', { event: 'status', sessionId, status });
    vi.advanceTimersByTime(NEEDS_INPUT_SETTLE_MS);
  };

  it('wakes once per session entering needs_input until seen, honouring the settings', () => {
    const hub = new Hub({ heartbeatIntervalMs: 60_000 });
    const wakes: string[] = [];
    let settings = allOn;
    const w = new DeviceWatcher({ deviceId: 'p1', hub, settings: () => settings, onWake: (id) => wakes.push(id) });
    w.start([{ id: 's1', title: 'one', status: 'working' }]);
    settleTo(hub, 's1', 'needs_input');
    settleTo(hub, 's1', 'working');
    settleTo(hub, 's1', 'needs_input');
    expect(wakes).toEqual(['s1', 's1']);
    settleTo(hub, 's1', 'working');
    settleTo(hub, 's1', 'needs_input');
    hub.publish('sessions', { event: 'upsert', session: { id: 's1', title: 'one', status: 'needs_input' } });
    vi.advanceTimersByTime(NEEDS_INPUT_SETTLE_MS);
    expect(wakes).toEqual(['s1', 's1', 's1']);
    settings = { ...allOn, needsInput: false };
    settleTo(hub, 's1', 'working');
    settleTo(hub, 's1', 'needs_input');
    expect(wakes).toHaveLength(3);
    w.stop();
    expect(hub.subscriberCount('sessions')).toBe(0);
  });
  it('wakes nobody for another member\'s session: that member wakes the phone for its own', () => {
    const hub = new Hub({ heartbeatIntervalMs: 60_000 });
    const wakes: string[] = [];
    const w = new DeviceWatcher({
      deviceId: 'p1', hub, settings: () => allOn, onWake: (id) => wakes.push(id), foreign: (id) => id === 'theirs' || id === 'seeded',
    });
    const machine = { id: 'b', name: 'laptop', kind: 'desktop', os: 'macos', online: true, asOf: null };
    w.start([{ id: 'seeded', status: 'working', machine }]);
    hub.publish('sessions', { event: 'upsert', session: { id: 'theirs', status: 'working', machine } });
    hub.publish('sessions', { event: 'status', sessionId: 'theirs', status: 'needs_input' });
    hub.publish('sessions', { event: 'upsert', session: { id: 'theirs', status: 'needs_input', machine } });
    hub.publish('sessions', { event: 'status', sessionId: 'seeded', status: 'needs_input' });
    vi.advanceTimersByTime(NEEDS_INPUT_SETTLE_MS);
    expect(wakes).toEqual([]);
    hub.publish('sessions', { event: 'upsert', session: { id: 'mine', status: 'working' } });
    settleTo(hub, 'mine', 'needs_input');
    expect(wakes).toEqual(['mine']);
    w.stop();
  });
  it('wakes nobody for a federated session it never saw an upsert of: a phone paired after the federation seeded', () => {
    const hub = new Hub({ heartbeatIntervalMs: 60_000 });
    const wakes: string[] = [];
    const w = new DeviceWatcher({
      deviceId: 'p1', hub, settings: () => allOn, onWake: (id) => wakes.push(id), foreign: (id) => id === 'theirs',
    });
    w.start([]);
    hub.publish('sessions', { event: 'status', sessionId: 'theirs', status: 'needs_input' });
    settleTo(hub, 'mine', 'needs_input');
    expect(wakes).toEqual(['mine']);
    w.stop();
  });
  it('wakes nothing for a turn that ends only for a moment, nor after stop', () => {
    const hub = new Hub({ heartbeatIntervalMs: 60_000 });
    const wakes: string[] = [];
    const w = new DeviceWatcher({ deviceId: 'p1', hub, settings: () => allOn, onWake: (id) => wakes.push(id) });
    w.start([{ id: 's1', title: 'one', status: 'working' }]);
    hub.publish('sessions', { event: 'status', sessionId: 's1', status: 'needs_input' });
    expect(wakes).toEqual([]);
    settleTo(hub, 's1', 'working');
    expect(wakes).toEqual([]);
    hub.publish('sessions', { event: 'status', sessionId: 's1', status: 'needs_input' });
    w.stop();
    vi.advanceTimersByTime(NEEDS_INPUT_SETTLE_MS);
    expect(wakes).toEqual([]);
  });
  it('wakes nothing while the user is at the Mac, and sends nothing muted later', () => {
    const hub = new Hub({ heartbeatIntervalMs: 60_000 });
    const wakes: string[] = [];
    let quiet = true;
    const w = new DeviceWatcher({ deviceId: 'p1', hub, settings: () => allOn, quiet: () => quiet, onWake: (id) => wakes.push(id) });
    w.start([{ id: 's1', title: 'one', status: 'working' }]);
    settleTo(hub, 's1', 'needs_input');
    hub.publish('errors', { event: 'error', error: { kind: 'session_failed', sessionId: 's1', message: 'boom' } });
    expect(wakes).toEqual([]);
    quiet = false;
    hub.publish('sessions', { event: 'upsert', session: { id: 's1', title: 'one', status: 'needs_input' } });
    vi.advanceTimersByTime(NEEDS_INPUT_SETTLE_MS);
    expect(wakes).toEqual([]);
    settleTo(hub, 's1', 'working');
    settleTo(hub, 's1', 'needs_input');
    expect(wakes).toEqual(['s1']);
    w.stop();
  });
  it('a session failure wakes too', () => {
    const hub = new Hub({ heartbeatIntervalMs: 60_000 });
    const wakes: string[] = [];
    const w = new DeviceWatcher({ deviceId: 'p1', hub, settings: () => allOn, onWake: (id) => wakes.push(id) });
    w.start([]);
    hub.publish('errors', { event: 'error', error: { kind: 'session_failed', sessionId: 's2', message: 'boom\nstack' } });
    expect(wakes).toEqual(['s2']);
  });
  it('seen clears the debounce, but does not invent a transition', () => {
    const hub = new Hub({ heartbeatIntervalMs: 60_000 });
    const wakes: string[] = [];
    const w = new DeviceWatcher({ deviceId: 'p1', hub, settings: () => allOn, onWake: (id) => wakes.push(id) });
    w.start([{ id: 's1', title: 'one', status: 'working' }]);
    settleTo(hub, 's1', 'needs_input');
    w.seen('s1');
    hub.publish('sessions', { event: 'upsert', session: { id: 's1', title: 'one', status: 'needs_input' } });
    vi.advanceTimersByTime(NEEDS_INPUT_SETTLE_MS);
    expect(wakes).toEqual(['s1']);
    settleTo(hub, 's1', 'working');
    settleTo(hub, 's1', 'needs_input');
    expect(wakes).toEqual(['s1', 's1']);
    w.stop();
  });
  it('a failure wakes even while a needs_input wake for the session is pending', () => {
    const hub = new Hub({ heartbeatIntervalMs: 60_000 });
    const wakes: string[] = [];
    const w = new DeviceWatcher({ deviceId: 'p1', hub, settings: () => allOn, onWake: (id) => wakes.push(id) });
    w.start([{ id: 's1', title: 'one', status: 'working' }]);
    settleTo(hub, 's1', 'needs_input');
    hub.publish('errors', { event: 'error', error: { kind: 'session_failed', sessionId: 's1', message: 'boom' } });
    expect(wakes).toEqual(['s1', 's1']);
    w.stop();
  });
  it('a throwing wake hook does not stop later wakes, and start twice subscribes once', () => {
    const hub = new Hub({ heartbeatIntervalMs: 60_000 });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let calls = 0;
    const w = new DeviceWatcher({
      deviceId: 'p1', hub, settings: () => allOn,
      onWake: () => { calls++; if (calls === 1) throw new Error('push down'); },
    });
    w.start([{ id: 's1', title: 'one', status: 'working' }]);
    w.start([]);
    expect(hub.subscriberCount('sessions')).toBe(1);
    settleTo(hub, 's1', 'needs_input');
    hub.publish('sessions', { event: 'upsert', session: { id: 's2', title: 'two', status: 'working' } });
    settleTo(hub, 's2', 'needs_input');
    expect(calls).toBe(2);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    w.stop();
  });
});

describe('wakeToken', () => {
  it('is 16 bytes, stable per session and secret, and opaque', () => {
    const secret = new Uint8Array(32).fill(5);
    const a = wakeToken(secret, 's1');
    expect(a).toHaveLength(16);
    expect(wakeToken(secret, 's1')).toEqual(a);
    expect(wakeToken(secret, 's2')).not.toEqual(a);
    expect(wakeToken(new Uint8Array(32).fill(6), 's1')).not.toEqual(a);
  });
});
