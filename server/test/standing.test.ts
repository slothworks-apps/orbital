import { describe, expect, it, vi } from 'vitest';
import { withDefaults, type StandingDraft } from '@orbital/shared/standing';
import { StandingService, type StandingDeps } from '../src/standing/service.js';
import { StandingStore } from '../src/standing/store.js';
import { openTmpDb } from './tmp.js';

const MIN = 60_000;
const draft = (over: Partial<StandingDraft> = {}) =>
  withDefaults({ name: 'Zpětná vazba!', mission: 'Read the feedback.', cwd: '/work', claudeDirId: 1, wakes: [{ kind: 'every', minutes: 60 }], ...over });
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

function make(over: Partial<StandingDeps> = {}) {
  const store = new StandingStore(openTmpDb('standing'));
  const t = { now: new Date('2027-01-04T10:00:00').getTime(), on: true };
  const deps = {
    store, isEnabled: () => t.on, now: () => t.now, deviceId: () => 'mac', folderExists: () => true, busy: () => false, left: () => null,
    addTree: vi.fn(async (cwd: string, branch: string) => ({ tree: `${cwd}/.trees/x`, branch, cwd: `${cwd}/.trees/x` })),
    dropTree: vi.fn(async () => {}), launch: vi.fn(async (_o: { sessionId: string; prompt: string; cwd: string }) => {}), say: vi.fn(), end: vi.fn(async () => {}),
    tell: vi.fn(), publish: vi.fn(), cannotRunOn: () => null, onError: vi.fn(), ...over,
  };
  const service = new StandingService(deps satisfies StandingDeps);
  const launched = deps.launch as ReturnType<typeof vi.fn>;
  const session = (n = -1) => launched.mock.calls.at(n)![0].sessionId as string;
  const rounds = (id: string) => store.rounds(id);
  return { t, store, deps, launched, service, session, rounds };
}

