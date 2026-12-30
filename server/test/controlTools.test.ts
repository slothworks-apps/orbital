import { describe, it, expect } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildServer } from '../src/index.js';
import { CONTROL_OPERATIONS, type ControlOperation } from '../src/control/catalog.js';
import { type ControlRequest, controlRequest, controlTools, offeredOperations, onMachine } from '../src/runner/controlTools.js';
import { remoteInjectOptions } from '../src/remote/inject.js';
import { makeTmpDir } from './tmp.js';

const CATALOG: ControlOperation[] = [
  { name: 'get_session', area: 'sessions', method: 'GET', path: '/api/sessions/:id', does: '' },
  { name: 'list_messages', area: 'sessions', method: 'GET', path: '/api/sessions/:id/messages', does: '' },
  { name: 'end_session', area: 'sessions', method: 'POST', path: '/api/sessions/:id/end', does: '', notOnCaller: true },
  { name: 'toggle_mcp', area: 'mcp', method: 'POST', path: '/api/sessions/:id/mcp/:name/enabled', does: '' },
  { name: 'update_settings', area: 'settings', method: 'PATCH', path: '/api/settings', does: '', deniedKeys: (k) => k.startsWith('remote_') },
  { name: 'delete_tag', area: 'tags', method: 'DELETE', path: '/api/tags/:id', does: '' },
  { name: 'handoff_session', area: 'sessions', method: 'POST', path: '/api/sessions/:id/fork', does: '', fixed: { mode: 'handoff' }, marksCaller: true },
];

const req = (name: string, params: Record<string, unknown> | undefined, kind: 'read' | 'act' = 'read') =>
  controlRequest('caller', name, params, kind, CATALOG);

describe('controlRequest', () => {
  it('fills path params by name and sends the rest as the query of a read', () => {
    expect(req('list_messages', { id: 'abc', before: 'x y', limit: 20 }))
      .toEqual({ ok: true, method: 'GET', url: '/api/sessions/abc/messages?before=x+y&limit=20' });
  });

  it('sends the rest as the body of an act, and encodes a path param that is not a plain word', () => {
    expect(req('toggle_mcp', { id: 's1', name: 'claude.ai Gmail', enabled: false }, 'act'))
      .toEqual({ ok: true, method: 'POST', url: '/api/sessions/s1/mcp/claude.ai%20Gmail/enabled', payload: { enabled: false } });
  });

  it('cannot climb out of its route through a path param', () => {
    expect(req('get_session', { id: '..' }).ok).toBe(false);
    expect(req('get_session', { id: '../tags' })).toEqual({ ok: true, method: 'GET', url: '/api/sessions/..%2Ftags' });
  });

  it('refuses a missing path param and an unknown operation', () => {
    expect(req('get_session', {})).toEqual({ ok: false, error: 'get_session needs id' });
    expect(req('nope', {}).ok).toBe(false);
  });

  it('keeps reads and acts on their own tools', () => {
    expect(req('end_session', { id: 's1' }, 'read').ok).toBe(false);
    expect(req('get_session', { id: 's1' }, 'act').ok).toBe(false);
    expect(req('delete_tag', { id: 3 }, 'act')).toEqual({ ok: true, method: 'DELETE', url: '/api/tags/3' });
  });

  it('refuses a body key the operation keeps for the user', () => {
    expect(req('update_settings', { map_theme: 'desk', remote_relay_secret: 'x' }, 'act').ok).toBe(false);
    expect(req('update_settings', { map_theme: 'desk' }, 'act').ok).toBe(true);
  });

  it('will not stop the calling session, but will stop another', () => {
    expect(req('end_session', { id: 'caller' }, 'act').ok).toBe(false);
    expect(req('end_session', { id: 'other' }, 'act').ok).toBe(true);
  });

  it('sends an operation\'s fixed keys, and says so only when it acts on the calling session', () => {
    expect(req('handoff_session', { id: 'caller', mode: 'fork', caller: false, summary: 's' }, 'act'))
      .toEqual({ ok: true, method: 'POST', url: '/api/sessions/caller/fork', payload: { summary: 's', caller: true, mode: 'handoff' } });
    expect(req('handoff_session', { id: 'other', caller: true }, 'act'))
      .toEqual({ ok: true, method: 'POST', url: '/api/sessions/other/fork', payload: { mode: 'handoff' } });
  });

  it('leaves out an operation of a Labs feature while its switch is off', () => {
    const catalog: ControlOperation[] = [...CATALOG, { name: 'fork_session', area: 'sessions', method: 'POST', path: '/x/:id', does: '', labs: 'fork_enabled' }];
    expect(offeredOperations((k) => k !== 'fork_enabled', catalog).map((o) => o.name)).not.toContain('fork_session');
    expect(offeredOperations((k) => k === 'fork_enabled', catalog).map((o) => o.name)).toContain('fork_session');
    expect(controlRequest('caller', 'fork_session', { id: 's' }, 'act', offeredOperations(() => false, catalog)).ok).toBe(false);
  });

  it('strips machine parameter before path processing', () => {
    // machine is not a path param, so it should be removed in controlRequest
    // then onMachine adds it back to the request
    const baseReq = req('get_session', { id: 'abc', machine: 'device-2' });
    expect(baseReq.ok).toBe(true);
    expect(baseReq).toMatchObject({ url: '/api/sessions/abc' });
    expect(onMachine(baseReq, 'device-2')).toMatchObject({ url: '/api/sessions/abc?machine=device-2' });
  });
});

