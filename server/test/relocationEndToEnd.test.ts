import { describe, it, expect, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { buildServer } from '../src/index.js';
import { isExistingDirectory } from '../src/paths.js';
import { makeTmpDir } from './tmp.js';

/**
 * Moving a session to another folder end to end (spec
 * 2026-12-08-move-a-session-to-another-folder-design): a real server against
 * a temporary repository with an `origin`, a fake model behind the session,
 * and the Runner's folder check on, as it is with the real SDK.
 */

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

/** A repository on `main`, pushed to a bare `origin`. */
function makeRepo(): string {
  const origin = realpathSync(makeTmpDir('mv-origin'));
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  const repo = realpathSync(makeTmpDir('mv-repo'));
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'a.ts'), 'a\n');
  writeFileSync(join(repo, '.gitignore'), '.claude/\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'first');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  git(repo, 'remote', 'set-head', 'origin', 'main');
  return repo;
}

/** The session's fake SDK: records each start's options, answers each prompt; `held` holds the first answer. */
function fakeQueryFn(starts: any[], held?: Promise<void>) {
  let answered = 0;
  return ({ prompt, options }: { prompt: AsyncIterable<any>; options: any }) => {
    starts.push(options);
    const sid = options?.sessionId ?? options?.resume;
    async function* gen() {
      let announced = false;
      for await (const _msg of prompt) {
        if (!announced) {
          announced = true;
          yield { type: 'system', subtype: 'init', session_id: sid };
        }
        if (answered++ === 0 && held) await held;
        yield { type: 'assistant', session_id: sid, message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } };
        yield { type: 'result', subtype: 'success', session_id: sid, usage: {} };
      }
    }
    return gen() as any;
  };
}

/** The naming call answers `name`, anything else a fixed title. */
function fakeOneShot(name: string) {
  return vi.fn(({ options }: { prompt: string; options: Record<string, unknown> }) => {
    const isNaming = String(options.systemPrompt).includes('git branch');
    async function* gen() {
      yield { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: isNaming ? name : 'Title' }] } };
      yield { type: 'result', subtype: 'success' };
    }
    return gen();
  });
}

async function serverWith(branch: string, held?: Promise<void>) {
  const claudeDir = makeTmpDir('mv-claude');
  mkdirSync(join(claudeDir, 'projects'), { recursive: true });
  mkdirSync(join(claudeDir, 'sessions'), { recursive: true });
  const dbPath = join(claudeDir, 'index.db');
  const starts: any[] = [];
  const app = await buildServer({
    claudeDir, dbPath,
    queryFn: fakeQueryFn(starts, held) as any,
    titleQueryFn: fakeOneShot(branch) as any,
    folderExists: isExistingDirectory,
  });
  return { app, starts, claudeDir, dbPath };
}

const post = (app: any, url: string, payload: Record<string, unknown> = {}) => app.inject({ method: 'POST', url, payload });
const send = (app: any, id: string, text: string) => post(app, `/api/sessions/${id}/messages`, { text });
const sessionOf = async (app: any, id: string) => (await app.inject({ method: 'GET', url: `/api/sessions/${id}` })).json().session;

/** A session launched into a worktree on `branch`, started there. */
async function launchedInWorktree(branch: string, held?: Promise<void>) {
  const repo = makeRepo();
  const server = await serverWith(branch, held);
  const res = await post(server.app, '/api/sessions', {
    cwd: repo, prompt: 'fix the tray', permissionMode: 'acceptEdits', worktree: { base: 'origin/main' },
  });
  expect(res.statusCode).toBe(201);
  const { sessionId } = res.json();
  await vi.waitFor(async () => expect((await sessionOf(server.app, sessionId))?.setup?.phase).toBe('ready'), { timeout: 10_000, interval: 25 });
  const path = join(repo, '.claude/worktrees', branch.split('/').pop()!);
  return { ...server, repo, sessionId, path };
}

/**
 * The session's transcript, as the CLI would have written it: entries in
 * the worktree on its branch. The row is pointed at it the way the indexer
 * points it.
 */
