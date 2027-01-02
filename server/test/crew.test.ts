import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { crewStatus, type CrewRole } from '@orbital/shared/crew';
import type { SenderSession } from '@orbital/shared/sessionMessages';
import type { DeliveryOutcome } from '../src/api/delivery.js';
import { CONTROL_OPERATIONS } from '../src/control/catalog.js';
import { memberMode, memberModeAcross } from '../src/crew/rights.js';
import { CrewService, type LaunchMember } from '../src/crew/service.js';
import { CrewTemplates, EXAMPLE_TEMPLATES, agentFiles, checkRole } from '../src/crew/templates.js';
import { memberTools } from '../src/crew/tools.js';
import { orbitalTools } from '../src/runner/orbitalTools.js';
import type { DriverTools } from '../src/providers/types.js';
import { fenceOf, mayWrite, normalTerritory, outsideOf, overlapOf } from '../src/crew/territory.js';
import { openDb } from '../src/db/database.js';
import { crewMessages, sessionColumns, sessions } from '../src/db/schema.js';
import { CLAUDE_MODES } from '../src/providers/claude/modes.js';
import { CODEX_MODES } from '../src/providers/codex/modes.js';
import { countSweepable, deleteSessions, sweepSessions } from '../src/retention.js';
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

  it('reads alternatives and is not held up by many wildcards', () => {
    expect(write('src/web/a.ts', ['src/{api,web}'])).toBe(true);
    expect(write('src/docs/a.ts', ['src/{api,web}'])).toBe(false);
    const began = performance.now();
    expect(write(`${'a'.repeat(200)}.ts`, ['*a*a*a*a*a*a*a*a*z'])).toBe(false);
    expect(write(`${'d/'.repeat(100)}x.ts`, ['**/**/**/**/**/**/**/zz'])).toBe(false);
    expect(performance.now() - began).toBeLessThan(500);
  });

  it('takes one folder for one, however it is spelled', () => {
    expect(write('Docs/a.md', ['docs'])).toBe(true);
    expect(overlapOf(['docs'], ['Docs/api'])).not.toBeNull();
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

  it('is whole files and folders for a sandbox, and nothing it would read differently', () => {
    expect(fenceOf('/srv/app', ['src/api/**', 'docs/a.md', '.'])).toEqual({ ok: true, paths: ['/srv/app/src/api', '/srv/app/docs/a.md', '/srv/app'] });
    for (const pattern of ['src/*.ts', 'src/{a,b}', 'app/[id]', '.git/hooks']) expect(fenceOf('/srv/app', ['src', pattern])).toEqual({ ok: false, pattern });
    const base = mkdtempSync(join(homedir(), '.orbital-crew-test-'));
    mkdirSync(join(base, 'tree'));
    symlinkSync(base, join(base, 'tree', 'link'));
    try {
      expect(fenceOf(join(base, 'tree'), ['link/x']).ok).toBe(false);
      // A member can make a link where its paths are to be, to the rest of the tree.
      mkdirSync(join(base, 'tree', 'src'));
      symlinkSync('..', join(base, 'tree', 'src', 'new'));
      expect(fenceOf(join(base, 'tree'), ['src/new']).ok).toBe(false);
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
  it('on another agent is never freer than that one\'s usual, and a reader\'s changes nothing', () => {
    const across = (parent: string, mode: string | null, access: 'write' | 'read' = 'write') => memberModeAcross(CLAUDE_MODES, parent, CODEX_MODES, { access, mode });
    expect(across('bypassPermissions', ':danger-full-access')).toBe(':workspace');
    expect(across('acceptEdits', 'acceptEdits')).toBe(':workspace');
    expect(across('default', null)).toBe(':read-only');
    expect(across('plan', null)).toBe(':read-only');
    expect(across('bypassPermissions', null, 'read')).toBe(':read-only');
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
  const stopped: string[] = [];
  const waits = new Set<string>();
  const failures: string[] = [];
  const world: { launchFails: boolean; deliveryFails: boolean; outcome: DeliveryOutcome; unstarted: Set<string>; goneTo: string | null } =
    { launchFails: false, deliveryFails: false, outcome: 'sent', unstarted: new Set(), goneTo: null };
  const templates = new CrewTemplates(db);
  const service = new CrewService({
    db, templates, setting: (key) => settings[key],
    runner: {
      status: (id) => status.get(id), pendingDecision: (id) => decisions.get(id) ?? null,
      interrupt: (id) => { interrupted.push(id); status.set(id, 'needs_input'); return Promise.resolve(); },
      setPermissionMode: () => Promise.resolve(),
      stop: (id) => { stopped.push(id); status.delete(id); return Promise.resolve(); },
    },
    statusOf: (r) => (r.ended_at !== null ? 'ended' : status.get(r.id) ?? 'idle'),
    asks: (r) => decisions.has(r.id),
    describe: (id) => (row(id) as SessionRow | undefined) === undefined ? null : ({ id, title: id, provider: 'claude', providerName: 'Claude', tag: null }),
    workingDirOf: (r) => world.goneTo ?? r.cwd, modesOf: (provider) => (provider === 'codex' ? CODEX_MODES : CLAUDE_MODES), supports: (provider) => provider === 'claude',
    agents: () => [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }], nameOf: (provider) => (provider === 'codex' ? 'Codex' : 'Claude'),
    cannotJoin: (provider) => (provider === 'gone' ? 'This version of Orbital does not know the agent "gone".' : null), fencesAtStart: (provider) => provider === 'codex',
    waitsToGoOn: (id) => waits.has(id), dropWait: (id) => { waits.delete(id); }, setupOf: (id) => (world.unstarted.has(id) ? 'running' : null), refOf: () => 'main', hasBackgroundWork: () => false,
    publish: () => {}, failed: (_id, _doing, err) => { failures.push(String(err)); },
  });
  service.useHost({
    launch: (member) => {
      if (world.launchFails) return Promise.reject(new Error('no such model'));
      launched.push(member);
      add(member.id, { permissionMode: member.permissionMode, purpose: 'crew_member', cwd: member.cwd, provider: member.provider });
      status.set(member.id, 'working');
      return Promise.resolve();
    },
    deliver: (to, text, from) => {
      if (world.deliveryFails) return Promise.reject(new Error('gone'));
      if (world.outcome !== 'sent') return Promise.resolve(world.outcome);
      delivered.push({ to, text, from });
      status.set(to, 'working');
      return Promise.resolve(world.outcome);
    },
    end: (id) => { db.update(sessions).set({ endedAt: 1 }).where(eq(sessions.id, id)).run(); return Promise.resolve(); },
    reopen: (id) => { db.update(sessions).set({ endedAt: null }).where(eq(sessions.id, id)).run(); },
    discard: (id) => {
      if (!world.unstarted.has(id)) return false;
      deleteSessions(db, [id]);
      return true;
    },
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
  return { db, settings, add, row, status, decisions, launched, delivered, interrupted, stopped, waits, failures, world, templates, service, rest, start };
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

  it('keeps a member to the tree it was given, wherever it has gone', async () => {
    const { db, service, launched, world } = setup();
    await service.assign('lead', { role: 'Developer', title: 'T', text: 'x', place: 'own' });
    const id = launched[0].id;
    db.update(sessions).set({ cwd: '/srv/trees/dev' }).where(eq(sessions.id, id)).run();
    world.goneTo = '/srv/trees/other';
    expect(service.refuseEdit(id, '/srv/trees/dev/a.ts')).toBeNull();
    expect(service.refuseEdit(id, '/srv/trees/other/a.ts')).toMatch(/your own worktree/);
  });
});

describe('a member on another agent than its lead', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const coder = (more: Partial<CrewRole> = {}) => role({ name: 'Coder', provider: 'codex', ...more });

  it('starts on it with its own model and mode, and is told its paths as folders', async () => {
    const { db, start, launched, service } = setup([coder()]);
    db.update(sessions).set({ model: 'opus' }).where(eq(sessions.id, 'lead')).run();
    const id = await start(['src/api/**'], 'lead', 'Coder');
    expect(launched[0]).toMatchObject({ provider: 'codex', permissionMode: ':workspace' });
    expect(launched[0].model).toBeUndefined();
    expect(service.writesOnly(id)).toEqual(['/srv/app/src/api']);
    expect(service.status('lead')).toMatch(/Coder \(on Codex/);
  });

  it('is refused paths its sandbox cannot hold, and parts of a parent\'s it could not take from it', async () => {
    const { start, service } = setup([coder(), role({ name: 'Developer' })]);
    await expect(start(['src/*.ts'], 'lead', 'Coder')).rejects.toThrow(/whole folders and files only, not to src\/\*\.ts/);
    expect(service.members('lead')).toEqual([]);
    const id = await start(['src'], 'lead', 'Coder');
    await expect(start(['src/api'], id)).rejects.toThrow(/cannot be taken from you/);
  });

  it('starts anew before its next assignment, never in the paths of the last', async () => {
    const { start, service, status, stopped, delivered } = setup([coder()]);
    const id = await start(['src'], 'lead', 'Coder');
    service.report(id, 'done', 'ok');
    expect(service.writesOnly(id)).toEqual([]);
    await service.assign('lead', { member: 'Coder', title: 'Next', text: 'x', territory: ['docs'] });
    await vi.advanceTimersByTimeAsync(1000);
    // Its turn is not over: what is next waits, and nothing is cut off.
    expect([stopped, delivered.filter((d) => d.to === id)]).toEqual([[], []]);
    status.set(id, 'needs_input');
    service.settled(id, true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(stopped).toEqual([id]);
    expect(delivered.filter((d) => d.to === id)).toHaveLength(1);
    expect(service.writesOnly(id)).toEqual(['/srv/app/docs']);
  });

  it('keeps its paths from others until its process is gone, whatever it reported or became', async () => {
    const { start, service, status } = setup([coder(), role({ name: 'Developer' })]);
    const id = await start(['src'], 'lead', 'Coder');
    service.report(id, 'done', 'ok');
    await expect(start(['src/api'])).rejects.toThrow(/Coder is working in/);
    expect(service.refuseEdit('lead', '/srv/app/src/a.ts')).toMatch(/Coder is working there/);
    await service.assign('lead', { member: 'Coder', title: 'Next', text: 'x', territory: ['docs'] });
    const [role1, role2] = service.crew('lead')!.roles;
    await service.change('lead', { roles: [{ ...role1, access: 'read' }, role2] });
    await expect(start(['docs'])).rejects.toThrow(/Coder is working in/);
    status.set(id, 'needs_input');
    service.settled(id, true);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(start(['src', 'docs'])).resolves.toBeDefined();
  });

  it('gives a role without an agent the lead\'s, whoever starts it', async () => {
    const { db, start, launched } = setup([coder(), role({ name: 'Reviewer', access: 'read', model: 'opus' })]);
    db.update(sessions).set({ claudeDirId: 7 }).where(eq(sessions.id, 'lead')).run();
    const id = await start(['src'], 'lead', 'Coder');
    await start([], id, 'Reviewer');
    expect(launched[1]).toMatchObject({ provider: 'claude', model: 'opus', claudeDirId: 7, permissionMode: 'default' });
  });

  it('is narrowed with the lead, in its own agent\'s words', async () => {
    const { db, start, service, row } = setup([coder()]);
    const id = await start(['src'], 'lead', 'Coder');
    db.update(sessions).set({ permissionMode: 'default' }).where(eq(sessions.id, 'lead')).run();
    await service.modeChanged('lead');
    expect(row(id).permission_mode).toBe(':read-only');
  });

  it('is refused one nobody can be a member on', async () => {
    const { start } = setup([coder({ provider: 'gone' })]);
    await expect(start(['src'], 'lead', 'Coder')).rejects.toThrow(/does not know the agent/);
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

  it('hears of a member whose process ended in the middle of its turn', async () => {
    const { start, service, status, delivered } = setup();
    const a = await start(['a']);
    status.delete(a);
    service.exited(a);
    await vi.advanceTimersByTimeAsync(2000);
    expect(service.assignments('lead')[0].state).toBe('blocked');
    expect(delivered.at(-1)).toMatchObject({ to: 'lead', from: { crew: [{ kind: 'blocked' }] } });
  });

  it('does not take a member that waits for its login or a limit for finished', async () => {
    const { start, service, waits, rest } = setup();
    const a = await start(['a']);
    waits.add(a);
    await rest(a);
    expect(service.assignments('lead')[0].state).toBe('open');
  });

  it('is told when work did not reach a member', async () => {
    const { start, service, world, delivered, rest } = setup();
    const a = await start(['a']);
    service.report(a, 'done', 'ok');
    await rest(a);
    await rest('lead');
    world.outcome = 'folder_missing';
    await service.assign('lead', { member: 'Developer', title: 'More', text: 'x', territory: ['a'] });
    await vi.advanceTimersByTimeAsync(1000);
    world.outcome = 'sent';
    await rest('lead');
    expect(delivered.at(-1)).toMatchObject({ to: 'lead', from: { crew: [{ kind: 'blocked' }] } });
    expect(delivered.at(-1)?.text).toMatch(/folder no longer exists/);
  });

  it('is not held up by a message of a member that never started', async () => {
    const { start, service, world, delivered, rest } = setup();
    const [a, b] = [await start(['a']), await start(['b'])];
    world.unstarted.add(a);
    await service.userStopped('lead', a);
    service.report(b, 'done', 'x');
    await rest('lead');
    expect(delivered.at(-1)?.from.crew?.map((p) => p.kind)).toEqual(['stopped', 'result']);
  });

  it('learns after a restart who was cut off, once the user is back', async () => {
    const { start, service, status, delivered, rest } = setup();
    const a = await start(['a']);
    status.delete(a);
    service.tellOfCutOff();
    service.tellOfCutOff();
    await vi.advanceTimersByTimeAsync(2000);
    expect(delivered).toEqual([]);
    service.userActed('lead');
    await rest('lead');
    expect(delivered).toHaveLength(1);
    expect(delivered[0].text.match(/was cut off/g)).toHaveLength(1);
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

  it('pauses everybody, those who wait for the user or a limit too, until the user writes', async () => {
    const { start, service, status, decisions, waits, interrupted, delivered } = setup();
    const [asks, limited] = [await start(['a']), await start(['b'])];
    status.set(asks, 'needs_input');
    decisions.set(asks, {});
    status.set(limited, 'idle');
    waits.add(limited);
    await service.pause('lead', 'user');
    expect(interrupted).toEqual([asks]);
    expect(waits.size).toBe(0);
    decisions.clear();
    service.userActed('lead');
    await vi.advanceTimersByTimeAsync(1000);
    expect(service.crew('lead')?.paused).toBeNull();
    expect(delivered.map((d) => d.to).sort()).toEqual([asks, limited].sort());
  });

  it('stops members and their agents when Crew is switched off, and tells of it once it is back on', async () => {
    const { start, service, settings, interrupted, stopped, delivered, rest } = setup();
    const a = await start(['a']);
    settings.crew_enabled = 'false';
    await service.refit();
    expect([interrupted, stopped]).toEqual([[a], [a, 'lead']]);
    settings.crew_enabled = 'true';
    await service.refit();
    expect(service.assignments('lead')[0].state).toBe('open');
    service.userActed('lead');
    await rest('lead');
    expect(delivered[0].text).toMatch(/was cut off/);
  });

  it('ends twice and still brings everybody back', async () => {
    const { start, service, row } = setup();
    const a = await start(['a']);
    await service.leadEnded('lead');
    await service.leadEnded('lead');
    service.leadReopened('lead');
    expect(row(a).ended_at).toBeNull();
  });

  it('is swept only with its lead', async () => {
    const { db, start } = setup();
    const a = await start(['a']);
    const at = (id: string, lastAt: number) => db.update(sessions).set({ lastAt }).where(eq(sessions.id, id)).run();
    at(a, 1);
    at('lead', 100);
    expect(countSweepable(db, 50)).toBe(0);
    at(a, 100);
    at('lead', 1);
    expect(sweepSessions(db, 50, 200).sort()).toEqual([a, 'lead'].sort());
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

  it('takes the user\'s change of a running crew to its members and its lead', async () => {
    const { start, service, rest, delivered, row } = setup();
    const dev = await start(['src']);
    const [developer, reviewer] = service.crew('lead')!.roles;
    await service.change('lead', { limit: 2, roles: [{ ...developer, mode: 'default', instructions: 'Tests first.' }, role({ name: 'Tester' })] });
    expect(row(dev).permission_mode).toBe('default');
    expect(service.member(dev)?.role.instructions).toBe('Tests first.');
    await rest('lead');
    expect(delivered).toMatchObject([{ to: 'lead' }]);
    expect(delivered[0].text).toMatch(/Tester[\s\S]*At most 2 members/);
    expect(delivered[0].from.crew?.[0].brief).toBe(`+ Tester · − ${reviewer.name} · Developer changed · at most 2`);
    // The member reads it with the next thing it is told, and is not woken for it.
    service.send('lead', 'Developer', 'Go on.');
    await vi.advanceTimersByTimeAsync(1000);
    expect(delivered.at(-1)).toMatchObject({ to: dev });
    expect(delivered.at(-1)?.text).toMatch(/Tests first\.[\s\S]*Go on\./);
    await expect(start([], 'lead', reviewer.name)).rejects.toThrow(/Developer, Tester/);
    await start(['docs'], 'lead', 'Tester');
    await expect(start(['lib'])).rejects.toThrow(/All 2/);
  });

  it('leaves a member its agent and its mode when the role moves to another agent', async () => {
    const { start, service, row } = setup();
    const dev = await start(['src']);
    const [developer] = service.crew('lead')!.roles;
    await service.change('lead', { roles: [{ ...developer, provider: 'codex', mode: ':workspace', instructions: 'New.' }] });
    expect(row(dev).permission_mode).toBe('acceptEdits');
    expect(service.member(dev)?.role).toMatchObject({ provider: null, mode: null, instructions: 'New.' });
    expect(service.crew('lead')?.roles[0]).toMatchObject({ provider: 'codex', mode: ':workspace' });
  });

  it('has its members sum up sooner than the user\'s own sessions, unless the crew or the user says otherwise', async () => {
    const { start, service, rest, delivered } = setup();
    const dev = await start(['src']);
    expect(service.memberWindow('lead', 'full')).toBeNull();
    expect(service.memberWindow(dev, 'full')).toBe('200000');
    expect(service.memberWindow(dev, 'claude')).toBe('200000');
    expect(service.memberWindow(dev, '150000')).toBe('150000');
    await service.change('lead', { memberWindow: '400000' });
    expect(service.memberWindow(dev, 'full')).toBe('400000');
    await service.change('lead', { memberWindow: 'full' });
    expect(service.memberWindow(dev, 'claude')).toBe('claude');
    // The lead has nothing to do about it, so it takes no turn.
    await rest('lead');
    expect(delivered).toEqual([]);
    await expect(service.change('lead', { memberWindow: '12' })).rejects.toThrow(/memberWindow/);
    // A change from a client older than it keeps what was chosen.
    await service.change('lead', { limit: 3 });
    expect(service.setup('lead')?.memberWindow).toBe('full');
  });

  it('refuses a change that leaves no role or takes one name twice, and keeps the crew', async () => {
    const { service } = setup();
    const before = service.setup('lead');
    await expect(service.change('lead', { roles: [] })).rejects.toThrow(/at least one role/);
    await expect(service.change('lead', { roles: [role({ name: 'A' }), role({ name: 'a' })] })).rejects.toThrow(/two roles/);
    await expect(service.change('lead', { limit: 0 })).rejects.toThrow(/number from 1/);
    expect(service.setup('lead')).toEqual(before);
  });

  it('lets a member go with those under it, and frees its place and its paths', async () => {
    const { start, service, row, launched } = setup(undefined, 2);
    const dev = await start(['src']);
    await start(['src/api'], dev);
    await service.removeMember('lead', dev);
    expect(launched.map(({ id }) => row(id).ended_at !== null)).toEqual([true, true]);
    await expect(service.assign('lead', { member: 'Developer', title: 'T', text: 'x', territory: ['src'] })).rejects.toThrow(/let Developer go/);
    await expect(start(['src'])).resolves.toBeDefined();
    await expect(service.removeMember('lead', 'nobody')).rejects.toThrow(/no such member/);
  });

  it('hears of a member that ended its turn with a changed role still to be read', async () => {
    const { start, service, rest, delivered } = setup();
    const dev = await start(['src']);
    const [developer, reviewer] = service.crew('lead')!.roles;
    await service.change('lead', { roles: [{ ...developer, instructions: 'New.' }, reviewer] });
    await rest(dev);
    expect(service.assignments('lead')[0].state).toBe('done');
    await rest('lead');
    expect(delivered.some((d) => d.to === 'lead' && /sent no report/.test(d.text))).toBe(true);
  });

  it('wakes the member that waited for one the user removed, and ends one being started', async () => {
    const { start, service, rest, delivered, row, launched } = setup();
    const dev = await start(['src']);
    const child = await start(['src/api'], dev);
    await rest(dev);
    await service.removeMember('lead', child);
    await vi.advanceTimersByTimeAsync(1000);
    expect(delivered.at(-1)).toMatchObject({ to: dev });
    const late = start(['src/web'], dev);
    const [, refused] = await Promise.all([service.removeMember('lead', dev), late.then(() => null, (e: Error) => e.message)]);
    expect(refused).toMatch(/let you go/);
    expect(row(launched.at(-1)!.id).ended_at).not.toBeNull();
  });

  it('takes no change of a crew that is another by now, and doubles nothing a proposal brings', async () => {
    const { service } = setup();
    const read = service.setup('lead')!;
    const asked = service.propose('lead', { said: 'x', limit: 6, roles: [{ name: 'Tester', access: 'write' }] });
    await service.change('lead', { ...read, limit: 9, roles: [...read.roles, role({ name: 'Tester' })] });
    await expect(service.change('lead', { ...read, limit: 1 })).rejects.toThrow(/changed meanwhile/);
    service.answer('lead', asked.id, { approve: true });
    expect(service.crew('lead')).toMatchObject({ limit: 9 });
    expect(service.crew('lead')!.roles.map((r) => r.name)).toEqual(['Developer', 'Reviewer', 'Tester']);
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

it('reads the agents of a project, but follows none of its links out of it', () => {
  const base = mkdtempSync(join(homedir(), '.orbital-crew-test-'));
  const agents = join(base, 'app', '.claude', 'agents');
  mkdirSync(agents, { recursive: true });
  mkdirSync(join(base, 'app', '.git'));
  writeFileSync(join(base, 'secret'), 'token');
  symlinkSync(join(base, 'secret'), join(agents, 'leak.md'));
  symlinkSync('/dev/zero', join(agents, 'endless.md'));
  writeFileSync(join(agents, 'reviewer.md'), '---\nname: Reviewer\nmodel: inherit\n---\nRead it.\n');
  writeFileSync(join(agents, 'plain.md'), 'Just do it.');
  try {
    expect(agentFiles(join(base, 'none'), join(base, 'app')).map((a) => [a.name, a.instructions, a.model]))
      .toEqual([['plain', 'Just do it.', null], ['Reviewer', 'Read it.', null]]);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

it('gives a member no way around the one it works for, and no agent the switch', async () => {
  vi.useFakeTimers();
  const { start, service } = setup();
  const reviewer = await start([], 'lead', 'Reviewer');
  const given = orbitalTools(reviewer, { spawn: {}, keeper: {}, control: {}, getDeviceName: () => '', labsOn: () => true, extra: memberTools(service, reviewer) } as unknown as DriverTools);
  expect(given.tools.map((t) => t.name)).toEqual(['crew_status', 'crew_report']);
  expect(given.asksNobody).toBe(true);
  expect(CONTROL_OPERATIONS.find((o) => o.method === 'PATCH' && o.path === '/api/settings')?.deniedKeys?.('crew_enabled')).toBe(true);
  vi.useRealTimers();
});
