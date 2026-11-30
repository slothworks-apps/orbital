import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/index.js';
import { DesktopOwner } from '../src/desktop/owner.js';
import { RESUME_FILE, RESUME_MAX_AGE_MS, takeResumeList, writeResumeList } from '../src/desktop/resumeAfterRestart.js';
import { makeTmpDir } from './tmp.js';

describe('the desktop app that owns the server', () => {
  afterEach(() => vi.useRealTimers());

  function owner(alive: Set<number>) {
    const onOrphaned = vi.fn();
    const o = new DesktopOwner(100, {
      buildId: 'b1', onOrphaned, alive: (pid) => alive.has(pid), pollMs: 10, handoverTimeoutMs: 1_000,
    });
    return { o, onOrphaned };
  }

  it('closes the server once its owner is gone', () => {
    vi.useFakeTimers();
    const alive = new Set([100]);
    const { o, onOrphaned } = owner(alive);
    o.watch();
    vi.advanceTimersByTime(50);
    expect(onOrphaned).not.toHaveBeenCalled();
    alive.delete(100);
    vi.advanceTimersByTime(10);
    expect(onOrphaned).toHaveBeenCalledTimes(1);
  });

  it('outlives an owner that handed it over, and watches the app that adopts it', () => {
    vi.useFakeTimers();
    const alive = new Set([100]);
    const { o, onOrphaned } = owner(alive);
    o.watch();
    o.handover();
    expect(o.health).toMatchObject({ parentPid: 100, buildId: 'b1', handover: true });
    alive.delete(100);
    vi.advanceTimersByTime(500);
    expect(onOrphaned).not.toHaveBeenCalled();
    alive.add(200);
    expect(o.adopt(200)).toBe(true);
    expect(o.health).toMatchObject({ parentPid: 200, handover: false });
    vi.advanceTimersByTime(5_000);
    expect(onOrphaned).not.toHaveBeenCalled();
    alive.delete(200);
    vi.advanceTimersByTime(10);
    expect(onOrphaned).toHaveBeenCalledTimes(1);
  });

  it('closes a handed-over server nobody adopts in time', () => {
    vi.useFakeTimers();
    const { o, onOrphaned } = owner(new Set());
    o.watch();
    o.handover();
    vi.advanceTimersByTime(999);
    expect(onOrphaned).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onOrphaned).toHaveBeenCalledTimes(1);
  });

  it('is adopted only after a handover', () => {
    const { o } = owner(new Set([100, 200]));
    expect(o.adopt(200)).toBe(false);
    o.handover();
    expect(o.adopt(0)).toBe(false);
    expect(o.adopt(200)).toBe(true);
    o.stop();
  });
});

describe('sessions to continue after a restart', () => {
  it('are taken once, within their age', () => {
    const dir = makeTmpDir('resume');
    writeResumeList(dir, ['a', 'b', 'a'], 1_000);
    expect(takeResumeList(dir, 2_000)).toEqual(['a', 'b']);
    expect(existsSync(join(dir, RESUME_FILE))).toBe(false);
    expect(takeResumeList(dir, 2_000)).toEqual([]);
  });

  it('are dropped when the list is stale, from the future, or not a list', () => {
    const dir = makeTmpDir('resume');
    writeResumeList(dir, ['a'], 0);
    expect(takeResumeList(dir, RESUME_MAX_AGE_MS + 1)).toEqual([]);
    writeResumeList(dir, ['a'], 5_000);
    expect(takeResumeList(dir, 1_000)).toEqual([]);
    writeFileSync(join(dir, RESUME_FILE), 'not json');
    expect(takeResumeList(dir, 0)).toEqual([]);
    expect(existsSync(join(dir, RESUME_FILE))).toBe(false);
  });
});

describe('the update restart routes', () => {
  let app: FastifyInstance | null = null;
  afterEach(async () => {
    await app?.close();
    app = null;
  });

  async function serve(withOwner: boolean) {
    const dir = makeTmpDir('desktop-routes');
    const o = withOwner ? new DesktopOwner(100, { buildId: 'b1', onOrphaned: () => {}, alive: () => true }) : undefined;
    app = await buildServer({ dbPath: join(dir, 'index.db'), claudeDir: dir, dataDir: dir, queryFn: (() => {}) as never, owner: o });
    return { dir, o };
  }

  it('hands the server over and lets the updated app adopt it, under its version', async () => {
    const before = process.env.ORBITAL_VERSION;
    try {
      const { o } = await serve(true);
      expect((await app!.inject({ method: 'GET', url: '/api/health' })).json().desktop)
        .toMatchObject({ parentPid: 100, buildId: 'b1', handover: false });
      expect((await app!.inject({ method: 'POST', url: '/api/desktop/adopt', payload: { pid: 200 } })).statusCode).toBe(409);
      expect((await app!.inject({ method: 'POST', url: '/api/desktop/handover' })).statusCode).toBe(200);
      expect((await app!.inject({ method: 'GET', url: '/api/health' })).json().desktop.handover).toBe(true);
      const adopt = await app!.inject({ method: 'POST', url: '/api/desktop/adopt', payload: { pid: 200, version: '9.9.9' } });
      expect(adopt.statusCode).toBe(200);
      const health = (await app!.inject({ method: 'GET', url: '/api/health' })).json();
      expect(health).toMatchObject({ version: '9.9.9', desktop: { parentPid: 200, handover: false } });
      o?.stop();
    } finally {
      if (before === undefined) delete process.env.ORBITAL_VERSION;
      else process.env.ORBITAL_VERSION = before;
    }
  });

  it('refuses a handover without an owner', async () => {
    await serve(false);
    expect((await app!.inject({ method: 'POST', url: '/api/desktop/handover' })).statusCode).toBe(409);
  });

  it('writes down the sessions mid-turn, none here', async () => {
    const { dir } = await serve(false);
    const res = await app!.inject({ method: 'POST', url: '/api/desktop/resume-after-restart' });
    expect(res.json()).toEqual({ ids: [] });
    expect(JSON.parse(readFileSync(join(dir, RESUME_FILE), 'utf8')).ids).toEqual([]);
  });
});