function writeTranscript(s: { claudeDir: string; dbPath: string; sessionId: string; path: string }, branch: string) {
  const dir = join(s.claudeDir, 'projects', 'proj');
  mkdirSync(dir, { recursive: true });
  const entry = { type: 'user', uuid: 'u1', sessionId: s.sessionId, cwd: s.path, gitBranch: branch, message: { role: 'user', content: 'fix the tray' } };
  writeFileSync(join(dir, `${s.sessionId}.jsonl`), JSON.stringify(entry) + '\n');
  const raw = new BetterSqlite3(s.dbPath);
  raw.prepare('UPDATE sessions SET project_dir = ? WHERE id = ?').run('proj', s.sessionId);
  raw.close();
}

/** Ends the session and removes its worktree, as after a merged PR. */
async function removeWorktree(app: any, sessionId: string, path: string) {
  const res = await post(app, `/api/sessions/${sessionId}/worktree/remove`, { force: true, endSession: true, path });
  expect(res.statusCode).toBe(200);
  expect(existsSync(path)).toBe(false);
}

describe('a session whose folder is gone', () => {
  it('refuses the send with folder_missing instead of spawning, and continues once the worktree is restored', async () => {
    const s = await launchedInWorktree('feat/back');
    try {
      writeTranscript(s, 'feat/back');
      await removeWorktree(s.app, s.sessionId, s.path);
      const startsBefore = s.starts.length;

      const refused = await send(s.app, s.sessionId, 'one more thing');
      expect(refused.statusCode).toBe(409);
      expect(refused.json()).toMatchObject({ error: 'folder_missing', path: s.path });
      expect(s.starts.length).toBe(startsBefore);
      // Not reopened by a send that went nowhere.
      expect((await sessionOf(s.app, s.sessionId)).status).toBe('ended');

      const options = (await s.app.inject({ method: 'GET', url: `/api/sessions/${s.sessionId}/relocation` })).json();
      expect(options).toEqual({
        path: s.path, missing: true,
        restore: { path: s.path, repo: s.repo, branch: 'feat/back', fromOrigin: false },
        repo: { path: s.repo },
      });

      const restored = await post(s.app, `/api/sessions/${s.sessionId}/relocate`, { to: 'restore' });
      expect(restored.statusCode).toBe(200);
      expect(existsSync(s.path)).toBe(true);
      expect(git(s.path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('feat/back');

      expect((await send(s.app, s.sessionId, 'one more thing')).statusCode).toBe(200);
      expect(s.starts.at(-1)).toMatchObject({ cwd: s.path, resume: s.sessionId });
    } finally {
      await s.app.close();
    }
  });

  it('answers a second choice made while the first is under way with 409 relocating', async () => {
    const s = await launchedInWorktree('feat/twice');
    try {
      writeTranscript(s, 'feat/twice');
      await removeWorktree(s.app, s.sessionId, s.path);
      const [a, b] = await Promise.all([
        post(s.app, `/api/sessions/${s.sessionId}/relocate`, { to: 'restore' }),
        post(s.app, `/api/sessions/${s.sessionId}/relocate`, { to: 'restore' }),
      ]);
      expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
      expect([a, b].find((r) => r.statusCode === 409)!.json().error).toBe('relocating');
      expect(existsSync(s.path)).toBe(true);
    } finally {
      await s.app.close();
    }
  });

  it('restores a worktree whose branch only origin still has', async () => {
    const s = await launchedInWorktree('feat/pushed');
    try {
      git(s.path, 'push', '-q', 'origin', 'feat/pushed');
      writeTranscript(s, 'feat/pushed');
      await removeWorktree(s.app, s.sessionId, s.path);
      git(s.repo, 'branch', '-D', 'feat/pushed');
      const restored = await post(s.app, `/api/sessions/${s.sessionId}/relocate`, { to: 'restore' });
      expect(restored.statusCode).toBe(200);
      expect(git(s.path, 'rev-parse', '--abbrev-ref', '@{u}')).toBe('origin/feat/pushed');
    } finally {
      await s.app.close();
    }
  });

  it('continues in the repository: the home moves, and the next send resumes the conversation there', async () => {
    const s = await launchedInWorktree('feat/gone');
    try {
      writeTranscript(s, 'feat/gone');
      await removeWorktree(s.app, s.sessionId, s.path);
      git(s.repo, 'branch', '-D', 'feat/gone');
      const options = (await s.app.inject({ method: 'GET', url: `/api/sessions/${s.sessionId}/relocation` })).json();
      expect(options.restore).toBeNull();

      expect((await post(s.app, `/api/sessions/${s.sessionId}/relocate`, { to: 'restore' })).statusCode).toBe(409);
      const moved = await post(s.app, `/api/sessions/${s.sessionId}/relocate`, { to: 'repo' });
      expect(moved.statusCode).toBe(200);
      expect(moved.json()).toMatchObject({ cwd: s.repo, deferred: false });
      // The transcript still says the worktree; the move outranks it.
      expect(await sessionOf(s.app, s.sessionId)).toMatchObject({ cwd: s.repo, workingDir: s.repo });

      expect((await send(s.app, s.sessionId, 'carry on')).statusCode).toBe(200);
      expect(s.starts.at(-1)).toMatchObject({ cwd: s.repo, resume: s.sessionId });
    } finally {
      await s.app.close();
    }
  });

  it('refuses Clear before ending anything', async () => {
    const s = await launchedInWorktree('feat/clear');
    try {
      await removeWorktree(s.app, s.sessionId, s.path);
      await post(s.app, `/api/sessions/${s.sessionId}/reopen`);
      const res = await post(s.app, `/api/sessions/${s.sessionId}/clear`, { startNew: true });
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe('folder_missing');
      expect((await sessionOf(s.app, s.sessionId)).status).not.toBe('ended');
    } finally {
      await s.app.close();
    }
  });
});

describe('moving a session to the main checkout', () => {
  it('moves an idle session at once, leaving the worktree in place', async () => {
    const s = await launchedInWorktree('feat/idle');
    try {
      const moved = await post(s.app, `/api/sessions/${s.sessionId}/move`, { to: 'repo' });
      expect(moved.statusCode).toBe(200);
      expect(moved.json()).toMatchObject({ cwd: s.repo, deferred: false });
      expect(existsSync(s.path)).toBe(true);
      expect(await sessionOf(s.app, s.sessionId)).toMatchObject({ cwd: s.repo, workingDir: s.repo });
      expect((await send(s.app, s.sessionId, 'carry on')).statusCode).toBe(200);
      expect(s.starts.at(-1)).toMatchObject({ cwd: s.repo, resume: s.sessionId });
    } finally {
      await s.app.close();
    }
  });

  it('moves a working session when its turn ends', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const s = await launchedInWorktree('feat/busy', held);
    try {
      const moved = await post(s.app, `/api/sessions/${s.sessionId}/move`, { to: 'repo' });
      expect(moved.json()).toMatchObject({ cwd: s.repo, deferred: true });
      expect((await sessionOf(s.app, s.sessionId)).cwd).toBe(s.path);
      release();
      await vi.waitFor(async () => expect((await sessionOf(s.app, s.sessionId)).cwd).toBe(s.repo), { timeout: 5_000, interval: 25 });
    } finally {
      release();
      await s.app.close();
    }
  });

  it('defers a move the session asks for on itself, even while it is idle', async () => {
    const s = await launchedInWorktree('feat/self');
    try {
      const moved = await post(s.app, `/api/sessions/${s.sessionId}/move`, { to: 'repo', caller: true });
      expect(moved.json()).toMatchObject({ deferred: true });
      expect(moved.json().message).toContain('when this turn ends');
      expect((await sessionOf(s.app, s.sessionId)).cwd).toBe(s.path);
    } finally {
      await s.app.close();
    }
  });

  it('refuses a session outside a worktree, and a target that is not a directory', async () => {
    const repo = makeRepo();
    const { app } = await serverWith('feat/none');
    try {
      const { sessionId } = (await post(app, '/api/sessions', { cwd: repo, prompt: 'hi', permissionMode: 'acceptEdits' })).json();
      const notIn = await post(app, `/api/sessions/${sessionId}/move`, { to: 'repo' });
      expect(notIn.statusCode).toBe(409);
      expect(notIn.json().error).toBe('not_in_worktree');
      const missing = await post(app, `/api/sessions/${sessionId}/move`, { to: join(repo, 'nope') });
      expect(missing.statusCode).toBe(400);
      expect(missing.json().error).toBe('no_such_directory');
      expect((await post(app, `/api/sessions/${sessionId}/move`, { to: 'relative/dir' })).json().error).toBe('invalid_target');
    } finally {
      await app.close();
    }
  });
});
