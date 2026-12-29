import { afterEach, describe, expect, it, vi } from 'vitest';
import { CodexReader } from '../../src/providers/codex/history.js';
import { codexEnv, connect, findCodex, greet, type AppServer, type StartAppServer } from '../../src/providers/codex/process.js';
import { DisconnectedError, RpcClient, RpcError, lineSplitter } from '../../src/providers/codex/rpc.js';

afterEach(() => { vi.useRealTimers(); });

describe('lines from Codex', () => {
  it('end at a newline alone, wherever the chunks do', () => {
    const lines: string[] = [];
    const push = lineSplitter((line) => lines.push(line));
    const bytes = Buffer.from('{"a":"x\u2028y ž"}\n{"b":1}\n{"c"');
    for (const byte of bytes) push(Buffer.from([byte]));
    expect(lines).toEqual(['{"a":"x\u2028y ž"}', '{"b":1}']);
  });
});

describe('RpcClient', () => {
  const client = (request = vi.fn((): Promise<unknown> | null => null)) => {
    const written: any[] = [];
    const heard = vi.fn();
    return { written, heard, rpc: new RpcClient((line) => written.push(JSON.parse(line)), { notification: heard, request }) };
  };

  it('refuses a request nobody answers, so Codex does not wait', () => {
    const { rpc, written } = client();
    rpc.line('{"id":"x","method":"new/thing","params":{}}');
    expect(written).toMatchObject([{ id: 'x', error: { code: -32601 } }]);
  });

  it('ends the process whose message could not be dealt with, and says why to whoever waits', async () => {
    const { servers, start } = counted();
    const { rpc } = connect(start, { notification: () => { throw new Error('disk full'); }, request: () => null });
    const waiting = rpc.call('initialize', {});
    rpc.line('{"method":"x"}');
    await expect(waiting).rejects.toThrow('disk full');
    expect(servers[0].ended).toBe(true);
  });

  it('goes on after a line that is no message', async () => {
    const { rpc } = client();
    const answer = rpc.call('a', {});
    for (const line of ['warning: x', '[]', 'null', '{"id":99,"result":1}', '{"id":1,"result":2}']) rpc.line(line);
    await expect(answer).resolves.toBe(2);
  });

  it('tells a refusal from a process that is gone', async () => {
    const { rpc, written } = client(vi.fn(() => new Promise((resolve) => { setTimeout(resolve, 1); })));
    const [refused, cut] = [rpc.call('a', {}), rpc.call('b', {})];
    rpc.line('{"id":1,"error":{"code":-1,"message":"no"}}');
    await expect(refused).rejects.toBeInstanceOf(RpcError);
    rpc.line('{"id":7,"method":"ask"}');
    rpc.disconnect('ended');
    await expect(cut).rejects.toBeInstanceOf(DisconnectedError);
    await expect(rpc.call('c', {})).rejects.toBeInstanceOf(DisconnectedError);
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    expect(written.some(({ id }) => id === 7)).toBe(false);
  });
});

describe('the codex to run', () => {
  const there = (...paths: string[]) => (path: string) => paths.includes(path);

  it('is the first on the PATH, or the one the user named and no other', () => {
    const isExecutable = there('/b/codex', '/c/codex', '/mine');
    const found = (override?: string) => findCodex({ override, pathVar: '/a:/b:/c', home: '/h', isExecutable });
    expect(found()).toBe('/b/codex');
    expect(found(' /mine ')).toBe('/mine');
    expect(found('/gone')).toBeNull();
    expect(findCodex({ pathVar: undefined, home: '/h', isExecutable: there() })).toBeNull();
  });

  it('gets nothing of Orbital’s environment, and none of Claude’s keys', () => {
    const kept = { PATH: '/a', OPENAI_API_KEY: 'theirs' };
    expect(codexEnv({
      ...kept, ORBITAL_API_TOKEN: 'x', ORBITAL_DATA_DIR: 'y', ORBITAL_USE_API_KEY: '1',
      ANTHROPIC_API_KEY: 'x', ANTHROPIC_AUTH_TOKEN: 'x', CLAUDE_CODE_OAUTH_TOKEN: 'x', CLAUDE_CONFIG_DIR: '/c',
    }, '/home')).toEqual({ ...kept, CODEX_HOME: '/home' });
  });
});

/** A Codex that answers `initialize` with `version` and counts how often it was started. */
function counted(version = '0.180.0') {
  const servers: { ended: boolean; exit: () => void }[] = [];
  const start: StartAppServer = (onLine): AppServer => {
    let exit = () => {};
    const exited = new Promise<{ why: string }>((resolve) => { exit = () => resolve({ why: 'over' }); });
    const server = { ended: false, exit };
    servers.push(server);
    const end = () => {
      server.ended = true;
      exit();
    };
    return {
      exited, end, kill: end,
      write: (line) => {
        const { id, method } = JSON.parse(line);
        if (id !== undefined) queueMicrotask(() => onLine(JSON.stringify({ id, result: method === 'initialize' ? { userAgent: `x/${version}` } : 'answer' })));
      },
    };
  };
  return { servers, start };
}

describe('greeting Codex', () => {
  const greeted = (version: string) => greet(connect(counted(version).start, { notification: () => {}, request: () => null }).rpc);

  it('refuses one too old, by number and not by letters', async () => {
    await expect(greeted('0.99.9')).rejects.toThrow('0.99.9 is too old');
    await expect(greeted('0.180.0')).resolves.toBe('0.180.0');
    await expect(greeted('1.0.0')).resolves.toBe('1.0.0');
  });
});

describe('CodexReader', () => {
  const page = (reader: CodexReader) => reader.ask((rpc) => rpc.call('page', {}));

  it('is one process for many questions, ends after a rest, and starts again', async () => {
    vi.useFakeTimers();
    const { servers, start } = counted();
    const reader = new CodexReader(() => start, 1000);
    await Promise.all([page(reader), page(reader)]);
    await vi.advanceTimersByTimeAsync(900);
    await page(reader);
    await vi.advanceTimersByTimeAsync(900);
    expect(servers.map(({ ended }) => ended)).toEqual([false]);
    await vi.advanceTimersByTimeAsync(200);
    expect(servers.map(({ ended }) => ended)).toEqual([true]);
    await expect(page(reader)).resolves.toBe('answer');
    expect(servers).toHaveLength(2);
    reader.end();
  });

  it('starts another after one that died', async () => {
    const { servers, start } = counted();
    const reader = new CodexReader(() => start);
    await page(reader);
    servers[0].exit();
    await new Promise((resolve) => { setImmediate(resolve); });
    await expect(page(reader)).resolves.toBe('answer');
    expect(servers).toHaveLength(2);
    reader.end();
  });
});
