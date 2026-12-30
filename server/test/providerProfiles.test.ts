import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { CODEX_ENABLED_KEY } from '@orbital/shared/providers';
import { openDb } from '../src/db/database.js';
import { claudeDirs, sessions } from '../src/db/schema.js';
import { buildServer } from '../src/index.js';
import type { AccountState, LoginOutcome, TerminalSession } from '../src/providers/types.js';
import { DEVICE_HEADER, remoteInjectOptions } from '../src/remote/inject.js';
import { fakeDriver } from './fakeDriver.js';
import { until } from './remoteHarness.js';
import { makeTmpDir } from './tmp.js';

/** The profiles of a provider beside Claude: made when it is switched on, logged in by its driver, each with its plan. */

const NOBODY: AccountState = { loggedIn: false, needed: true, email: null, plan: null, organization: null };
const RESET = '2030-01-01T00:00:00.000Z';

let app: FastifyInstance;
let dir: string;
let home: string;
let work: string;
let off: boolean;
let accounts: Map<number, AccountState>;
let logins: { claudeDirId?: number; elsewhere?: boolean; end: (outcome: LoginOutcome) => void }[];
/** What people have in the provider's own programs, by the directory it is in. */
let terminals: Map<string, TerminalSession[]>;
let heard: ((ids: string[]) => void)[];
let other: ReturnType<typeof fakeDriver>;
const pathOf = (id?: number) => openDb(join(dir, 'index.db')).select().from(claudeDirs).all().find((d) => d.id === id)!.path;

function driver() {
  const read = async (id?: number) => accounts.get(id!) ?? NOBODY;
  return Object.assign(fakeDriver('other'), {
    off: () => (off ? 'Other is switched off.' : null),
    defaultProfilePath: () => home,
    terminalSessions: {
      list: async ({ claudeDirId, ids }: { claudeDirId?: number; ids?: string[] } = {}) =>
        (terminals.get(pathOf(claudeDirId)) ?? []).filter((s) => !ids || ids.includes(s.providerSessionId)),
      stillOpen: async ({ ids }: { ids: string[] }) => new Map(ids.map((id) => [id, { state: 'open' as const, written: null }])),
      watch: (_id: number | undefined, onChange: (ids: string[]) => void) => { heard.push(onChange); return () => { heard = heard.filter((h) => h !== onChange); }; },
    },
    account: {
      read,
      login: async (how: { claudeDirId?: number; elsewhere?: boolean } = {}) => {
        let end: (outcome: LoginOutcome) => void = () => {};
        const done = new Promise<LoginOutcome>((resolve) => { end = resolve; });
        logins.push({ ...how, end });
        return { url: 'https://login.example/', code: how.elsewhere ? 'ABCD-1234' : null, done, cancel: () => end({ ok: false, error: 'Cancelled.' }) };
      },
      logout: async (id?: number) => { accounts.delete(id!); },
      limits: async (id?: number) => ((await read(id)).loggedIn
        ? { tracked: true, plan: 'Plus', windows: [{ kind: 'five_hour', label: '5-hour window', percent: 100, resetsAt: RESET, severity: 'critical' as const }] }
        : { tracked: false, plan: null, windows: [] }),
    },
  });
}

const start = async () => {
  other = driver();
  app = await buildServer({ claudeDir: dir, dbPath: join(dir, 'index.db'), apiToken: 't0ken', drivers: [other] });
};

beforeEach(() => {
  dir = makeTmpDir('profiles');
  home = makeTmpDir('profiles-home');
  work = makeTmpDir('profiles-work');
  mkdirSync(join(dir, 'projects'), { recursive: true });
  off = false;
  accounts = new Map();
  logins = [];
  terminals = new Map();
  heard = [];
});
afterEach(() => app.close());

const call = async (method: string, url: string, payload?: unknown, device?: string) => {
  const options = remoteInjectOptions({ method, url, payload }, 't0ken');
  const res = await app.inject({ ...options, headers: { ...options.headers, ...(device ? { [DEVICE_HEADER]: device } : {}) } });
  return { status: res.statusCode, body: res.body === '' ? null : res.json() };
};
const theirs = async () => (await call('GET', '/api/claude-dirs')).body.claudeDirs.filter((d: { provider: string }) => d.provider === 'other');
const loginOf = async (id: number) => (await call('GET', `/api/claude-dirs/${id}/login`)).body;
const limitsOf = async (id: number) => (await call('GET', '/api/limits')).body.dirs.find((d: { id: number }) => d.id === id);

