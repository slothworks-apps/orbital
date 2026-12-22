import { describe, it, expect, vi } from 'vitest';
import { FLAG_ALERT, FLAG_STATE, FLAG_WAKE } from '@orbital/shared/remote/frame';
import { ARMED_ALERT_CHANNEL_ID } from '@orbital/shared/remote/push';
import { ALERT_PUSH_TEXT, FcmPushSender, PUSH_TEXT, fcmMessage, wakeHook } from '../src/push.js';
import { openRelayStore } from '../src/store.js';

describe('wakeHook', () => {
  it('sends to the phone token tagged with the wake token, and skips a phone without a token', async () => {
    const store = await openRelayStore(':memory:');
    await store.upsertDevice({ id: 'mac', kind: 'mac' });
    await store.upsertDevice({ id: 'phone', kind: 'phone' });
    await store.setPushToken('phone', 'fcm-1');
    await store.upsertDevice({ id: 'mute', kind: 'phone' });
    const sender = { send: vi.fn(async () => {}) };
    const hook = wakeHook(store, sender);
    await hook('mac', 'phone', new Uint8Array(16).fill(1), FLAG_WAKE | FLAG_STATE);
    await hook('mac', 'phone', new Uint8Array(16).fill(2), FLAG_WAKE);
    await hook('mac', 'mute', new Uint8Array(16).fill(1), FLAG_WAKE | FLAG_ALERT);
    await new Promise((r) => setTimeout(r, 0));
    expect(sender.send.mock.calls).toEqual([
      ['fcm-1', { tag: '01'.repeat(16) }],
      ['fcm-1', { tag: '02'.repeat(16) }],
    ]);
  });

  it('marks the push an alert only when the wake carries FLAG_ALERT, whatever else is set', async () => {
    const store = await openRelayStore(':memory:');
    await store.upsertDevice({ id: 'phone', kind: 'phone' });
    await store.setPushToken('phone', 'fcm-1');
    const sender = { send: vi.fn(async () => {}) };
    const hook = wakeHook(store, sender);
    const wake = new Uint8Array(16).fill(3);
    await hook('mac', 'phone', wake, FLAG_WAKE | FLAG_STATE | FLAG_ALERT);
    // Bits no flag names yet are not read as an alert.
    await hook('mac', 'phone', wake, FLAG_WAKE | FLAG_STATE | 0xf8);
    expect(sender.send.mock.calls).toEqual([
      ['fcm-1', { tag: '03'.repeat(16), alert: true }],
      ['fcm-1', { tag: '03'.repeat(16) }],
    ]);
  });
});

describe('fcmMessage', () => {
  const tag = 'ab'.repeat(16);

  it('an ordinary wake: the silent channel, no sound, the token as tag and collapse id', () => {
    expect(fcmMessage('fcm-1', { tag })).toEqual({
      token: 'fcm-1',
      notification: PUSH_TEXT,
      data: { tag },
      android: { collapse_key: 'needs-input', priority: 'high', notification: { channel_id: 'needs_input', tag } },
      apns: { headers: { 'apns-collapse-id': tag } },
    });
  });

  it('an alert: its own channel and collapse key, the system sound, and a tag an ordinary push cannot replace', () => {
    const message = fcmMessage('fcm-1', { tag, alert: true });
    expect(message.notification).toEqual(ALERT_PUSH_TEXT);
    expect(message.android.notification.channel_id).toBe(ARMED_ALERT_CHANNEL_ID);
    expect(message.android.collapse_key).not.toBe(fcmMessage('fcm-1', { tag }).android.collapse_key);
    expect(message.apns).toMatchObject({ payload: { aps: { sound: 'default' } } });
    const ordinary = fcmMessage('fcm-1', { tag });
    expect(message.android.notification.tag).not.toBe(ordinary.android.notification.tag);
    expect(message.apns.headers['apns-collapse-id']).not.toBe(ordinary.apns.headers['apns-collapse-id']);
    // The tap still reads the bare token.
    expect(message.data).toEqual({ tag });
  });
});

describe('FcmPushSender', () => {
  it('exchanges a service-account JWT for a bearer and posts the message', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.includes('oauth2')) return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }));
      return new Response('{}', { status: 200 });
    });
    const { generateKeyPairSync } = await import('node:crypto');
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    const sender = new FcmPushSender(
      { project_id: 'proj', client_email: 'svc@proj.iam', private_key: pem, token_uri: 'https://oauth2.googleapis.com/token' },
      fetchImpl as any,
      () => 1_700_000_000_000,
    );
    await sender.send('fcm-1', { tag: 'aa' });
    await sender.send('fcm-1', { tag: 'bb' });
    expect(calls.map((c) => c.url)).toEqual([
      'https://oauth2.googleapis.com/token',
      'https://fcm.googleapis.com/v1/projects/proj/messages:send',
      'https://fcm.googleapis.com/v1/projects/proj/messages:send',
    ]);
    const sent = JSON.parse(calls[1].init.body as string);
    expect(sent.message.token).toBe('fcm-1');
    expect(sent.message.notification).toEqual({ title: 'Orbital', body: 'A session has an update' });
    expect(sent.message.android.notification.tag).toBe('aa');
    expect(sent.message.apns.headers['apns-collapse-id']).toBe('aa');
    expect(sent.message.data).toEqual({ tag: 'aa' });
    expect((calls[1].init.headers as Record<string, string>).authorization).toBe('Bearer tok');
  });

  it('drops a rejected bearer and resends once with a fresh one', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    let tokenCalls = 0;
    let sendCalls = 0;
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.includes('oauth2')) {
        tokenCalls++;
        return new Response(JSON.stringify({ access_token: `tok${tokenCalls}`, expires_in: 3600 }));
      }
      sendCalls++;
      return new Response('{}', { status: sendCalls === 1 ? 401 : 200 });
    });
    const { generateKeyPairSync } = await import('node:crypto');
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    const sender = new FcmPushSender(
      { project_id: 'proj', client_email: 'svc@proj.iam', private_key: pem, token_uri: 'https://oauth2.googleapis.com/token' },
      fetchImpl as any,
      () => 1_700_000_000_000,
    );
    await sender.send('fcm-1', { tag: 'aa' });
    expect(calls.map((c) => c.url)).toEqual([
      'https://oauth2.googleapis.com/token',
      'https://fcm.googleapis.com/v1/projects/proj/messages:send',
      'https://oauth2.googleapis.com/token',
      'https://fcm.googleapis.com/v1/projects/proj/messages:send',
    ]);
    expect((calls[3].init.headers as Record<string, string>).authorization).toBe('Bearer tok2');
  });

  it('throws when the resend after a rejected bearer also fails', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('oauth2')) return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }));
      return new Response('{}', { status: 401 });
    });
    const { generateKeyPairSync } = await import('node:crypto');
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    const sender = new FcmPushSender(
      { project_id: 'proj', client_email: 'svc@proj.iam', private_key: pem, token_uri: 'https://oauth2.googleapis.com/token' },
      fetchImpl as any,
      () => 1_700_000_000_000,
    );
    await expect(sender.send('fcm-1', { tag: 'aa' })).rejects.toThrow('fcm 401');
  });
});