describe('a round of a standing agent', () => {
  it('starts when due, in a worktree of its own, and not twice', async () => {
    const { t, service, deps, launched } = make();
    const { id } = service.create(draft());
    await service.tick(); await service.tick();
    expect(deps.launch).toHaveBeenCalledTimes(1);
    expect(deps.addTree).toHaveBeenCalledWith('/work', 'agent/zpetna-vazba/2027-01-04-1000');
    expect(launched.mock.calls[0][0]).toMatchObject({ cwd: '/work/.trees/x', prompt: expect.stringContaining('Read the feedback.') });
    expect(service.get(id)?.state).toMatchObject({ kind: 'working', since: t.now });
  });

  it('closes with what it left, ends its session and clears its worktree; the next one reads the notes', async () => {
    const { t, service, deps, launched, session, rounds } = make();
    const { id } = service.create(draft());
    await service.tick();
    expect(service.report(session(), { kind: 'result', title: 'PR #1', text: 'Fixed.', url: 'https://x/1' })).toBe('Kept.');
    expect(deps.publish).toHaveBeenCalledWith({ event: 'result', agent: expect.objectContaining({ id, waiting: 1 }), result: expect.objectContaining({ title: 'PR #1' }) });
    service.report(session(), { kind: 'done', words: 'Fixed one.', notes: 'seen up to 12' });
    service.turnEnded(session()); await flush();
    expect(rounds(id)[0]).toMatchObject({ end: 'left', words: 'Fixed one.', endedAt: t.now });
    expect(deps.end).toHaveBeenCalledWith(session());
    expect(deps.dropTree).toHaveBeenCalledWith('/work/.trees/x', expect.stringContaining('agent/'));
    expect(service.get(id)).toMatchObject({ state: { kind: 'asleep', nextAt: t.now + 60 * MIN }, since: { rounds: 1, results: 1 }, today: 1 });
    t.now += 61 * MIN; await service.tick();
    const prompt = launched.mock.calls[1][0].prompt;
    expect(prompt).toContain('seen up to 12'); expect(prompt).toContain('PR #1'); expect(prompt).toContain('Fixed one.');
    service.report(session(), { kind: 'done', words: 'Nothing new.' });
    service.turnEnded(session()); await flush();
    expect(rounds(id)[0].end).toBe('nothing');
    expect(service.get(id)?.notes).toBe('seen up to 12');
  });

  it('is closed once, though ending its session says it stopped, and the next one stays its own', async () => {
    const { t, service, deps, session, rounds } = make();
    (deps.end as ReturnType<typeof vi.fn>).mockImplementation((id: string) => { service.stopped(id, 'Its agent stopped'); });
    const { id } = service.create(draft({ wakes: [{ kind: 'always' }] }));
    await service.tick();
    const first = session();
    service.report(first, { kind: 'result', title: 'one', text: '' });
    service.report(first, { kind: 'done', words: 'one' });
    service.turnEnded(first); await flush(); await service.tick(); await flush();
    expect(deps.dropTree).toHaveBeenCalledTimes(1);
    expect(deps.launch).toHaveBeenCalledTimes(2);
    t.now += 5 * MIN; await service.tick();
    expect(deps.launch).toHaveBeenCalledTimes(2);
    expect(service.get(id)?.state.kind).toBe('working');
    expect(service.report(session(), { kind: 'done', words: 'two' })).toContain('closed');
    expect(rounds(id)).toHaveLength(2);
  });

  it('is asked once for its last report, and waits for what it started', async () => {
    let busy = true;
    const { service, deps, session, rounds } = make({ busy: () => busy });
    const { id } = service.create(draft());
    await service.tick();
    service.turnEnded(session());
    expect(deps.say).not.toHaveBeenCalled();
    busy = false;
    service.turnEnded(session());
    expect(deps.say).toHaveBeenCalledTimes(1);
    service.turnEnded(session()); await flush();
    expect(rounds(id)[0]).toMatchObject({ end: 'cut_off' });
    expect(() => service.report(session(), { kind: 'done', words: 'late' })).toThrow('over');
  });

  it('that runs over its time is stopped and keeps what it had reported', async () => {
    const { t, service, session, rounds, store } = make();
    const { id } = service.create(draft({ roundMinutes: 30 }));
    await service.tick();
    service.report(session(), { kind: 'result', title: 'half', text: '' });
    t.now += 31 * MIN; await service.tick();
    expect(rounds(id)[0]).toMatchObject({ end: 'cut_off', words: 'Stopped after 30 minutes' });
    expect(store.results(id)).toHaveLength(1);
  });

  it('is held at the share it leaves the user, until the reset; by hand too', async () => {
    const limit = { percent: 20, resetsAt: 0 };
    const { t, service, deps } = make({ left: () => limit });
    limit.resetsAt = t.now + 90 * MIN;
    const { id } = service.create(draft());
    await service.tick();
    expect(service.get(id)?.state).toEqual({ kind: 'held', why: 'limit', until: limit.resetsAt });
    await expect(service.runNow(id)).rejects.toThrow('limit');
    t.now = limit.resetsAt; await service.tick();
    expect(deps.launch).toHaveBeenCalledTimes(1);
  });

  it('is held while too much waits for the user, but not by hand', async () => {
    const { t, service, deps, session } = make();
    const { id } = service.create(draft({ mostWaiting: 1 }));
    await service.tick();
    service.report(session(), { kind: 'result', title: 'one', text: '' });
    service.report(session(), { kind: 'done', words: 'one' });
    service.turnEnded(session()); await flush();
    t.now += 120 * MIN; await service.tick();
    expect(deps.launch).toHaveBeenCalledTimes(1);
    expect(service.get(id)?.state).toMatchObject({ kind: 'held', why: 'waiting' });
    await service.runNow(id);
    expect(deps.launch).toHaveBeenCalledTimes(2);
  });

  it('runs beside one other at most', async () => {
    const { service, deps, session } = make();
    const ids = ['a', 'b', 'c'].map((name) => service.create(draft({ name })).id);
    await service.tick();
    expect(deps.launch).toHaveBeenCalledTimes(2);
    await expect(service.runNow(ids[2])).rejects.toThrow('2 agents');
    service.report(session(0), { kind: 'done', words: '' });
    service.turnEnded(session(0)); await flush(); await service.tick();
    expect(deps.launch).toHaveBeenCalledTimes(3);
  });

  it('that a stopped server left open is closed, and the next one comes on time', async () => {
    const { t, service, deps, store, rounds } = make();
    const { id } = service.create(draft());
    await service.tick();
    service.close();
    t.now += 10 * MIN;
    const next = new StandingService(deps);
    next.start(); await flush(); next.close();
    expect(rounds(id)[0]).toMatchObject({ end: 'cut_off', words: 'Orbital stopped while it worked' });
    expect(deps.end).toHaveBeenCalled(); expect(deps.dropTree).toHaveBeenCalled();
    expect(deps.launch).toHaveBeenCalledTimes(1);
    expect(next.get(id)?.state).toEqual({ kind: 'asleep', nextAt: t.now + 50 * MIN });
    expect(store.openRounds()).toEqual([]);
  });

  it('does not start without its folder, and says so', async () => {
    const { service, deps } = make({ folderExists: () => false });
    const { id } = service.create(draft());
    await service.tick();
    expect(deps.launch).not.toHaveBeenCalled();
    expect(service.get(id)?.state).toEqual({ kind: 'held', why: 'folder', until: null });
  });

  it.each(['pause', 'delete', 'off'] as const)('ends at %s, and nothing wakes after', async (how) => {
    const { t, service, deps, session } = make();
    const { id } = service.create(draft({ wakes: [{ kind: 'always' }] }));
    await service.tick();
    if (how === 'off') { t.on = false; await service.tick(); } else await service[how](id);
    expect(deps.end).toHaveBeenCalledWith(session());
    t.now += 600 * MIN; await service.tick();
    expect(deps.launch).toHaveBeenCalledTimes(1);
    if (how === 'delete') expect(deps.publish).toHaveBeenCalledWith({ event: 'remove', id });
  });

  it('paused while its worktree is made never starts, and the worktree goes', async () => {
    let made: () => void = () => {};
    const { service, deps } = make({ addTree: (_cwd, branch) => new Promise((resolve) => { made = () => resolve({ tree: '/t', branch, cwd: '/t' }); }) });
    const { id } = service.create(draft());
    await flush();
    await service.pause(id);
    made(); await flush();
    expect(deps.launch).not.toHaveBeenCalled();
    expect(deps.dropTree).toHaveBeenCalledWith('/t', expect.any(String));
  });

  it('that does not start is in the record with the reason, and one that works all the time does not hammer', async () => {
    const { t, service, deps, rounds } = make({ launch: vi.fn(async () => { throw new Error('no such profile'); }) });
    const { id } = service.create(draft({ wakes: [{ kind: 'always' }] }));
    await service.tick(); await flush();
    expect(rounds(id)[0]).toMatchObject({ end: 'cut_off', words: 'It did not start: no such profile' });
    await service.tick();
    expect(deps.launch).toHaveBeenCalledTimes(1);
    t.now += MIN; await service.tick();
    expect(deps.launch).toHaveBeenCalledTimes(2);
  });
});