it('makes the default profile when the provider is switched on, for the sessions there were already too', async () => {
  const old = openDb(join(dir, 'index.db'));
  old.insert(sessions).values({ id: 'before', projectDir: '', cwd: work, source: 'web', provider: 'other', claudeDirId: 0, lastAt: 1 }).run();
  old.$client.close();
  off = true;
  await start();
  expect(await theirs()).toEqual([]);
  off = false;
  await call('PATCH', '/api/settings', { [CODEX_ENABLED_KEY]: 'true' });
  const [profile, ...more] = await theirs();
  expect(more).toEqual([]);
  expect(profile).toMatchObject({ path: home, isDefault: true, exists: true, account: null });
  expect((await call('GET', '/api/sessions/before')).body.session.claudeDirId).toBe(profile.id);
  // Switched off, neither it nor its plan is anywhere, and it is the same one after.
  off = true;
  await call('PATCH', '/api/settings', { [CODEX_ENABLED_KEY]: 'false' });
  expect(await theirs()).toEqual([]);
  expect(await limitsOf(profile.id)).toBeUndefined();
  expect((await call('GET', `/api/claude-dirs/${profile.id}/login`)).status).toBe(404);
  off = false;
  await call('PATCH', '/api/settings', { [CODEX_ENABLED_KEY]: 'true' });
  expect((await theirs()).map((d: { id: number }) => d.id)).toEqual([profile.id]);
});

it('starts a session in the profile it was asked for, else in the provider\'s default, and never in one of another provider', async () => {
  await start();
  const [first] = await theirs();
  const second = (await call('POST', '/api/claude-dirs', { name: 'Work', path: makeTmpDir('profiles-second'), provider: 'other' })).body.claudeDir;
  expect(second).toMatchObject({ provider: 'other', isDefault: false });
  const launch = async (more: object) => {
    const { body } = await call('POST', '/api/sessions', { cwd: work, prompt: 'x', provider: 'other', ...more });
    return (await call('GET', `/api/sessions/${body.sessionId}`)).body.session.claudeDirId;
  };
  expect(await launch({})).toBe(first.id);
  expect(await launch({ claudeDirId: second.id })).toBe(second.id);
  expect(await launch({ profile: 'Work' })).toBe(second.id);
  // Claude's.
  expect(await launch({ claudeDirId: 1 })).toBe(first.id);
  expect(other.starts.map((s) => s.claudeDirId)).toEqual([first.id, second.id, second.id, first.id]);

  for (const patch of [{ default_profile_other: '1' }, { default_claude_dir: String(second.id) }, { default_profile_other: '99' }]) {
    expect((await call('PATCH', '/api/settings', patch)).body.error).toBe('unknown_claude_dir');
  }
  expect((await call('PATCH', '/api/settings', { default_profile_other: String(second.id) })).status).toBe(200);
  expect((await theirs()).map((d: { isDefault: boolean }) => d.isDefault)).toEqual([false, true]);
  expect(await launch({})).toBe(second.id);
  const defaults = (await call('GET', '/api/sessions/defaults')).body;
  expect(defaults).toMatchObject({ defaultClaudeDir: 1, lastClaudeDir: null, defaultProfiles: { claude: 1, other: second.id }, lastProfiles: { other: second.id } });

  expect((await call('DELETE', `/api/claude-dirs/${second.id}`)).status).toBe(204);
  expect(await launch({})).toBe(first.id);
  expect((await call('DELETE', `/api/claude-dirs/${first.id}`)).body.error).toBe('last_directory');
  expect((await call('POST', '/api/claude-dirs', { name: 'x', path: work, provider: 'nobody' })).body.error).toBe('invalid_provider');
});

it('logs a profile in through its driver, and goes on with what waited for it', async () => {
  await start();
  const [{ id }] = await theirs();
  const { sessionId } = (await call('POST', '/api/sessions', { cwd: work, prompt: 'x', provider: 'other' })).body;
  await other.hosts[0].emit({ type: 'loginLost', kind: 'claude', text: 'Log in.' });
  await other.hosts[0].emit({ type: 'turnEnded', error: 'authentication_failed', loginLost: true });

  const sent = other.sent.length;
  const begun = await call('POST', `/api/claude-dirs/${id}/login`, { kind: 'claude' });
  expect(begun.body).toMatchObject({ provider: 'other', account: { read: true, loggedIn: false }, runs: { claude: { state: 'running', step: 'browser' } } });
  await until(async () => (await loginOf(id)).runs.claude.url !== null);
  expect((await loginOf(id)).runs.claude).toMatchObject({ url: 'https://login.example/', userCode: null, waiting: [{ sessionId }] });
  accounts.set(id, { ...NOBODY, loggedIn: true, email: 'Someone@example.com', plan: 'Plus' });
  logins[0].end({ ok: true, account: accounts.get(id)! });
  await until(() => other.sent.length === sent + 1);
  expect((await loginOf(id)).runs.claude).toMatchObject({ state: 'succeeded', account: 'Someone@example.com' });
  expect((await theirs())[0].account).toBe('Someone@example.com');

  // Another account over it, called off: the one there was stays.
  await call('POST', `/api/claude-dirs/${id}/login`, { kind: 'claude' });
  await call('DELETE', `/api/claude-dirs/${id}/login/claude`);
  await until(async () => (await loginOf(id)).runs.claude.state === 'failed');
  // And one that fails is not taken for the one there was either.
  await call('POST', `/api/claude-dirs/${id}/login`, { kind: 'claude' });
  await until(() => logins.length === 3);
  logins[2].end({ ok: false, error: 'It expired.' });
  await until(async () => (await loginOf(id)).runs.claude.state === 'failed');
  expect(await loginOf(id)).toMatchObject({ account: { loggedIn: true }, runs: { claude: { message: 'It expired.' } } });

  expect((await call('POST', `/api/claude-dirs/${id}/logout`)).body.account).toMatchObject({ read: true, loggedIn: false });
  expect((await call('POST', '/api/claude-dirs/1/logout')).status).toBe(422);
});