describe('onMachine', () => {
  it('adds machine to GET request as query param', () => {
    const req: ControlRequest = { ok: true, method: 'GET', url: '/api/sessions?limit=10' };
    const result = onMachine(req, 'device-2');
    expect(result).toMatchObject({ url: '/api/sessions?limit=10&machine=device-2' });
  });

  it('adds machine to DELETE request as query param', () => {
    const req: ControlRequest = { ok: true, method: 'DELETE', url: '/api/tags/3' };
    const result = onMachine(req, 'device-2');
    expect(result).toMatchObject({ url: '/api/tags/3?machine=device-2' });
  });

  it('adds machine to POST request in payload', () => {
    const req: ControlRequest = { ok: true, method: 'POST', url: '/api/sessions', payload: { prompt: 'hello' } };
    const result = onMachine(req, 'device-2');
    expect(result).toMatchObject({ payload: { prompt: 'hello', machine: 'device-2' } });
  });

  it('ignores undefined machine', () => {
    const req: ControlRequest = { ok: true, method: 'GET', url: '/api/sessions' };
    const result = onMachine(req, undefined);
    expect(result).toEqual(req);
  });

  it('ignores failed requests', () => {
    const req: ControlRequest = { ok: false, error: 'something' };
    const result = onMachine(req, 'device-2');
    expect(result).toEqual(req);
  });
});

describe('error message formatting in control tools', () => {
  it('formats not_granted errors with device name', async () => {
    await withServer(async (_app) => {
      const getDeviceName = (id: string) => id === 'device-2' ? 'laptop' : null;
      const tools = controlTools('caller', async () => {
        return { statusCode: 403, body: JSON.stringify({ error: 'not_granted', grant: 'manage' }) };
      }, getDeviceName);
      const [, , act] = tools.map((t) => (args: any) => t.handler(args, undefined));
      const result = await act({ operation: 'end_session', params: { id: 'other' }, machine: 'device-2' });
      expect(result.isError).toBe(true);
      expect((result.content[0] as any).text).toContain('laptop has not granted this device');
      expect((result.content[0] as any).text).toContain('manage');
      expect((result.content[0] as any).text).toContain('Settings → Devices');
    });
  });

  it('formats member_offline errors with device name', async () => {
    await withServer(async (_app) => {
      const getDeviceName = (id: string) => id === 'device-3' ? 'phone' : null;
      const tools = controlTools('caller', async () => {
        return { statusCode: 409, body: JSON.stringify({ error: 'member_offline' }) };
      }, getDeviceName);
      const [, read] = tools.map((t) => (args: any) => t.handler(args, undefined));
      const result = await read({ operation: 'list_sessions', machine: 'device-3' });
      expect(result.isError).toBe(true);
      expect((result.content[0] as any).text).toEqual('phone is offline');
    });
  });

  it('formats unknown_device errors', async () => {
    await withServer(async (_app) => {
      const getDeviceName = (id: string) => id === 'device-4' ? 'desktop' : null;
      const tools = controlTools('caller', async () => {
        return { statusCode: 404, body: JSON.stringify({ error: 'unknown_device' }) };
      }, getDeviceName);
      const [, read] = tools.map((t) => (args: any) => t.handler(args, undefined));
      const result = await read({ operation: 'list_sessions', machine: 'nobody' });
      expect(result.isError).toBe(true);
      expect((result.content[0] as any).text).toEqual('No device in the group has id nobody');
    });
  });
});

