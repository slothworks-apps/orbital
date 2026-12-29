import { mkdirSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb } from '../src/db/database.js';
import { sessions } from '../src/db/schema.js';
import { buildServer } from '../src/index.js';
import { isAllowed } from '../src/remote/allowlist.js';
import { orbitalTools } from '../src/runner/orbitalTools.js';
import { tool, type SessionTools, type ToolCall } from '../src/providers/tools.js';
import { TOOL_SERVER_PATH, type IssuedToolServer } from '../src/providers/toolServer.js';
import { everyTool } from './everyTool.js';
import { fakeDriver } from './fakeDriver.js';
import orbitalToolsFixture from './fixtures/orbital-tools.json' with { type: 'json' };
import { makeTmpDir } from './tmp.js';

const API_TOKEN = 'the-api-token';

let app: Awaited<ReturnType<typeof buildServer>>;
let acme: ReturnType<typeof fakeDriver>;
let clients: Client[];

/** Two sessions of a provider that takes its tools over HTTP, both running, on a real port. */
beforeEach(async () => {
  const dir = makeTmpDir('tool-server');
  mkdirSync(join(dir, 'projects'));
  const dbPath = join(dir, 'index.db');
  const db = openDb(dbPath);
  db.insert(sessions).values(['one', 'two'].map((id) => ({
    id, provider: 'acme', projectDir: 'p', cwd: dir, title: id, lastAt: Date.now(), source: 'web' as const, permissionMode: 'look',
  }))).run();
  db.$client.close();
  acme = fakeDriver('acme');
  clients = [];
  app = await buildServer({ claudeDir: dir, dbPath, drivers: [acme], apiToken: API_TOKEN });
  await app.listen({ host: '127.0.0.1', port: 0 });
  for (const id of ['one', 'two']) await api(`/api/sessions/${id}/messages`, { text: 'go on' });
});

afterEach(async () => {
  await Promise.all(clients.map((c) => c.close()));
  await app.close();
});

const origin = () => `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

function api(path: string, payload: unknown) {
  return fetch(origin() + path, {
    method: 'POST',
    headers: { authorization: `Bearer ${API_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

const issue = (run: number, tools: SessionTools) => acme.starts[run].issueToolServer!(tools);

const named = (name: string, handler: (args: any, call?: ToolCall) => Promise<string> = async () => name): SessionTools => ({
  tools: [tool(name, '', {}, async (args, call) => ({ content: [{ type: 'text', text: await handler(args, call) }] }), { asks: true })],
});

async function connect({ url, token }: Pick<IssuedToolServer, 'url' | 'token'>) {
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  }));
  clients.push(client);
  return client;
}

const HELLO = {
  jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } },
};

/** The first request of a client, with whatever a test puts in its headers: `fetch` would not send a Host. */
function hello(headers: Record<string, string>, body = JSON.stringify(HELLO)): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(origin() + TOOL_SERVER_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    }, (res) => { resolve(res.statusCode!); res.destroy(); });
    req.on('error', reject);
    req.end(body);
  });
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

describe('what a tool token opens', () => {
  it('only the tools it was issued for, by the names and inputs Claude has them under', async () => {
    const given = orbitalTools('one', everyTool('one'));
    const one = await connect(issue(0, given));
    const two = await connect(issue(1, named('theirs')));

    const { tools } = await one.listTools();
    const inputs = (list: any[]) => list.map(({ name, inputSchema }) => ({ name, inputSchema }));
    const withoutWords = JSON.parse(JSON.stringify(tools, (key, value) => (key === 'description' && typeof value === 'string' ? undefined : value)));
    expect(inputs(withoutWords)).toEqual(inputs(orbitalToolsFixture.tools));
    expect(one.getInstructions()).toBe(given.instructions);

    expect((await two.listTools()).tools.map((t) => t.name)).toEqual(['theirs']);
  });

  it('nothing of the API, whose token opens no tools', async () => {
    const { token } = issue(0, named('mine'));
    expect(await hello(bearer(token))).toBe(200);
    expect(await hello(bearer(API_TOKEN))).toBe(401);
    expect(await hello({ cookie: `orbital_token=${API_TOKEN}` })).toBe(401);
    expect(await hello({})).toBe(401);
    for (const path of ['/api/sessions', '/ws', '/ws/terminal/x']) {
      expect((await fetch(origin() + path, { headers: bearer(token) })).status, path).toBe(401);
      expect((await fetch(origin() + path, { headers: { cookie: `orbital_token=${token}` } })).status, path).toBe(401);
    }
  });

  it('not another session\'s client, even with its id', async () => {
    const mine = issue(0, named('mine'));
    const client = await connect(mine);
    const { sessionId } = client.transport as StreamableHTTPClientTransport;
    const list = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(await hello({ ...bearer(mine.token), 'mcp-session-id': sessionId! }, list)).toBe(200);
    expect(await hello({ ...bearer(issue(1, named('theirs')).token), 'mcp-session-id': sessionId! }, list)).toBe(404);
  });

  it('nothing to a page, a foreign host or an oversized body', async () => {
    const { token } = issue(0, named('mine'));
    expect(await hello({ ...bearer(token), origin: 'http://evil.example' })).toBe(403);
    expect(await hello({ ...bearer(token), host: 'evil.example' })).toBe(403);
    // In-process: over a socket the refusal can cut the client off mid-write.
    const oversized = await app.inject({
      method: 'POST', url: TOOL_SERVER_PATH, headers: bearer(token), payload: { ...HELLO, padding: 'x'.repeat(2 * 1024 * 1024) },
    });
    expect(oversized.statusCode).toBe(413);
  });

  it('nothing from a phone', () => {
    for (const method of ['GET', 'POST', 'DELETE']) expect(isAllowed(method, TOOL_SERVER_PATH)).toBe(false);
  });
});