describe('a standing agent made in words', () => {
  it('is nothing until the user approves it, and is then what they edited', () => {
    const { service, deps } = make();
    const p = service.propose('s1', 'You asked for it.', draft(), null);
    expect(service.list()).toEqual([]);
    const agent = service.answer(p.id, { approved: true, draft: { reserve: 50 } });
    expect(agent).toMatchObject({ name: 'Zpětná vazba!', reserve: 50 });
    expect(deps.tell).toHaveBeenCalledWith('s1', expect.any(String), expect.stringContaining('changed the proposal'));
    expect(() => service.answer(p.id, { approved: true })).toThrow('already');
    expect(service.list()).toHaveLength(1);
  });

  it('a refusal makes nothing, a newer proposal takes the place of an open one', () => {
    const { service } = make();
    const first = service.propose('s1', '', draft(), null);
    const second = service.propose('s1', '', draft(), null);
    expect(() => service.answer(first.id, { approved: true })).toThrow('already');
    expect(service.answer(second.id, { approved: false })).toBeNull();
    expect(service.list()).toEqual([]);
  });

  it('proposals about different agents stand side by side', () => {
    const { service } = make();
    const { id } = service.create(draft());
    const change = service.propose('s1', '', { mission: 'Other.' }, id);
    const one = service.propose('s1', '', draft({ name: 'Tests' }), null);
    const two = service.propose('s1', '', draft({ name: 'Dependencies' }), null);
    expect([change, one, two].map((p) => service.proposal(p.id)?.state)).toEqual(['pending', 'pending', 'pending']);
    service.propose('s1', '', { mission: 'Another.' }, id);
    expect(service.proposal(change.id)?.state).toBe('superseded');
  });

  it('a change carries what it was and keeps the rest', () => {
    const { service } = make();
    const { id } = service.create(draft({ reserve: 40 }));
    const p = service.propose('s1', '', { mission: 'Other.' }, id);
    expect(p).toMatchObject({ agentId: id, was: { mission: 'Read the feedback.' }, draft: { mission: 'Other.', reserve: 40 } });
    service.answer(p.id, { approved: true });
    expect(service.get(id)).toMatchObject({ mission: 'Other.', reserve: 40 });
  });

  it('is not for a round, and a draft that cannot be is refused in words', async () => {
    const { service, session } = make();
    service.create(draft());
    await service.tick();
    expect(() => service.propose(session(), '', draft(), null)).toThrow('does not make');
    expect(() => service.propose('s1', '', draft({ name: '' }), null)).toThrow('name');
  });
});