it('logs in with a code from another device, which may not say where the profile is kept', async () => {
  await start();
  const [{ id }] = await theirs();
  await call('POST', `/api/claude-dirs/${id}/login`, { kind: 'claude' }, 'phone-1');
  await until(async () => (await loginOf(id)).runs.claude.userCode !== null);
  expect((await loginOf(id)).runs.claude).toMatchObject({ step: 'code', manualOnly: true, url: null, manualUrl: 'https://login.example/', userCode: 'ABCD-1234' });
  expect(logins[0]).toMatchObject({ claudeDirId: id, elsewhere: true });
  expect((await call('POST', `/api/claude-dirs/${id}/login/code`, { kind: 'claude', code: 'abc' })).body.error).toBe('no_code');
  expect((await call('POST', `/api/claude-dirs/${id}/login`, { kind: 'design' })).body.error).toBe('bad_kind');
  expect((await call('PATCH', `/api/claude-dirs/${id}`, { path: work }, 'phone-1')).status).toBe(403);
  expect((await call('POST', '/api/claude-dirs', { name: 'x', path: work, provider: 'other' }, 'phone-1')).status).toBe(403);
  expect((await call('PATCH', `/api/claude-dirs/${id}`, { name: 'Mine' }, 'phone-1')).status).toBe(200);
});

it('reads the plan of each profile, and a session that ran into it waits for its reset', async () => {
  await start();
  const [{ id }] = await theirs();
  accounts.set(id, { ...NOBODY, loggedIn: true, email: 'me@example.com', plan: 'Plus' });
  await call('POST', '/api/limits/refresh');
  await until(async () => (await limitsOf(id)).tracked && (await limitsOf(id)).readAt !== null);
  expect(await limitsOf(id)).toMatchObject({ provider: 'other', account: 'me@example.com', accountId: 'other:me@example.com', plan: 'Plus', windows: [{ percent: 100 }] });
  const { sessionId } = (await call('POST', '/api/sessions', { cwd: work, prompt: 'x', provider: 'other' })).body;
  await other.hosts[0].emit({ type: 'limit', rejected: { resetsAt: null, rateLimitType: 'five_hour' }, usage: null });
  await other.hosts[0].emit({ type: 'turnEnded', error: 'rate_limit', loginLost: false });
  await until(async () => (await limitsOf(id)).waits.length === 1);
  expect((await limitsOf(id)).waits[0]).toMatchObject({ sessionId, resetsAt: RESET });
  // Another goes on after the provider was switched off, and runs into it then.
  const second = (await call('POST', '/api/sessions', { cwd: work, prompt: 'x', provider: 'other' })).body.sessionId;
  off = true;
  await call('PATCH', '/api/settings', { [CODEX_ENABLED_KEY]: 'false' });
  await other.hosts[1].emit({ type: 'limit', rejected: { resetsAt: null, rateLimitType: 'five_hour' }, usage: null });
  await other.hosts[1].emit({ type: 'turnEnded', error: 'rate_limit', loginLost: false });
  off = false;
  await call('PATCH', '/api/settings', { [CODEX_ENABLED_KEY]: 'true' });
  await until(async () => (await limitsOf(id)).waits.length === 2);
  expect((await limitsOf(id)).waits.find((w: { sessionId: string }) => w.sessionId === second)).toMatchObject({ resetsAt: RESET });
});

it('leaves a profile of Claude on the same path to Claude', async () => {
  home = join(dir, 'theirs');
  mkdirSync(home);
  const old = openDb(join(dir, 'index.db'));
  old.insert(claudeDirs).values({ id: 7, name: 'Odd', path: home, createdAt: 1 }).run();
  old.$client.close();
  await start();
  expect(await theirs()).toEqual([]);
  const { sessionId } = (await call('POST', '/api/sessions', { cwd: work, prompt: 'x', provider: 'other' })).body;
  expect((await call('GET', '/api/sessions')).body.sessions.map((s: { id: string }) => s.id)).toEqual([sessionId]);
});

