import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { crewStatus, type CrewRole } from '@orbital/shared/crew';
import type { SenderSession } from '@orbital/shared/sessionMessages';
import { memberMode } from '../src/crew/rights.js';
import { CrewService, type LaunchMember } from '../src/crew/service.js';
import { CrewTemplates, EXAMPLE_TEMPLATES, checkRole } from '../src/crew/templates.js';
import { mayWrite, normalTerritory, outsideOf, overlapOf } from '../src/crew/territory.js';
import { openDb } from '../src/db/database.js';
import { crewMessages, sessionColumns, sessions } from '../src/db/schema.js';
import { CLAUDE_MODES } from '../src/providers/claude/modes.js';
import { deleteSessions } from '../src/retention.js';
import type { SessionRow, SessionStatus } from '../src/types.js';

describe('a territory', () => {
  // Outside the temp directory, where everybody may write; nothing here is made in it.
  const root = '/srv/app';
  const write = (file: string, territory: string[] | null) => mayWrite(file, root, root, territory);

  it('covers a path and what is beneath it, not its namesakes', () => {
    expect(write('src/api/a.ts', ['src/api'])).toBe(true);
    expect(write('/srv/app/src/api', ['src/api'])).toBe(true);
    expect(write('src/api2/a.ts', ['src/api'])).toBe(false);
    expect(write('app/[id]/page.tsx', ['app/[id]'])).toBe(true);
    expect(write('src/a/b.test.ts', ['src/**/*.test.ts'])).toBe(true);
    expect(write('src/b.test.ts', ['src/**/*.test.ts'])).toBe(true);
    expect(write('src/a/b.ts', ['src/*.ts'])).toBe(false);
  });

  it('does not reach outside the worktree or into git\'s own files', () => {
    expect(write('../other/a.ts', null)).toBe(false);
    expect(write('src/../../other/a.ts', ['src'])).toBe(false);
    expect(write('.git/hooks/pre-commit', null)).toBe(false);
    expect(write('src/a.ts', null)).toBe(true);
    expect(normalTerritory(['../x']).ok).toBe(false);
    expect(normalTerritory(['/etc']).ok).toBe(false);
    expect(normalTerritory(['src/../..']).ok).toBe(false);
  });

  it('does not lead out through a link', () => {
    const base = mkdtempSync(join(homedir(), '.orbital-crew-test-'));
    const tree = join(base, 'tree');
    mkdirSync(join(tree, 'src'), { recursive: true });
    mkdirSync(join(base, 'elsewhere'));
    symlinkSync(join(base, 'elsewhere'), join(tree, 'src', 'link'));
    try {
      expect(mayWrite('src/link/a.ts', tree, tree, ['src'])).toBe(false);
      expect(mayWrite('src/new/a.ts', tree, tree, ['src'])).toBe(true);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('meets another where both may cover one file', () => {
    expect(overlapOf(['src/api'], ['src/api/users.ts'])).not.toBeNull();
    expect(overlapOf(['src/*.ts'], ['src/api'])).not.toBeNull();
    expect(overlapOf(['.'], ['docs'])).not.toBeNull();
    expect(overlapOf(['src/api'], ['src/web', 'src/api2'])).toBeNull();
  });

  it('lies in the parent\'s only when all of it surely does', () => {
    expect(outsideOf(['src/api/x', 'src/api/*.ts'], ['src/api'])).toBeNull();
    expect(outsideOf(['src'], ['src/api'])).toBe('src');
    expect(outsideOf(['src/a.ts'], ['src/*.ts'])).toBe('src/a.ts');
  });
});

describe('a member\'s mode', () => {
  const writes = (mode: string | null) => ({ access: 'write' as const, mode });
  it('is the narrower of its role\'s and its parent\'s', () => {
    expect(memberMode(CLAUDE_MODES, writes('bypassPermissions'), 'acceptEdits')).toBe('acceptEdits');
    expect(memberMode(CLAUDE_MODES, writes('acceptEdits'), 'bypassPermissions')).toBe('acceptEdits');
    expect(memberMode(CLAUDE_MODES, writes(null), 'auto')).toBe('auto');
    expect(memberMode(CLAUDE_MODES, writes('auto'), 'default')).toBe('default');
  });
  it('never lets one that only reads run unchecked, nor plan', () => {
    const reads = { access: 'read' as const, mode: null };
    expect(memberMode(CLAUDE_MODES, reads, 'bypassPermissions')).toBe('auto');
    expect(memberMode(CLAUDE_MODES, reads, 'acceptEdits')).toBe('default');
    expect(memberMode(CLAUDE_MODES, writes('acceptEdits'), 'plan')).toBe('default');
  });
});

it('a crew reads as what waits, then what works, then its lead', () => {
  expect(crewStatus('working', false, { waiting: 1, working: 2 })).toBe('needs_input');
  expect(crewStatus('needs_input', false, { waiting: 0, working: 1 })).toBe('working');
  expect(crewStatus('needs_input', true, { waiting: 0, working: 1 })).toBe('needs_input');
  expect(crewStatus('needs_input', false, { waiting: 0, working: 0 })).toBe('needs_input');
  expect(crewStatus('ended', false, { waiting: 1, working: 1 })).toBe('ended');
});

const role = (more: Partial<CrewRole> & { name: string }): CrewRole => {
  const checked = checkRole({ access: 'write', instructions: '', territory: [], ...more });
  if (!checked.ok) throw new Error(checked.error);
  return checked.value;
};

/** A lead whose crew was approved, and sessions that do what the test says. */
function setup(roles: CrewRole[] = [role({ name: 'Developer' }), role({ name: 'Reviewer', access: 'read', startsMembers: false })], limit = 5) {
  const settings: Record<string, string> = { crew_enabled: 'true' };
  const db = openDb(':memory:');
  const add = (id: string, more: Partial<typeof sessions.$inferInsert> = {}) =>
    db.insert(sessions).values({ id, projectDir: 'p', cwd: '/srv/app', title: id, source: 'web', firstAt: 1, permissionMode: 'acceptEdits', ...more }).run();
  add('lead');
  const row = (id: string) => db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as SessionRow;
  const status = new Map<string, SessionStatus>([['lead', 'needs_input']]);
  const decisions = new Map<string, unknown>();
  const launched: LaunchMember[] = [];
  const delivered: { to: string; text: string; from: SenderSession }[] = [];
  const interrupted: string[] = [];
  const world = { launchFails: false, deliveryFails: false };
  const templates = new CrewTemplates(db);
  const service = new CrewService({
    db, templates, setting: (key) => settings[key],
    runner: {
      status: (id) => status.get(id), pendingDecision: (id) => decisions.get(id) ?? null,
      interrupt: (id) => { interrupted.push(id); status.set(id, 'needs_input'); return Promise.resolve(); },
      setPermissionMode: () => Promise.resolve(),
    },
    statusOf: (r) => (r.ended_at !== null ? 'ended' : status.get(r.id) ?? 'idle'),
    asks: (r) => decisions.has(r.id),
    describe: (id) => ({ id, title: id, provider: 'claude', providerName: 'Claude', tag: null }),
    workingDirOf: (r) => r.cwd, modesOf: () => CLAUDE_MODES, supports: () => true,
    isLimitWaiting: () => false, setupOf: () => null, refOf: () => 'main', hasBackgroundWork: () => false,
    publish: () => {}, failed: (_id, doing, err) => { throw new Error(`${doing}: ${String(err)}`); },
  });
  service.useHost({
    launch: (member) => {
      if (world.launchFails) return Promise.reject(new Error('no such model'));
      launched.push(member);
      add(member.id, { permissionMode: member.permissionMode, purpose: 'crew_member', cwd: member.cwd });
      status.set(member.id, 'working');
      return Promise.resolve();
    },
    deliver: (to, text, from) => {
      if (world.deliveryFails) return Promise.reject(new Error('gone'));
      delivered.push({ to, text, from });
      status.set(to, 'working');
      return Promise.resolve(true);
    },
    end: (id) => { db.update(sessions).set({ endedAt: 1 }).where(eq(sessions.id, id)).run(); return Promise.resolve(); },
    reopen: (id) => { db.update(sessions).set({ endedAt: null }).where(eq(sessions.id, id)).run(); },
    discard: () => false,
  });
  service.create('lead', { name: 'T', description: '', leadInstructions: '', limit, roles });
  /** The session's turn is over. */
  const rest = async (id: string) => {
    status.set(id, 'needs_input');
    service.settled(id, true);
    await vi.advanceTimersByTimeAsync(1000);
  };
  const start = async (territory: string[], caller = 'lead', name = 'Developer') => {
    await service.assign(caller, { role: name, title: 'T', text: 'do it', territory });
    return launched.at(-1)!.id;
  };
  return { db, settings, add, row, status, decisions, launched, delivered, interrupted, world, templates, service, rest, start };
}

describe('handing out work', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('starts a member under its lead, in no wider a mode', async () => {
    const { start, launched, service } = setup([role({ name: 'Developer', mode: 'bypassPermissions' })]);
    const id = await start(['src']);
    expect(launched[0]).toMatchObject({ leadId: 'lead', permissionMode: 'acceptEdits', title: 'Developer' });
    expect(service.leadOf(id)).toBe('lead');
    await start(['docs']);
    expect(launched[1].title).toBe('Developer 2');
  });

  it('refuses paths somebody holds until they are free again', async () => {
    const { start, service, rest } = setup();
    const first = await start(['src/api']);
    await expect(start(['src'])).rejects.toThrow(/Developer is working in/);
    await expect(start([])).rejects.toThrow(/say where/);
    service.report(first, 'done', 'ok');
    await rest(first);
    await expect(start(['src'])).resolves.toBeDefined();
  });

  it('keeps a member of a member inside its parent\'s paths, and counts it', async () => {
    const { start, launched } = setup(undefined, 2);
    const parent = await start(['src/api']);
    await expect(start(['src/web'], parent)).rejects.toThrow(/not in your own territory/);
    await start(['src/api/users'], parent);
    expect(launched[1].leadId).toBe('lead');
    await expect(start(['docs'])).rejects.toThrow(/All 2 members/);
  });

  it('refuses one whose role may not, an unknown role, and a lead that plans', async () => {
    const { start, db, service } = setup();
    const reviewer = await start([], 'lead', 'Reviewer');
    await expect(start(['src'], reviewer)).rejects.toThrow(/does not start members/);
    await expect(start(['src'], 'lead', 'Cook')).rejects.toThrow(/Developer, Reviewer/);
    db.update(sessions).set({ permissionMode: 'plan' }).where(eq(sessions.id, 'lead')).run();
    await expect(start(['src'])).rejects.toThrow(/plan mode/);
    await expect(service.assign('lead', { role: 'Developer', title: 'Later', text: 'x', territory: ['src'], planned: true })).resolves.toMatchObject({ member: null });
  });

  it('leaves nothing behind when the session could not be started', async () => {
    const { start, world, service } = setup();
    world.launchFails = true;
    await expect(start(['src'])).rejects.toThrow(/no such model/);
    expect(service.members('lead')).toEqual([]);
    expect(service.assignments('lead')).toEqual([]);
    world.launchFails = false;
    await expect(start(['src'])).resolves.toBeDefined();
  });

  it('refuses an edit outside the paths, any edit of a reader, and the lead\'s in a member\'s paths', async () => {
    const { start, service, rest } = setup();
    const dev = await start(['src']);
    const reader = await start([], 'lead', 'Reviewer');
    expect(service.refuseEdit(dev, '/srv/app/src/a.ts')).toBeNull();
    expect(service.refuseEdit(dev, '/srv/app/docs/a.md')).toMatch(/outside your territory/);
    expect(service.refuseEdit(reader, '/srv/app/src/a.ts')).toMatch(/only reads/);
    expect(service.refuseEdit('lead', '/srv/app/src/a.ts')).toMatch(/Developer is working there/);
    expect(service.refuseEdit('lead', '/srv/app/docs/a.md')).toBeNull();
    service.report(dev, 'done', 'ok');
    await rest(dev);
    expect(service.refuseEdit('lead', '/srv/app/src/a.ts')).toBeNull();
    expect(service.refuseEdit(dev, '/srv/app/src/a.ts')).toMatch(/no open assignment/);
  });
});

describe('what they tell each other', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('reaches the lead once its turn is over, several reports as one turn, and once', async () => {
    const { start, service, status, delivered, rest } = setup();
    const [a, b] = [await start(['a']), await start(['b'])];
    status.set('lead', 'working');
    service.report(a, 'done', 'first');
    service.report(b, 'question', 'second?');
    await vi.advanceTimersByTimeAsync(1000);
    expect(delivered).toEqual([]);
    await rest('lead');
    expect(delivered).toHaveLength(1);
    expect(delivered[0].from.crew?.map((p) => p.kind)).toEqual(['result', 'question']);
    await rest('lead');
    expect(delivered).toHaveLength(1);
  });

  it('waits while the lead asks the user something, and is kept when it could not be delivered', async () => {
    const { db, start, service, decisions, delivered, world, rest } = setup();
    const a = await start(['a']);
    decisions.set('lead', {});
    service.report(a, 'done', 'x');
    await vi.advanceTimersByTimeAsync(1000);
    expect(delivered).toEqual([]);
    decisions.delete('lead');
    world.deliveryFails = true;
    await expect(service.next('lead')).rejects.toThrow('gone');
    expect(db.select().from(crewMessages).all()[0].deliveredAt).toBeNull();
    world.deliveryFails = false;
    await rest('lead');
    expect(delivered).toHaveLength(1);
  });

  it('takes the last words of a turn that reported nothing, but not of one that asked', async () => {
    const { start, service, delivered, rest } = setup();
    const a = await start(['a']);
    service.feed(a, [{ id: '1', role: 'assistant', text: 'All done here.', timestamp: '' }]);
    await rest(a);
    await rest('lead');
    expect(delivered[0].from.crew?.[0]).toMatchObject({ unreported: true, text: 'All done here.', kind: 'result' });
    service.send('lead', 'Developer', 'Not quite.');
    await vi.advanceTimersByTimeAsync(1000);
    service.report(a, 'question', 'Which one?');
    await rest(a);
    expect(service.assignments('lead')[0].state).toBe('question');
  });

  it('pauses after its rounds without the user, and goes on when they write', async () => {
    const { start, service, delivered, rest } = setup();
    const a = await start(['a']);
    for (let i = 0; i < 21; i++) {
      service.report(a, 'question', `q${i}`);
      await rest('lead');
      if (service.crew('lead')?.paused) break;
      service.send('lead', 'Developer', 'yes');
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(service.crew('lead')?.paused).toBe('rounds');
    expect(delivered.filter((d) => d.to === 'lead')).toHaveLength(20);
    const before = delivered.length;
    await expect(start(['b'])).rejects.toThrow(/paused/);
    service.userActed('lead');
    await rest('lead');
    expect(service.crew('lead')?.paused).toBeNull();
    expect(delivered.length).toBeGreaterThan(before);
  });
});

describe('the user\'s hand on it', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('stops one member, tells its parent, and lets it go on', async () => {
    const { start, service, interrupted, delivered, rest } = setup();
    const a = await start(['a']);
    const under = await start(['a/x'], a);
    expect(await service.userStopped('lead', a)).toEqual(['Developer 2']);
    expect(interrupted).toEqual([a]);
    await rest('lead');
    expect(delivered.at(-1)).toMatchObject({ to: 'lead', from: { crew: [{ kind: 'stopped' }] } });
    // What its own member sends waits for it.
    service.report(under, 'done', 'x');
    await rest(a);
    expect(delivered.some((d) => d.to === a)).toBe(false);
    service.continueMember('lead', a);
    await vi.advanceTimersByTimeAsync(1000);
    expect(delivered.at(-1)?.to).toBe(a);
  });

  it('holds what comes for a lead they stopped', async () => {
    const { start, service, delivered, rest } = setup();
    const a = await start(['a']);
    service.leadStopped('lead');
    service.report(a, 'done', 'x');
    await rest('lead');
    expect(delivered).toEqual([]);
    service.userActed('lead');
    await rest('lead');
    expect(delivered).toHaveLength(1);
  });

  it('ends and brings back all of it, but not one that had ended before', async () => {
    const { db, start, service, row } = setup();
    const [a, b] = [await start(['a']), await start(['b'])];
    db.update(sessions).set({ endedAt: 1 }).where(eq(sessions.id, b)).run();
    await service.leadEnded('lead');
    expect(row(a).ended_at).not.toBeNull();
    service.leadReopened('lead');
    expect(row(a).ended_at).toBeNull();
    expect(row(b).ended_at).not.toBeNull();
  });

  it('narrows running members with the lead', async () => {
    const { db, start, service, row } = setup();
    const a = await start(['a']);
    db.update(sessions).set({ permissionMode: 'default' }).where(eq(sessions.id, 'lead')).run();
    await service.modeChanged('lead');
    expect(row(a).permission_mode).toBe('default');
  });

  it('asks before more than was approved, and gives what the user left of it', async () => {
    const { start, service, rest, delivered } = setup(undefined, 1);
    await start(['a']);
    expect(() => service.propose('lead', { said: 'x', limit: 1 })).toThrow(/more of/);
    const asked = service.propose('lead', { said: 'x', limit: 4, forRole: 'Developer' });
    expect(service.summaryOf({ id: 'lead', ended_at: null } as SessionRow)?.waiting).toBe(1);
    service.answer('lead', asked.id, { approve: true, limit: 2 });
    await rest('lead');
    expect(delivered.at(-1)?.text).toMatch(/At most 2 members/);
    await start(['b']);
    await expect(start(['c'])).rejects.toThrow(/All 2/);
    expect(() => service.answer('lead', asked.id, { approve: true })).toThrow(/already/);
  });

  it('shows members as ordinary sessions once it is switched off', async () => {
    const { start, service, settings } = setup();
    const a = await start(['a']);
    expect(service.hides(a)).toBe(true);
    settings.crew_enabled = 'false';
    expect(service.hides(a)).toBe(false);
    expect(service.refuseEdit(a, '/srv/app/docs/a.md')).toBeNull();
    await expect(start(['b'])).rejects.toThrow(/switched off/);
  });

  it('goes from the database with its lead', async () => {
    const { db, start, service } = setup();
    await start(['a']);
    deleteSessions(db, ['lead']);
    expect(service.crew('lead')).toBeNull();
    expect(service.members('lead')).toEqual([]);
    expect(service.assignments('lead')).toEqual([]);
  });
});

it('takes the examples as they are, and a template of one\'s own per project', () => {
  const templates = new CrewTemplates(openDb(':memory:'));
  for (const example of EXAMPLE_TEMPLATES) expect(templates.create(example).ok).toBe(true);
  const own = templates.create({ ...EXAMPLE_TEMPLATES[0], name: 'Ours', scope: { kind: 'project', root: '/srv/app' } });
  expect(own.ok && own.value.scope).toMatchObject({ kind: 'project', name: 'app' });
  expect(templates.list('/srv/app').map((t) => t.name)).toEqual(['Ours', 'Brainstorming', 'Large feature']);
  expect(templates.list('/srv/other').map((t) => t.name)).toEqual(['Brainstorming', 'Large feature']);
  expect(templates.create({ ...EXAMPLE_TEMPLATES[0], limit: 0 }).ok).toBe(false);
});
