import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { withDefaults } from '@orbital/shared/standing';
import { registerStandingRoutes } from '../src/api/standing.js';
import { openDb } from '../src/db/database.js';
import { sessions, settings } from '../src/db/schema.js';
import type { Hub } from '../src/api/hub.js';
import { buildServer } from '../src/index.js';
import { claudeSessionTools } from '../src/providers/claude/sessionTools.js';
import { mergeSessionTools } from '../src/providers/tools.js';
import { orbitalTools } from '../src/runner/orbitalTools.js';
import { roundTools } from '../src/standing/tools.js';
import { StandingStore } from '../src/standing/store.js';
import { dropRoundTree, addRoundTree } from '../src/standing/trees.js';
import { GitCommands } from '../src/worktree/git.js';
import { makeTmpDir } from './tmp.js';

let app: FastifyInstance;
let hub: Hub;
let roundId: string;
let repo: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

beforeAll(async () => {
  const claudeDir = makeTmpDir('standing-routes');
  mkdirSync(join(claudeDir, 'projects'), { recursive: true });
  repo = realpathSync(makeTmpDir('standing-repo'));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 't'); git(repo, 'config', 'user.email', 't@example.com');
  writeFileSync(join(repo, 'a.txt'), 'a');
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'a');
  const dbPath = join(claudeDir, 'index.db');
  const db = openDb(dbPath);
  const store = new StandingStore(db);
  const agent = store.create(withDefaults({ name: 'A', mission: 'm', cwd: repo, claudeDirId: 1, wakes: [{ kind: 'manual' }] }), 1);
  const round = store.beginRound(agent.id, 'round', '', 1);
  store.endRound(round.id, 'nothing', 'nothing new', 2);
  roundId = agent.id;
  for (const id of ['round', 'other']) {
    db.insert(sessions).values({ id, projectDir: 'p', cwd: repo, title: id, source: 'web', lastAt: Date.now(), purpose: id === 'round' ? 'standing_round' : null }).run();
  }
  db.insert(settings).values({ key: 'standing_agents_enabled', value: 'true' }).run();
  db.$client.close();
  app = await buildServer({ claudeDir, dbPath, exposeHub: (h: Hub) => { hub = h; } });
});
afterAll(() => app.close());

const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => app.inject({ method, url, ...(payload ? { payload } : {}) });

describe('a round is kept out of sight', () => {
  it('is in no list and no count, and can be read', async () => {
    expect((await call('GET', '/api/sessions')).json().sessions.map((s: { id: string }) => s.id)).toEqual(['other']);
    expect((await call('GET', '/api/sessions/count')).json()).toEqual({ total: 1 });
    expect((await call('GET', '/api/projects')).json().projects).toHaveLength(1);
    expect((await call('GET', '/api/sessions/round/messages')).statusCode).toBe(200);
  });

  it('no frame of it goes out', () => {
    const withheld = (payload: Record<string, unknown>) => hub.withholds!('sessions', payload);
    expect(withheld({ event: 'status', sessionId: 'round', status: 'working' })).toBe(true);
    expect(withheld({ event: 'upsert', session: { id: 'deleted-with-its-agent', purpose: 'standing_round' } })).toBe(true);
    expect(withheld({ event: 'status', sessionId: 'other', status: 'working' })).toBe(false);
  });

  it('takes no message, no change and no resume', async () => {
    for (const path of ['messages', 'interrupt', 'permission-mode', 'end', 'clear', 'fork']) {
      expect((await call('POST', `/api/sessions/round/${path}`, { text: 'x' })).statusCode, path).toBe(409);
    }
    expect((await call('POST', '/api/sessions', { resume: 'round', cwd: '/', prompt: 'x' })).json().error).toBe('standing_round');
  });
});