const terminalSession = (id: string, more: Partial<TerminalSession> = {}): TerminalSession => ({
  providerSessionId: id, name: null, firstPrompt: 'Fix the footer', cwd: work, model: 'm-1', headless: false,
  createdAt: '2026-01-01T10:00:00.000Z', updatedAt: '2026-01-01T11:00:00.000Z', state: 'closed', written: null, ...more,
});
const sessionOf = async (id: string) => (await call('GET', `/api/sessions/${id}`)).body.session;

it('shows the sessions of the provider\'s own programs, to read while they are open and to take over once they are closed', async () => {
  const [open, script] = [terminalSession('open', { state: 'working' }), terminalSession('script', { headless: true, state: 'working', name: 'nightly' })];
  terminals.set(home, [open, script, terminalSession('old')]);
  await start();
  const [{ id: profile }] = await theirs();
  await until(async () => (await call('GET', '/api/sessions')).body.sessions.length === 3);
  expect(await sessionOf('open')).toMatchObject({ provider: 'other', source: 'terminal', status: 'working', title: 'Fix the footer', cwd: work, claudeDirId: profile });
  expect(await sessionOf('script')).toMatchObject({ status: 'ended', title: 'nightly' });
  expect((await call('POST', '/api/sessions/open/messages', { text: 'hello' })).status).toBe(409);
  expect((await call('POST', '/api/sessions/open/take-over')).body.error).toBe('still_open');

  open.state = 'open';
  heard[0](['open']);
  await until(async () => (await sessionOf('open')).status === 'idle');
  // Closed without a word: asked again before it is refused.
  open.state = 'closed';
  expect((await call('POST', '/api/sessions/open/take-over')).status).toBe(200);
  expect(await sessionOf('open')).toMatchObject({ source: 'web', status: 'idle' });
  expect((await call('POST', '/api/sessions/open/messages', { text: 'go on' })).status).toBe(200);
  expect(other.starts.at(-1)).toMatchObject({ providerSessionId: 'open', claudeDirId: profile });

  off = true;
  await call('PATCH', '/api/settings', { [CODEX_ENABLED_KEY]: 'false' });
  expect((await call('GET', '/api/sessions')).body.sessions).toEqual([]);
  expect(heard).toEqual([]);
});

it('knows a session of its own that is gone on with elsewhere, and finds those of a profile again where it is now', async () => {
  await start();
  const [{ id: profile }] = await theirs();
  const { sessionId } = (await call('POST', '/api/sessions', { cwd: work, prompt: 'x', provider: 'other' })).body;
  await other.hosts[0].emit({ type: 'providerSession', id: 'thread-1' });
  await other.hosts[0].emit({ type: 'turnEnded', error: null, loginLost: false });
  await call('POST', `/api/sessions/${sessionId}/end`);
  terminals.set(home, [terminalSession('thread-1', { state: 'open' })]);
  heard[0](['thread-1']);
  await until(async () => (await sessionOf(sessionId)).source === 'terminal');
  terminals.set(home, [terminalSession('thread-1')]);
  heard[0](['thread-1']);
  await until(async () => (await sessionOf(sessionId)).source === 'web');
  expect((await call('GET', '/api/sessions')).body.sessions).toHaveLength(1);

  const moved = makeTmpDir('profiles-moved');
  await call('PATCH', `/api/claude-dirs/${profile}`, { path: moved });
  expect((await call('GET', '/api/sessions')).body.sessions).toEqual([]);
  terminals.set(moved, terminals.get(home)!);
  const { body: { claudeDir } } = await call('POST', '/api/claude-dirs', { name: 'Old', path: home, provider: 'other' });
  await until(async () => (await call('GET', '/api/sessions')).body.sessions.length === 1);
  expect((await sessionOf(sessionId)).claudeDirId).toBe(claudeDir.id);
});

it('reads the conversation of a script once it is over, not with everything it writes', async () => {
  await start();
  let reads = 0;
  Object.assign(other, { history: { page: async () => { reads++; return { rows: [], before: null }; } } });
  const script = terminalSession('script', { headless: true, state: 'working' });
  terminals.set(home, [script]);
  heard[0](['script']);
  await until(async () => (await call('GET', '/api/sessions/script')).status === 200);
  for (let i = 0; i < 5; i++) {
    heard[0](['script']);
    await new Promise((resolve) => { setTimeout(resolve, 10); });
  }
  expect(reads).toBe(0);
  script.state = 'closed';
  heard[0](['script']);
  await until(() => reads === 1);
});
