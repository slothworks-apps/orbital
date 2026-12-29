import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Accounts, LOGIN_TIMEOUT_MS, planName } from '../../src/providers/codex/account.js';
import { limitWindows, usedUp } from '../../src/providers/codex/limits.js';
import type { AppServer } from '../../src/providers/codex/process.js';
import type { RpcClient } from '../../src/providers/codex/rpc.js';
import type { LoginOutcome } from '../../src/providers/types.js';

const window = (usedPercent: number, windowDurationMins: number | null, resetsAt: number | null = null) => ({ usedPercent, windowDurationMins, resetsAt });

describe('the windows of a plan', () => {
  it('have the names the rest of Orbital knows, or their length, and a limit of some models its own', () => {
    const windows = limitWindows({
      rateLimitsByLimitId: {
        spark: { limitId: 'spark', limitName: 'Spark', primary: window(1, 300), secondary: null },
        codex: { limitId: 'codex', limitName: null, primary: window(80, 300, 100), secondary: window(95, 43_200) },
      },
    });
    expect(windows.map(({ kind, label, severity }) => [kind, label, severity])).toEqual([
      ['five_hour', '5-hour window', 'warning'], ['30-day window', '30-day window', 'critical'],
      ['5-hour window · Spark', '5-hour window · Spark', 'normal'],
    ]);
    expect(windows[0].resetsAt).toBe('1970-01-01T00:01:40.000Z');
    expect(limitWindows({ rateLimits: { limitId: 'codex', primary: window(5, 10_080), secondary: null }, rateLimitsByLimitId: null }))
      .toMatchObject([{ kind: 'seven_day' }]);
    expect(limitWindows(null)).toEqual([]);
  });

  it('stop a turn until the last of the used up ones is over, one that began anew not counted', () => {
    const windows = limitWindows({ rateLimits: { primary: window(100, 300, 2000), secondary: window(100, 10_080, 9000) } });
    expect(usedUp(windows, 1_000_000)).toEqual({ rateLimitType: 'seven_day', resetsAt: 9_000_000 });
    expect(usedUp(windows, 9_000_000)).toBeNull();
    expect(usedUp(limitWindows({ rateLimits: { primary: window(99, 300, 2000) } }), 0)).toBeNull();
  });
});

describe('the name of a plan', () => {
  it('is a person’s word for it, and nothing for one nobody knows', () => {
    expect(['plus', 'prolite', 'enterprise_cbp_automation', 'some_new_plan', 'unknown', null].map(planName))
      .toEqual(['ChatGPT Plus', 'ChatGPT Pro Lite', 'ChatGPT Enterprise', 'ChatGPT Some New Plan', null, null]);
  });
});

/** What cannot be recorded of a login: how it ends when nobody ends it. */
describe('a login', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
  afterEach(() => { vi.useRealTimers(); });

  const settled = () => new Promise((resolve) => { setImmediate(resolve); });

  function logins(answer: object = { loginId: 'one', authUrl: 'https://auth.example.com/page' }) {
    const servers: { say: (message: object) => void; ended: boolean; die: () => void }[] = [];
    const changed = vi.fn();
    const accounts = new Accounts({
      ask: () => Promise.reject(new Error('not asked here')), changed, homeOf: (id) => (id === 2 ? '/other' : '/home'),
      appServer: () => (onLine): AppServer => {
        let die = () => {};
        const exited = new Promise<{ why: string }>((resolve) => { die = () => resolve({ why: 'Codex ended' }); });
        const server = { say: (message: object) => onLine(JSON.stringify(message)), ended: false, die: () => die() };
        servers.push(server);
        const answers: Record<string, object> = {
          initialize: { userAgent: 'x/0.180.0' }, 'account/login/start': answer,
          'account/read': { account: { type: 'chatgpt', email: null, planType: 'plus' }, requiresOpenaiAuth: true },
        };
        return {
          exited, kill: () => {}, end: () => { server.ended = true; },
          write: (line) => {
            const { id, method } = JSON.parse(line);
            if (answers[method]) queueMicrotask(() => server.say({ id, result: answers[method] }));
          },
        };
      },
    });
    return { accounts, servers, changed };
  }

  it('gives way to the next one in the same Codex directory, and to none in another', async () => {
    const { accounts, servers } = logins();
    const first = await accounts.login({ claudeDirId: 1 });
    const other = await accounts.login({ claudeDirId: 2 });
    const second = await accounts.login();
    expect(await first.done).toMatchObject({ ok: false });
    await settled();
    expect(servers.map(({ ended }) => ended)).toEqual([true, false, false]);
    accounts.dispose();
    expect(await Promise.all([other.done, second.done])).toMatchObject([{ ok: false }, { ok: false }]);
  });

  it('nobody finishes is given up, and its process with it', async () => {
    const { accounts, servers, changed } = logins();
    const { done } = await accounts.login();
    vi.advanceTimersByTime(LOGIN_TIMEOUT_MS);
    expect(await done).toEqual<LoginOutcome>({ ok: false, error: 'The login timed out. Try again.' });
    await settled();
    expect(servers[0].ended).toBe(true);
    expect(changed).not.toHaveBeenCalled();
  });

  it('is done by its own end alone, and says whose account it is', async () => {
    const { accounts, servers, changed } = logins();
    const { done } = await accounts.login();
    const over = vi.fn();
    void done.then(over);
    servers[0].say({ method: 'account/login/completed', params: { loginId: 'another', success: true } });
    await settled();
    expect(over).not.toHaveBeenCalled();
    servers[0].say({ method: 'account/login/completed', params: { loginId: 'one', success: true } });
    expect(await done).toMatchObject({ ok: true, account: { plan: 'ChatGPT Plus' } });
    expect(changed).toHaveBeenCalledOnce();
  });

  it('answers with no address that is not a page', async () => {
    const { accounts, servers } = logins({ loginId: 'one', authUrl: 'file:///etc/passwd' });
    await expect(accounts.login()).rejects.toThrow('no page');
    await settled();
    expect(servers[0].ended).toBe(true);
  });
});

it('asks for the limits again when the account was logged out meanwhile, and only then', async () => {
  let loggedIn = true;
  let refuse = (_: Error) => {};
  const answers: Record<string, () => unknown> = {
    'account/read': () => ({ account: loggedIn ? { type: 'chatgpt', planType: 'plus' } : null, requiresOpenaiAuth: true }),
    'account/rateLimits/read': () => new Promise((_, reject) => { refuse = reject; }),
    'account/logout': () => { loggedIn = false; return {}; },
  };
  const rpc = { call: async (method: string) => answers[method]() } as unknown as RpcClient;
  const accounts = new Accounts({ ask: (_id, question) => question(rpc), appServer: () => { throw new Error('not started here'); }, homeOf: () => '/home', changed: () => {} });
  const failing = accounts.limits();
  const asked = () => new Promise((resolve) => { setImmediate(resolve); });
  await asked();
  refuse(new Error('no network'));
  await expect(failing).rejects.toThrow('no network');
  const during = accounts.limits();
  await asked();
  await accounts.logout();
  refuse(new Error('revoked'));
  expect(await during).toMatchObject({ tracked: false, windows: [] });
});