describe('how long a tool token lives', () => {
  it.each([
    ['the session is ended', () => api('/api/sessions/one/end', {})],
    ['its process is gone', async () => { await acme.hosts[0].emit({ type: 'exited' } as any); }],
  ])('until %s, and a call still running is aborted', async (_when, over) => {
    let signal: AbortSignal | undefined;
    const issued = issue(0, named('wait', (_args, call) => { signal = call!.signal; return new Promise(() => {}); }));
    const other = issue(1, named('theirs'));
    const client = await connect(issued);
    client.callTool({ name: 'wait' }).catch(() => {});
    await vi.waitFor(() => expect(signal).toBeDefined());

    await over();
    await vi.waitFor(() => expect(signal!.aborted).toBe(true));
    expect(await hello(bearer(issued.token))).toBe(401);
    expect(await hello(bearer(other.token))).toBe(200);
    expect(() => issue(0, named('late'))).toThrow();
  });
});

describe('a call that waits for the user', () => {
  /** A tool that answers only when the test lets it. */
  function waiting() {
    let answer!: (text: string) => void;
    const calls: ToolCall[] = [];
    const tools = named('wait', (_args, call) => { calls.push(call!); return new Promise((resolve) => { answer = resolve; }); });
    return { tools, calls, answer: (text: string) => answer(text) };
  }

  it('has its headers at once, and its answer whenever it comes', async () => {
    const { tools, calls, answer } = waiting();
    const issued = issue(0, tools);
    const client = await connect(issued);
    const { sessionId } = client.transport as StreamableHTTPClientTransport;
    const response = await fetch(issued.url, {
      method: 'POST',
      headers: {
        ...bearer(issued.token), 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-session-id': sessionId!,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'wait', arguments: {} } }),
    });
    expect(response.status).toBe(200);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    answer('at last');
    expect(await response.text()).toContain('at last');
    expect(calls[0].signal!.aborted).toBe(false);
  });

  it('is aborted when the client cancels it, and when the client goes away', async () => {
    const { tools, calls } = waiting();
    const issued = issue(0, tools);
    const client = await connect(issued);
    const cancel = new AbortController();
    client.callTool({ name: 'wait' }, undefined, { signal: cancel.signal }).catch(() => {});
    client.callTool({ name: 'wait' }).catch(() => {});
    await vi.waitFor(() => expect(calls).toHaveLength(2));

    cancel.abort();
    await vi.waitFor(() => expect(calls[0].signal!.aborted).toBe(true));
    expect(calls[1].signal!.aborted).toBe(false);
    await client.close();
    await vi.waitFor(() => expect(calls[1].signal!.aborted).toBe(true));
  });

  it('does not hold the server open', async () => {
    const { tools, calls } = waiting();
    const client = await connect(issue(0, tools));
    client.callTool({ name: 'wait' }).catch(() => {});
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    await app.close();
    expect(calls[0].signal!.aborted).toBe(true);
  });

  it('knows whose it is where the driver can tell, and is a subagent\'s where nobody can', async () => {
    const seen: { id: string; subagent: boolean }[] = [];
    const calls: ToolCall[] = [];
    const guarded = named('guarded', async (_args, call) => { calls.push(call!); return 'ran'; });
    guarded.tools[0].beforeCall = ({ id, subagent }) => { seen.push({ id, subagent }); return subagent ? 'Not for a subagent.' : null; };
    const client = await connect(acme.starts[0].issueToolServer!(guarded, {
      identify: ({ meta }) => (meta?.who === undefined ? undefined : { id: 'item_1', subagent: meta.who === 'sub' }),
    }));
    const call = (_meta: Record<string, unknown>) => client.callTool({ name: 'guarded', _meta });
    expect(await call({ who: 'main' })).toMatchObject({ content: [{ text: 'ran' }] });
    const refused = { isError: true, content: [{ text: 'Not for a subagent.' }] };
    expect(await call({ who: 'sub' })).toMatchObject(refused);
    expect(await call({})).toMatchObject(refused);
    expect(calls.map(({ id }) => id)).toEqual(['item_1']);
    expect(seen.map(({ subagent }) => subagent)).toEqual([false, true, true]);
  });
});
