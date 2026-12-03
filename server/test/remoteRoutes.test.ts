import { describe, it, expect, vi } from 'vitest';
import { join } from 'node:path';
import { buildServer } from '../src/index.js';
import { openDb } from '../src/db/database.js';
import { settings as settingsTable } from '../src/db/schema.js';
import type { OrbitalDb } from '../src/db/database.js';
import { DeviceStore } from '../src/remote/devices.js';
import { RosterStore } from '../src/remote/rosterStore.js';
import { RemoteService } from '../src/remote/service.js';
import { Hub } from '../src/api/hub.js';
import { DEVICE_HEADER, remoteInjectOptions } from '../src/remote/inject.js';
import { generateIdentity, deviceId, toBase64Url } from '@orbital/shared/remote/keys';
import { PAIRING_SECRET_BYTES } from '@orbital/shared/remote/relayApi';
import { describeDevice, foundRoster } from '@orbital/shared/remote/roster';
import { loadOrCreateIdentity } from '../src/remote/identity.js';
import { parseNotificationSettings } from '@orbital/shared/notifications';
import { makeTmpDir } from './tmp.js';

async function server(enabled: boolean, relayUrl = 'http://127.0.0.1:1', seed?: (db: OrbitalDb, dir: string) => void) {
  const dir = makeTmpDir('remote');
  const dbPath = join(dir, 'index.db');
  const db = openDb(dbPath);
  db.insert(settingsTable).values({ key: 'remote_enabled', value: String(enabled) })
    .onConflictDoUpdate({ target: settingsTable.key, set: { value: String(enabled) } }).run();
  db.insert(settingsTable).values({ key: 'remote_relay_url', value: relayUrl })
    .onConflictDoUpdate({ target: settingsTable.key, set: { value: relayUrl } }).run();
  seed?.(db, dir);
  db.$client.close();
  return buildServer({ dbPath, claudeDir: join(dir, 'claude'), dataDir: dir });
}

/**
 * Another member that links in the roster: this device (its identity in
 * `dir`) is in a group, as its primary or as a member of another device's.
 */
function withMember(db: OrbitalDb, dir: string, asPrimary = true): void {
  const self = loadOrCreateIdentity(dir).identity;
  const primary = asPrimary ? self : generateIdentity();
  const peer = deviceId(generateIdentity().publicKey);
  const others = [{ id: peer, kind: 'desktop' }, ...(asPrimary ? [] : [{ id: deviceId(self.publicKey), kind: 'desktop' }])];
  const roster = foundRoster(primary, 'desktop', others, 1)!;
  new RosterStore(db).replace({
    roster, descriptions: [describeDevice(peer, { name: 'peer', os: 'linux', links: true }, primary, 1)], left: [],
  });
}