describe('the routes of standing agents', () => {
  it('make, change, read and delete one, and refuse what cannot be in words', async () => {
    const bad = await call('POST', '/api/standing', { name: 'B', mission: 'm', cwd: repo, claudeDirId: 1, wakes: [{ kind: 'every', minutes: 1 }] });
    expect([bad.statusCode, bad.json().message]).toEqual([400, 'It can wake every 15 minutes at most.']);
    expect((await call('POST', '/api/standing', { name: 'B', mission: 'm', cwd: repo, claudeDirId: 77, wakes: [{ kind: 'manual' }] })).json().message).toBe('That profile does not exist.');
    const made = (await call('POST', '/api/standing', { name: 'B', mission: 'm', cwd: repo, claudeDirId: 1, wakes: [{ kind: 'manual' }], state: 'x' })).json().agent;
    expect(made).toMatchObject({ name: 'B', reserve: 30 });
    expect((await call('PATCH', `/api/standing/${made.id}`, { reserve: 50 })).json().agent).toMatchObject({ name: 'B', reserve: 50 });
    expect((await call('POST', `/api/standing/${made.id}/pause`)).statusCode).toBe(200);
    expect((await call('GET', `/api/standing/${made.id}`)).json()).toMatchObject({ agent: { state: { kind: 'paused' } }, results: [], rounds: [], more: false });
    expect((await call('DELETE', `/api/standing/${made.id}`)).statusCode).toBe(200);
    expect((await call('GET', `/api/standing/${made.id}`)).statusCode).toBe(404);
    expect((await call('GET', `/api/standing/${roundId}`)).json().rounds).toMatchObject([{ words: 'nothing new', sessionId: 'round' }]);
  });

  it('take nothing that changes one from an agent', async () => {
    const agents = Fastify();
    const standing = new Proxy({}, { get: () => vi.fn(() => { throw new Error('reached'); }) });
    registerStandingRoutes(agents, { standing: standing as never, isAgents: () => true });
    const changing = [
      ['POST', ''], ['PATCH', '/a'], ['DELETE', '/a'], ['POST', '/a/run'], ['POST', '/a/pause'], ['POST', '/a/resume'], ['POST', '/a/opened'],
      ['POST', '/results/r/seen'], ['POST', '/proposals/p'],
    ] as const;
    for (const [method, path] of changing) {
      const res = await agents.inject({ method, url: `/api/standing${path}`, payload: { approved: true } });
      expect([res.statusCode, res.json().error], `${method} ${path}`).toEqual([403, 'users_only']);
    }
  });

  it('make nothing while the switch is off', async () => {
    await call('PATCH', '/api/settings', { standing_agents_enabled: 'false' });
    const res = await call('POST', '/api/standing', { name: 'C', mission: 'm', cwd: repo, claudeDirId: 1, wakes: [{ kind: 'manual' }] });
    expect([res.statusCode, res.json().error]).toEqual([403, 'standing_off']);
    await call('PATCH', '/api/settings', { standing_agents_enabled: 'true' });
  });
});

describe('the tools of a round', () => {
  const round = { isRound: () => true, shimDirOf: () => null, boundsOf: () => ({ branch: 'agent/x/1', may: ['mcp__db__query'], orbital: { port: null, tokenPath: null } }) } as never;

  it('are its own alone, and every call is asked about in the CLI\'s options', async () => {
    const merged = orbitalTools('round', { spawn: {}, control: {}, keeper: {}, extra: mergeSessionTools(roundTools(round, 'round')) } as never);
    expect(merged.tools.map((t) => t.name)).toEqual(['standing_report']);
    const { preToolUse, disallowedTools } = claudeSessionTools(merged);
    expect(disallowedTools).toContain('AskUserQuestion');
    const forAll = preToolUse!.filter((hook) => hook.matcher === undefined);
    expect(forAll).toHaveLength(1);
    const ask = (tool_name: string, tool_input: unknown) =>
      forAll[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name, tool_input } as never, undefined, {} as never);
    expect(await ask('Bash', { command: 'gh pr merge 1' })).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
    expect(await ask('mcp__mail__send', {})).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
    expect(await ask('mcp__db__query', {})).toEqual({});
  });
});

describe('a round\'s worktree', () => {
  const commands = new GitCommands();
  const trees = {
    options: async (cwd: string) => ({ git: true as const, repoRoot: cwd, defaultBranch: 'main' }), fetch: async () => null,
    checkLaunch: async (i: { base: string; branch?: string }) => ({ ok: true as const, repoRoot: repo, treeRoot: repo, commonDir: join(repo, '.git'), base: i.base, branch: i.branch! }),
    reserveLaunchDir: (_c: unknown, branch: string) => join(repo, '.trees', branch.replaceAll('/', '-')),
    addLaunchWorktree: async (c: { base: string }, path: string, branch: string) => { await commands.addWorktree(repo, path, branch, c.base); },
    copyLaunchFiles: async () => {}, launchCwdOf: (_c: unknown, _cwd: string, path: string) => path,
  } as never;

  it('goes with its branch when nothing was done', async () => {
    const made = (await addRoundTree(trees, commands, repo, 'agent/a/1', 'sess'))!;
    expect(existsSync(join(made.tree, 'a.txt'))).toBe(true);
    await dropRoundTree(commands, made.tree, made.branch);
    expect(existsSync(made.tree)).toBe(false);
    expect(git(repo, 'branch', '--list', 'agent/*')).toBe('');
  });

  it('keeps unfinished work in its worktree, uncommitted, and takes a free name for the next round', async () => {
    const made = (await addRoundTree(trees, commands, repo, 'agent/b/1', 'sess'))!;
    writeFileSync(join(made.tree, 'new.txt'), 'half');
    await expect(dropRoundTree(commands, made.tree, made.branch)).rejects.toThrow('not committed');
    expect(existsSync(join(made.tree, 'new.txt'))).toBe(true);
    expect(() => git(repo, 'show', 'agent/b/1:new.txt')).toThrow();
    expect((await addRoundTree(trees, commands, repo, 'agent/b/1', 'sess'))!.branch).toBe('agent/b/1-2');
  });
});