async function withServer(run: (app: Awaited<ReturnType<typeof buildServer>>) => Promise<void>) {
  const claudeDir = makeTmpDir('control');
  mkdirSync(join(claudeDir, 'projects'), { recursive: true });
  mkdirSync(join(claudeDir, 'sessions'), { recursive: true });
  const app = await buildServer({ claudeDir, dbPath: join(claudeDir, 'index.db'), queryFn: (() => {}) as any, apiToken: 't0ken' });
  try {
    await run(app);
  } finally {
    await app.close();
  }
}

describe('the control tools against the server', () => {
  it('act changes Orbital and read sees it; a refused call reaches no route', async () => {
    await withServer(async (app) => {
      const calls: string[] = [];
      const tools = controlTools('caller', async (r) => {
        calls.push(`${r.method} ${r.url}`);
        const res = await app.inject(remoteInjectOptions(r, 't0ken'));
        return { statusCode: res.statusCode, body: res.body };
      });
      const [, read, act] = tools.map((t) => (args: any) => t.handler(args, undefined));
      const made = await act({ operation: 'create_tag', params: { name: 'ops', hue: 120 } });
      expect(made.isError).toBeUndefined();
      const listed = await read({ operation: 'list_tags' });
      expect(JSON.parse((listed.content[0] as any).text).tags.map((t: any) => t.name)).toContain('ops');
      const refused = await act({ operation: 'end_session', params: { id: 'caller' } });
      expect(refused.isError).toBe(true);
      const missing = await act({ operation: 'end_session', params: { id: 'nobody' } });
      expect((missing.content[0] as any).text).toMatch(/^HTTP 404/);
      expect(calls).toEqual(['POST /api/tags', 'GET /api/tags', 'POST /api/sessions/nobody/end']);
    });
  });
});

describe('the operation catalog', () => {
  // A session in bypass mode must not hand itself the user's browser, nor the phone's relay.
  it('keeps the settings that reach past this Mac for the user', () => {
    const settings = (params: Record<string, unknown>) => controlRequest('caller', 'update_settings', params, 'act');
    for (const key of ['browser_bridge_enabled', 'remote_enabled', 'remote_relay_secret', 'claude_executable_path', 'default_profile_codex']) {
      expect(settings({ map_theme: 'desk', [key]: 'true' }).ok, key).toBe(false);
    }
    expect(settings({ map_theme: 'desk', default_claude_dir: '2' }).ok).toBe(true);
  });

  it('names every operation once', () => {
    const names = CONTROL_OPERATIONS.map((o) => o.name);
    expect(new Set(names).size).toBe(names.length);
  });

  /** A renamed or removed route would otherwise leave an operation that only ever answers 404. */
  it('points every operation at a route the server registers', async () => {
    await withServer(async (app) => {
      const missing = CONTROL_OPERATIONS.filter((o) => !app.hasRoute({ method: o.method, url: o.path }));
      expect(missing.map((o) => `${o.method} ${o.path}`)).toEqual([]);
    });
  });
});