describe('/api/remote', () => {
  it('reports a disabled service and refuses to pair', async () => {
    const app = await server(false);
    const status = await app.inject({ method: 'GET', url: '/api/remote' });
    expect(status.json()).toMatchObject({ enabled: false, relay: 'off', devices: [], pendingPair: null, macId: null });
    const pair = await app.inject({ method: 'POST', url: '/api/remote/pair' });
    expect(pair.statusCode).toBe(409);
    expect(pair.json()).toEqual({ error: 'disabled' });
    await app.close();
  });
  it('an enabled service has an identity and reports connecting while the relay is unreachable', async () => {
    const app = await server(true);
    const status = await app.inject({ method: 'GET', url: '/api/remote' });
    expect(status.json()).toMatchObject({ enabled: true, relay: 'connecting', relayUrl: 'http://127.0.0.1:1' });
    expect(status.json().macId).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(status.json().macName).not.toBe('');
    const pair = await app.inject({ method: 'POST', url: '/api/remote/pair' });
    expect(pair.statusCode).toBe(409);
    expect(pair.json()).toEqual({ error: 'offline' });
    expect((await app.inject({ method: 'POST', url: '/api/remote/pair/confirm', payload: { accept: true, phone: 'p', code: 'ABCDEF' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: '/api/remote/devices/nope' })).statusCode).toBe(404);
    await app.close();
  });
  it('a settings change to remote_enabled starts and stops the service', async () => {
    const app = await server(false);
    await app.inject({ method: 'PATCH', url: '/api/settings', payload: { remote_enabled: 'true' } });
    expect((await app.inject({ method: 'GET', url: '/api/remote' })).json().enabled).toBe(true);
    await app.inject({ method: 'PATCH', url: '/api/settings', payload: { remote_enabled: 'false' } });
    expect((await app.inject({ method: 'GET', url: '/api/remote' })).json()).toMatchObject({ enabled: false, relay: 'off' });
    await app.close();
  });
  it('a remote that cannot start leaves boot alone and reports why, until a good setting fixes it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const app = await server(true, 'foo');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[remote] could not start'));
    warn.mockRestore();
    const broken = (await app.inject({ method: 'GET', url: '/api/remote' })).json();
    expect(broken).toMatchObject({ enabled: true, relay: 'off', macId: null });
    expect(broken.error).toEqual(expect.any(String));
    expect((await app.inject({ method: 'GET', url: '/api/sessions' })).statusCode).toBe(200);
    await app.inject({ method: 'PATCH', url: '/api/settings', payload: { remote_relay_url: 'http://127.0.0.1:1' } });
    expect((await app.inject({ method: 'GET', url: '/api/remote' })).json()).toMatchObject({ relay: 'connecting', error: null });
    await app.close();
  });
  it('a Mac-name change publishes the new name without restarting; a relay URL change restarts', async () => {
    const app = await server(true);
    const stop = vi.spyOn(RemoteService.prototype, 'stop');
    const publish = vi.spyOn(Hub.prototype, 'publish');
    try {
      await app.inject({ method: 'PATCH', url: '/api/settings', payload: { remote_mac_name: 'Studio' } });
      expect(stop).not.toHaveBeenCalled();
      expect(publish).toHaveBeenCalledWith('remote', expect.objectContaining({ event: 'status', macName: 'Studio' }));
      await app.inject({ method: 'PATCH', url: '/api/settings', payload: { remote_relay_url: 'http://127.0.0.1:2' } });
      expect(stop).toHaveBeenCalledTimes(1);
    } finally {
      stop.mockRestore();
      publish.mockRestore();
      await app.close();
    }
  });
  it('a relay secret change restarts the remote; saving the same secret again does not', async () => {
    const app = await server(true);
    const stop = vi.spyOn(RemoteService.prototype, 'stop');
    try {
      await app.inject({ method: 'PATCH', url: '/api/settings', payload: { remote_relay_secret: 'x' } });
      expect(stop).toHaveBeenCalledTimes(1);
      await app.inject({ method: 'PATCH', url: '/api/settings', payload: { remote_relay_secret: 'x' } });
      expect(stop).toHaveBeenCalledTimes(1);
    } finally {
      stop.mockRestore();
      await app.close();
    }
  });
  it('restart tries again with the same settings and answers the new status', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const app = await server(true, 'foo');
    warn.mockClear();
    const res = await app.inject({ method: 'POST', url: '/api/remote/restart' });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[remote] could not start'));
    warn.mockRestore();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ enabled: true, relay: 'off' });
    expect(res.json().error).toEqual(expect.any(String));
    await app.close();
  });
  it('confirm needs the phone the user verified', async () => {
    const app = await server(false);
    const noPhone = await app.inject({ method: 'POST', url: '/api/remote/pair/confirm', payload: { accept: true } });
    expect(noPhone.statusCode).toBe(400);
    // An accept without the code typed from the phone is malformed; a reject needs none.
    const noCode = await app.inject({ method: 'POST', url: '/api/remote/pair/confirm', payload: { accept: true, phone: 'p' } });
    expect(noCode.statusCode).toBe(400);
    const reject = await app.inject({ method: 'POST', url: '/api/remote/pair/confirm', payload: { accept: false, phone: 'p' } });
    expect(reject.statusCode).toBe(404);
    const none = await app.inject({ method: 'POST', url: '/api/remote/pair/confirm', payload: { accept: true, phone: 'p', code: 'ABCDEF' } });
    expect(none.statusCode).toBe(404);
    await app.close();
  });
  it('revoke removes a paired phone with the remote off', async () => {
    const phone = deviceId(generateIdentity().publicKey);
    const app = await server(false, 'http://127.0.0.1:1', (db) => new DeviceStore(db).add({
      id: phone, name: 'iPhone', platform: 'ios', kind: 'phone', pairedAt: 1, notifications: parseNotificationSettings({}),
    }));
    expect((await app.inject({ method: 'GET', url: '/api/remote' })).json().devices).toHaveLength(1);
    expect((await app.inject({ method: 'DELETE', url: `/api/remote/devices/${phone}` })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/remote' })).json().devices).toEqual([]);
    await app.close();
  });
  it('leave is refused while the relay is not online, with the remote off or still connecting', async () => {
    for (const enabled of [false, true]) {
      const app = await server(enabled);
      const res = await app.inject({ method: 'POST', url: '/api/remote/leave' });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ error: 'offline' });
      await app.close();
    }
  });
  it('removing this device\'s own id is refused like leave while the relay is not online, and changes nothing', async () => {
    const app = await server(true);
    const before = (await app.inject({ method: 'GET', url: '/api/remote' })).json();
    const res = await app.inject({ method: 'DELETE', url: `/api/remote/devices/${before.macId}` });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'offline' });
    expect((await app.inject({ method: 'GET', url: '/api/remote' })).json().group).toEqual(before.group);
    await app.close();
  });
  it('join is refused with in_group between two groups, and with not_primary on a member that is not the primary', async () => {
    const code = (group: boolean) => JSON.stringify({
      v: 1, relay: 'http://127.0.0.1:1', mac: deviceId(generateIdentity().publicKey), name: 'studio', token: 't',
      secret: toBase64Url(new Uint8Array(PAIRING_SECRET_BYTES)), kind: 'desktop', ...(group ? { group: true } : {}),
    });
    const primary = await server(true, 'http://127.0.0.1:1', (db, dir) => withMember(db, dir));
    const res = await primary.inject({ method: 'POST', url: '/api/remote/join', payload: { code: code(true) } });
    expect([res.statusCode, res.json()]).toEqual([409, { error: 'in_group' }]);
    expect((await primary.inject({ method: 'GET', url: '/api/remote' })).json().group).toMatchObject({ isPrimary: true });
    await primary.close();
    const member = await server(true, 'http://127.0.0.1:1', (db, dir) => withMember(db, dir, false));
    const refused = await member.inject({ method: 'POST', url: '/api/remote/join', payload: { code: code(false) } });
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: 'not_primary', primary: { name: expect.any(String) } });
    expect((await member.inject({ method: 'POST', url: '/api/remote/pair' })).statusCode).toBe(403);
    // Only the primary removes a member.
    const { members } = (await member.inject({ method: 'GET', url: '/api/remote' })).json().group as { members: { id: string; self: boolean }[] };
    const other = members.find((m) => !m.self)!;
    const removed = await member.inject({ method: 'DELETE', url: `/api/remote/devices/${other.id}` });
    expect([removed.statusCode, removed.json().error]).toEqual([403, 'not_primary']);
    await member.close();
  });
  it('handing the primary role on: only the primary, only to a member, only while it is online', async () => {
    const member = await server(true, 'http://127.0.0.1:1', (db, dir) => withMember(db, dir, false));
    const { members } = (await member.inject({ method: 'GET', url: '/api/remote' })).json().group as { members: { id: string; self: boolean }[] };
    const peer = members.find((m) => !m.self)!.id;
    const refused = await member.inject({ method: 'POST', url: `/api/remote/devices/${peer}/handover` });
    expect([refused.statusCode, refused.json().error]).toEqual([403, 'not_primary']);
    await member.close();
    const primary = await server(true, 'http://127.0.0.1:1', (db, dir) => withMember(db, dir));
    const status = (await primary.inject({ method: 'GET', url: '/api/remote' })).json().group as { members: { id: string; self: boolean }[] };
    const other = status.members.find((m) => !m.self)!.id;
    expect((await primary.inject({ method: 'POST', url: '/api/remote/devices/nope/handover' })).statusCode).toBe(404);
    // The relay is unreachable here: the member is not online, so the role stays.
    const offline = await primary.inject({ method: 'POST', url: `/api/remote/devices/${other}/handover` });
    expect([offline.statusCode, offline.json().error]).toEqual([409, 'offline']);
    expect((await primary.inject({ method: 'GET', url: '/api/remote' })).json().group).toMatchObject({ isPrimary: true });
    await primary.close();
  });
  it('cancelling a join answers ok while one waits, and 404 when none does', async () => {
    const app = await server(true);
    const cancel = vi.spyOn(RemoteService.prototype, 'cancelJoin').mockReturnValueOnce(true);
    try {
      const first = await app.inject({ method: 'DELETE', url: '/api/remote/join' });
      expect(first.statusCode).toBe(200);
      expect(first.json()).toEqual({ ok: true });
      cancel.mockRestore();
      expect((await app.inject({ method: 'DELETE', url: '/api/remote/join' })).statusCode).toBe(404);
    } finally {
      cancel.mockRestore();
      await app.close();
    }
  });
  it('the relay URL is refused while another member is live, and saved while this device is alone', async () => {
    const grouped = await server(true, 'http://127.0.0.1:1', (db, dir) => withMember(db, dir));
    expect((await grouped.inject({ method: 'GET', url: '/api/remote' })).json().group.relayLocked).toBe(true);
    const refused = await grouped.inject({ method: 'PATCH', url: '/api/settings', payload: { remote_relay_url: 'http://127.0.0.1:2' } });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({ error: 'in_group' });
    expect((await grouped.inject({ method: 'GET', url: '/api/settings' })).json().remote_relay_url).toBe('http://127.0.0.1:1');
    // Every other setting saves as before.
    expect((await grouped.inject({ method: 'PATCH', url: '/api/settings', payload: { remote_mac_name: 'Studio' } })).statusCode).toBe(200);
    await grouped.close();
    const alone = await server(true);
    expect((await alone.inject({ method: 'PATCH', url: '/api/settings', payload: { remote_relay_url: 'http://127.0.0.1:2' } })).statusCode).toBe(200);
    await alone.close();
  });
  it('the relay secret is refused like the URL while another member is live', async () => {
    const grouped = await server(true, 'http://127.0.0.1:1', (db, dir) => withMember(db, dir));
    const refused = await grouped.inject({ method: 'PATCH', url: '/api/settings', payload: { remote_relay_secret: 'other' } });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({ error: 'in_group' });
    await grouped.close();
  });
  it('a Mac whose only other device is a phone paired with it changes its relay URL and secret, and joins', async () => {
    const phone = deviceId(generateIdentity().publicKey);
    const app = await server(true, 'http://127.0.0.1:1', (db) => {
      new DeviceStore(db).add({
        id: phone, name: 'iPhone', platform: 'ios', kind: 'phone', pairedAt: 1, notifications: parseNotificationSettings({}),
      });
    });
    try {
      // A Mac from before groups: at its start it founds its group with its phone, as their primary.
      expect((await app.inject({ method: 'GET', url: '/api/remote' })).json().group).toMatchObject({ relayLocked: false, isPrimary: true });
      const code = JSON.stringify({
        v: 1, relay: 'http://127.0.0.1:1', mac: deviceId(generateIdentity().publicKey), name: 'studio', token: 't',
        secret: toBase64Url(new Uint8Array(PAIRING_SECRET_BYTES)),
      });
      expect((await app.inject({ method: 'POST', url: '/api/remote/join', payload: { code } })).json()).not.toEqual({ error: 'in_group' });
      expect((await app.inject({ method: 'PATCH', url: '/api/settings', payload: { remote_relay_secret: 'other' } })).statusCode).toBe(200);
      expect((await app.inject({ method: 'PATCH', url: '/api/settings', payload: { remote_relay_url: 'http://127.0.0.1:2' } })).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
  it('a roster that cannot be read leaves the relay URL unlocked, as the status does', async () => {
    const app = await server(true, 'http://127.0.0.1:1', (db, dir) => withMember(db, dir));
    const list = vi.spyOn(RosterStore.prototype, 'read').mockImplementation(() => { throw new Error('no such table'); });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const res = await app.inject({ method: 'PATCH', url: '/api/settings', payload: { remote_relay_url: 'http://127.0.0.1:2' } });
      expect(res.statusCode).toBe(200);
    } finally {
      list.mockRestore();
      warn.mockRestore();
      await app.close();
    }
  });
  it('a member may not change this device\'s remote_ settings; every other key, and a local request, go through', async () => {
    const app = await server(false);
    const patch = (payload: Record<string, string>, device?: string) =>
      app.inject(remoteInjectOptions({ method: 'PATCH', url: '/api/settings', payload, device }, undefined));
    const settings = async () => (await app.inject({ method: 'GET', url: '/api/settings' })).json();
    try {
      for (const payload of [{ remote_relay_url: 'http://127.0.0.1:2' }, { remote_enabled: 'true' }, { theme: 'desk', remote_mac_name: 'x' }] as Record<string, string>[]) {
        const res = await patch(payload, 'member-id');
        expect([res.statusCode, res.json()], JSON.stringify(payload)).toEqual([403, { error: 'not_allowed' }]);
      }
      expect(await settings()).toMatchObject({ remote_relay_url: 'http://127.0.0.1:1', remote_enabled: 'false' });
      expect((await settings()).theme).toBeUndefined();
      expect((await patch({ theme: 'desk' }, 'member-id')).statusCode).toBe(200);
      expect((await settings()).theme).toBe('desk');
      expect((await patch({ remote_mac_name: 'Studio' })).statusCode).toBe(200);
      expect((await settings()).remote_mac_name).toBe('Studio');
    } finally {
      await app.close();
    }
  });
  it('a phone\'s body-less POST reaches its route instead of failing on an empty JSON body', async () => {
    const app = await server(false);
    const res = await app.inject(remoteInjectOptions({ method: 'POST', url: '/api/sessions/nope/interrupt' }, undefined));
    expect(res.statusCode).not.toBe(400);
    expect(res.body).not.toContain('FST_ERR_CTP_EMPTY_JSON_BODY');
    await app.close();
  });
});

describe('remoteInjectOptions', () => {
  it('passes the host guard, and sends a content type only with a body', () => {
    expect(remoteInjectOptions({ method: 'GET', url: '/api/sessions' }, undefined)).toEqual({
      method: 'GET', url: '/api/sessions', payload: undefined, headers: { host: '127.0.0.1' },
    });
    expect(remoteInjectOptions({ method: 'POST', url: '/api/sessions/s/message', payload: { text: 'hi' } }, undefined).headers)
      .toEqual({ host: '127.0.0.1', 'content-type': 'application/json' });
  });
  it('names the asking member in DEVICE_HEADER, and only when there is one', () => {
    expect(remoteInjectOptions({ method: 'GET', url: '/api/sessions', device: 'dev1' }, undefined).headers)
      .toEqual({ host: '127.0.0.1', [DEVICE_HEADER]: 'dev1' });
  });
});
