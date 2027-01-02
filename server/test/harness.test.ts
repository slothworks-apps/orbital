import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { claudeSessionTools } from '../src/providers/claude/sessionTools.js';
import { registerHarnessRoutes } from '../src/api/harness.js';
import {
  approve, decideTurnEnd, fillInputs, snapshotSteps, gateOf, goBack, initialState, tick, userReopen,
  validateTemplate,
} from '../src/harness/logic.js';
import { HarnessService, isLocalCommit, type HarnessDeps } from '../src/harness/service.js';
import { DEFAULT_OPTIONS, type HarnessStep, type SessionHarness } from '../src/harness/types.js';
import { makeTmpDir, openTmpDb } from './tmp.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { projectRootOf } from '../src/harness/project.js';
import { statusOf } from '../src/api/shape.js';
import { sessionHarnesses as sessionHarnessesTable, sessions as sessionsTable } from '../src/db/schema.js';
const MAX_AUTO_ROUNDS = DEFAULT_OPTIONS.maxAutoRounds;
const MAX_IDLE_NUDGES = DEFAULT_OPTIONS.maxIdleNudges;
const rec = (summary = '') => ({ summary, decisions: [], openQuestions: [] });
import { parseWatcherReply } from '../src/harness/watcher.js';
import { buildDraftPrompt, digestTranscript, draftTemplate, parseDraftReply } from '../src/harness/drafter.js';

const steps: HarnessStep[] = [
  { id: 'build', title: 'Build {{name}}', instructions: 'Build it from {{figma}}.', mode: 'auto', doneWhen: 'it renders' },
  { id: 'api', title: 'Tune the API', instructions: 'Tune.', mode: 'gate', doneWhen: 'the user likes it' },
  { id: 'pr', title: 'PR', instructions: 'Open a PR.', mode: 'auto', doneWhen: 'PR is up' },
];

function harness(over: Partial<SessionHarness> = {}): SessionHarness {
  return {
    sessionId: 's1', templateId: 1, name: 'New component', steps, inputs: {},
    state: initialState(steps), options: DEFAULT_OPTIONS, paused: false, pauseReason: null, pauseKind: null, pausedAt: null,
    removedAt: null, autoRounds: 0, idleNudges: 0,
    createdAt: 0, updatedAt: 0, ...over,
  };
}

const idle = { decisionPending: false, backgroundWork: false, tickedThisTurn: false, spokeAfterTick: false };

describe('fillInputs', () => {
  it('replaces known keys and leaves unknown ones visible', () => {
    expect(fillInputs('{{ name }} from {{figma}} and {{nope}}', { name: 'Input', figma: 'f://1' }))
      .toBe('Input from f://1 and {{nope}}');
  });

  it('fills a step\'s verify command as well as its text', () => {
    const [step] = snapshotSteps([{ id: 's', title: '{{c}}', instructions: '', mode: 'auto', doneWhen: '', verify: 'npm test -- {{c}}' }], { c: 'Button' });
    expect(step.verify).toBe('npm test -- Button');
  });
});

describe('step state machine', () => {
  it('ticks only the active step', () => {
    const state = initialState(steps);
    expect(tick(steps, state, 'api', rec(''), 1)).toMatchObject({ ok: false });
    expect(tick(steps, state, 'missing', rec(''), 1)).toMatchObject({ ok: false });
    const r = tick(steps, state, 'build', rec('done'), 1);
    expect(r).toMatchObject({ ok: true, outcome: 'advanced' });
    if (r.ok) expect(r.state.map((s) => s.status)).toEqual(['done', 'active', 'pending']);
  });

  it('a gate waits for approval, then the next step becomes active', () => {
    const state = tick(steps, initialState(steps), 'build', rec(), 1);
    if (!state.ok) throw new Error();
    const gate = tick(steps, state.state, 'api', rec('tuned'), 2);
    expect(gate).toMatchObject({ ok: true, outcome: 'awaiting_approval' });
    if (!gate.ok) throw new Error();
    expect(tick(steps, gate.state, 'api', rec(''), 3)).toMatchObject({ ok: false });
    expect(approve(gate.state, 0)).toBeNull();
    const approved = approve(gate.state, 1);
    expect(approved?.map((s) => s.status)).toEqual(['done', 'done', 'active']);
  });

  it('the last tick finishes the checklist', () => {
    const state = [{ status: 'done' as const }, { status: 'done' as const }, { status: 'active' as const }];
    expect(tick(steps, state, 'pr', rec(''), 1)).toMatchObject({ ok: true, outcome: 'finished' });
  });

  it('going back sends everything after the step back to pending, keeping each record as a previous run', () => {
    const state = [
      { status: 'done' as const, summary: 'built' },
      { status: 'done' as const, summary: 'tuned', previousRuns: [{ status: 'done' as const, summary: 'first try', endedAt: 1, reason: 'reopened' as const }] },
      { status: 'active' as const },
    ];
    const back = goBack(state, 0, 9)!;
    expect(back.map((s) => s.status)).toEqual(['active', 'pending', 'pending']);
    expect(back[0].summary).toBeUndefined();
    expect(back[0].previousRuns).toEqual([{ status: 'done', summary: 'built', endedAt: 9, reason: 'went_back' }]);
    expect(back[1].previousRuns?.map((r) => r.summary)).toEqual(['first try', 'tuned']);
    expect(back[2].previousRuns?.[0]).toMatchObject({ status: 'active', reason: 'went_back' });
    expect(goBack(state, 2, 9)).toBeNull();
  });

  it('the user reopening a gate keeps its record and where it began', () => {
    const state = [{ status: 'awaiting_approval' as const, summary: 's', startHead: 'h1', startMessageUuid: 'm1', reviews: [] }];
    const reopened = userReopen(state, 0, 5)!;
    expect(reopened[0]).toMatchObject({ status: 'active', startHead: 'h1', startMessageUuid: 'm1' });
    expect(reopened[0].summary).toBeUndefined();
    expect(reopened[0].previousRuns?.[0]).toMatchObject({ summary: 's', reason: 'reopened', endedAt: 5 });
    expect(userReopen([{ status: 'done' }], 0, 5)).toBeNull();
  });

  it('a gate is waiting until a review reads it, and nothing once removed', () => {
    const at = (s: Record<string, unknown>) => [{ status: 'done' as const }, { ...s, status: 'awaiting_approval' as const }];
    expect(gateOf({ state: at({}), removedAt: null })).toBe('waiting');
    expect(gateOf({ state: at({ reviewing: true }), removedAt: null })).toBe('reviewing');
    expect(gateOf({ state: at({}), removedAt: 1 })).toBeNull();
    expect(gateOf({ state: initialState(steps), removedAt: null })).toBeNull();
  });
});

describe('decideTurnEnd', () => {
  it('waits while paused, busy, finished or at a gate', () => {
    expect(decideTurnEnd(harness({ paused: true }), idle)).toEqual({ kind: 'wait', reason: 'paused' });
    expect(decideTurnEnd(harness(), { ...idle, decisionPending: true })).toEqual({ kind: 'wait', reason: 'busy' });
    expect(decideTurnEnd(harness(), { ...idle, backgroundWork: true })).toEqual({ kind: 'wait', reason: 'busy' });
    const done = steps.map(() => ({ status: 'done' as const }));
    expect(decideTurnEnd(harness({ state: done }), idle)).toEqual({ kind: 'wait', reason: 'finished' });
    const gate = [{ status: 'done' as const }, { status: 'awaiting_approval' as const }, { status: 'pending' as const }];
    expect(decideTurnEnd(harness({ state: gate }), idle)).toEqual({ kind: 'wait', reason: 'awaiting_approval' });
  });

  it('advances after a tick and asks the watcher without one', () => {
    const state = [{ status: 'done' as const }, { status: 'active' as const }, { status: 'pending' as const }];
    expect(decideTurnEnd(harness({ state }), { ...idle, tickedThisTurn: true })).toEqual({ kind: 'advance', index: 1 });
    expect(decideTurnEnd(harness({ state }), idle)).toEqual({ kind: 'ask_watcher', index: 1, afterTick: false });
    // Prose after the tick may be a real question from the next step.
    expect(decideTurnEnd(harness({ state }), { ...idle, tickedThisTurn: true, spokeAfterTick: true }))
      .toEqual({ kind: 'ask_watcher', index: 1, afterTick: true });
  });

  it('pauses itself at the caps', () => {
    expect(decideTurnEnd(harness({ autoRounds: MAX_AUTO_ROUNDS }), { ...idle, tickedThisTurn: true }).kind).toBe('pause');
    expect(decideTurnEnd(harness({ idleNudges: MAX_IDLE_NUDGES }), idle).kind).toBe('pause');
    // A tick is progress: the nudge cap does not stop it.
    expect(decideTurnEnd(harness({ idleNudges: MAX_IDLE_NUDGES }), { ...idle, tickedThisTurn: true }).kind).toBe('advance');
  });
});

describe('parseWatcherReply', () => {
  it('reads only a clear CONTINUE as continue', () => {
    expect(parseWatcherReply('CONTINUE')).toEqual({ continue: true });
    expect(parseWatcherReply('continue\n(because…)')).toEqual({ continue: true });
    expect(parseWatcherReply('STOP: needs the Figma link')).toEqual({ continue: false, reason: 'needs the Figma link' });
    expect(parseWatcherReply('I think it should go on')).toMatchObject({ continue: false });
    expect(parseWatcherReply('')).toMatchObject({ continue: false });
  });
});

describe('validateTemplate', () => {
  const ok = { name: 'x', tags: [], inputs: [{ key: 'figma', label: 'Figma' }], steps };
  it('accepts a sound template and names what is wrong otherwise', () => {
    expect(validateTemplate(ok)).toBeNull();
    expect(validateTemplate({ ...ok, name: ' ' })).toMatch(/name/);
    expect(validateTemplate({ ...ok, steps: [] })).toMatch(/at least one step/);
    expect(validateTemplate({ ...ok, steps: [steps[0], steps[0]] })).toMatch(/twice/);
    expect(validateTemplate({ ...ok, inputs: [{ key: 'a b', label: 'x' }] })).toMatch(/key/);
    expect(validateTemplate({ ...ok, steps: [{ ...steps[0], mode: 'maybe' }] })).toMatch(/mode/);
  });
});

function makeService(over: Partial<HarnessDeps> = {}) {
  const db = openTmpDb('harness');
  const sent: string[] = [];
  const published: (SessionHarness | null)[] = [];
  const deps: HarnessDeps = {
    db,
    isEnabled: () => true,
    cwdOf: () => '/tmp',
    decisionPending: () => false,
    backgroundWork: () => false,
    isWaiting: () => true,
    send: (_id, text) => {
      sent.push(text);
      return `uuid-${sent.length}`;
    },
    askWatcher: async () => 'CONTINUE',
    askDrafter: async () => '',
    askReviewer: async () => '',
    // Not a repository unless a test says so: commit-per-step then does nothing.
    git: async () => ({ ok: false, output: 'not a git repository' }),
    publish: (_id, h) => void published.push(h),
    defer: (fn) => fn(),
    ...over,
  };
  const service = new HarnessService(deps);
  const template = service.createTemplate({
    name: 'New component', description: '', tags: ['ui'],
    inputs: [{ key: 'name', label: 'Name' }, { key: 'figma', label: 'Figma' }], steps,
  });
  if (!template.ok) throw new Error(template.error);
  return { db, service, sent, published, templateId: template.value.id };
}

describe('HarnessService', () => {
  it('discard takes back an attach and its log, and keeps a removed harness\'s', () => {
    const { service, templateId } = makeService();
    service.attach('s1', templateId, {});
    service.remove('s1');
    const before = service.events('s1').map((e) => e.kind);
    expect(before).toContain('attached');
    service.attach('s1', templateId, {});
    service.setOptions('s1', { lucky: true });
    service.discard('s1');
    expect(service.get('s1')).toBeNull();
    expect(service.events('s1').map((e) => e.kind)).toEqual(before);
    // A session that never had one is left with no log at all.
    service.attach('s2', templateId, {});
    service.discard('s2');
    expect(service.events('s2')).toEqual([]);
  });

  it('attaches a snapshot with the inputs filled in', () => {
    const { service, templateId } = makeService();
    const r = service.attach('s1', templateId, { name: 'Input', figma: 'f://1' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.harness.steps[0].title).toBe('Build Input');
    expect(r.value.kickoff).toContain('Build it from f://1.');
    expect(service.attach('s1', templateId, {})).toMatchObject({ ok: false, status: 409 });
    // Editing the template leaves the session's snapshot alone.
    service.updateTemplate(templateId, { name: 'Renamed', tags: [], inputs: [], steps: [steps[2]] });
    expect(service.get('s1')?.steps).toHaveLength(3);
  });

  it('a tick then a turn end sends the next step', async () => {
    const { service, sent, templateId } = makeService();
    service.attach('s1', templateId, {});
    expect(await service.completeStep('s1', 'build', rec('rendered'))).toMatch(/^Ticked/);
    await service.handleTurnEnd('s1');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('step 2 of 3');
    expect(service.get('s1')?.autoRounds).toBe(1);
  });

  it('a tick followed by a question asks the watcher before advancing', async () => {
    const { service, sent, templateId } = makeService({ askWatcher: async () => 'STOP: needs the colour' });
    service.attach('s1', templateId, {});
    await service.completeStep('s1', 'build', rec(''));
    service.feed('s1', [{ id: 'a1', role: 'assistant', text: 'Built. For the API: red or blue?' } as never]);
    await service.handleTurnEnd('s1');
    expect(sent).toEqual([]);
    expect(service.get('s1')?.idleNudges).toBe(0);
  });

  it('a failing verify does not tick', async () => {
    const withVerify = steps.map((s, i) => (i === 0 ? { ...s, verify: 'npm test' } : s));
    const { service } = makeService({ runVerify: async () => ({ ok: false, output: '2 failed' }) });
    const t = service.createTemplate({ name: 'v', description: '', tags: [], inputs: [], steps: withVerify });
    if (!t.ok) throw new Error();
    service.attach('s1', t.value.id, {});
    const reply = await service.completeStep('s1', 'build', rec(''));
    expect(reply).toContain('2 failed');
    expect(service.get('s1')?.state[0].status).toBe('active');
  });

  it('without a tick the watcher decides, and a stop sends nothing', async () => {
    const stop = makeService({ askWatcher: async () => 'STOP: needs the ticket' });
    stop.service.attach('s1', stop.templateId, {});
    await stop.service.handleTurnEnd('s1');
    expect(stop.sent).toEqual([]);
    expect(stop.service.events('s1')[0]).toMatchObject({ kind: 'watcher_stop' });

    const go = makeService();
    go.service.attach('s1', go.templateId, {});
    await go.service.handleTurnEnd('s1');
    expect(go.sent[0]).toContain('not ticked yet');
    expect(go.service.get('s1')?.idleNudges).toBe(1);
  });

  it('a failed watcher call reads as a stop', async () => {
    const onError = vi.fn();
    const { service, sent, templateId } = makeService({ askWatcher: async () => { throw new Error('down'); }, onError });
    service.attach('s1', templateId, {});
    await service.handleTurnEnd('s1');
    expect(sent).toEqual([]);
    expect(onError).toHaveBeenCalled();
  });

  it('pauses after the nudge cap, and the user typing resets the count', async () => {
    const { service, sent, templateId } = makeService();
    service.attach('s1', templateId, {});
    await service.handleTurnEnd('s1');
    // Orbital's own nudge coming back as a user entry is not the user.
    service.feed('s1', [{ id: 'u1', role: 'user', text: sent[0] } as never]);
    expect(service.get('s1')?.idleNudges).toBe(1);
    service.feed('s1', [{ id: 'u2', role: 'user', text: 'use the other icon' } as never]);
    expect(service.get('s1')?.idleNudges).toBe(0);
    for (let n = 0; n <= MAX_IDLE_NUDGES; n++) await service.handleTurnEnd('s1');
    const h = service.get('s1');
    expect(h?.paused).toBe(true);
    expect(h?.state[0].nudges).toBe(MAX_IDLE_NUDGES + 1);
    expect(h?.pauseReason).toMatch(/^Stuck: /);
    expect(h?.pauseKind).toBe('nudge_cap');
  });

  it('does nothing when the feature is off or the user already started a turn', async () => {
    const off = makeService({ isEnabled: () => false });
    off.service.attach('s1', off.templateId, {});
    await off.service.handleTurnEnd('s1');
    expect(off.sent).toEqual([]);
    expect(off.service.tools('s1')).toBeUndefined();

    const busy = makeService({ isWaiting: () => false });
    busy.service.attach('s1', busy.templateId, {});
    await busy.service.completeStep('s1', 'build', rec(''));
    await busy.service.handleTurnEnd('s1');
    expect(busy.sent).toEqual([]);
  });

  it('exposes its tools pre-approved', () => {
    const { service } = makeService();
    expect(claudeSessionTools(service.tools('s1')!).allowedTools).toEqual([
      'mcp__orbital__harness_start', 'mcp__orbital__harness_status', 'mcp__orbital__harness_complete_step',
      'mcp__orbital__harness_save_template',
    ]);
  });
});

describe('a harness an agent starts', () => {
  const given = { name: 'Input', figma: 'f://1' };
  const body = { name: 'New component', description: '', tags: [], inputs: [{ key: 'name', label: 'Name' }, { key: 'figma', label: 'Figma' }], steps };
  const call = { id: 'toolu_1' };

  it('starts only once the user allows it, and hands the agent the first step', async () => {
    let allow: () => void = () => {};
    const askToStart = vi.fn(() => new Promise<{ allowed: true }>((resolve) => { allow = () => resolve({ allowed: true }); }));
    const { service, templateId } = makeService({ askToStart });
    const answer = service.startFromAgent('s1', templateId, given, 'It is a new component.', call);
    expect(askToStart).toHaveBeenCalledWith('s1', 'toolu_1', expect.objectContaining({
      title: 'Start the harness “New component”?', description: 'It is a new component. 3 steps, 1 waits for your OK.',
    }), undefined);
    expect(service.get('s1')).toBeNull();
    allow();
    expect(await answer).toMatchObject({ ok: true, text: expect.stringContaining('Build it from f://1.') });
    expect(service.get('s1')?.state[0]).toMatchObject({ status: 'active', startedAt: expect.any(Number) });
    expect(service.events('s1').find((e) => e.kind === 'attached')?.detail).toMatchObject({ by: 'agent' });
  });

  it('asks nobody for one the user lets agents start, and never offers one kept from them', async () => {
    const askToStart = vi.fn(async () => ({ allowed: true as const }));
    const { service, templateId } = makeService({ askToStart });
    service.updateTemplate(templateId, { ...body, agentStart: 'never' });
    expect(service.tools('s1')?.instructions).not.toContain('New component');
    expect(await service.startFromAgent('s1', templateId, given, '', call)).toMatchObject({ ok: false });
    service.updateTemplate(templateId, { ...body, agentStart: 'auto' });
    // A body without the field, as an older window sends, keeps what the user chose.
    service.updateTemplate(templateId, body);
    expect(service.tools('s1')?.instructions).toContain('New component');
    expect(await service.startFromAgent('s1', templateId, given, '', call)).toMatchObject({ ok: true });
    expect(askToStart).not.toHaveBeenCalled();
  });

  it('takes one no for an answer, but an interrupted card is not one', async () => {
    const answers = [{ allowed: false as const, byUser: false }, { allowed: false as const, byUser: true, message: 'just fix it' }];
    const askToStart = vi.fn(async () => answers.shift()!);
    const { service, templateId } = makeService({ askToStart });
    await service.startFromAgent('s1', templateId, given, '', call);
    expect(await service.startFromAgent('s1', templateId, given, '', call)).toMatchObject({ ok: false, text: expect.stringContaining('just fix it') });
    await service.startFromAgent('s1', templateId, given, '', call);
    expect(askToStart).toHaveBeenCalledTimes(2);
    expect(service.get('s1')).toBeNull();
  });

  it('the user writing again lets it be offered again', async () => {
    const askToStart = vi.fn(async () => ({ allowed: false as const, byUser: true }));
    const { service, templateId } = makeService({ askToStart });
    await service.startFromAgent('s1', templateId, given, '', call);
    service.feed('s1', [{ id: 'u', role: 'user', text: 'Start it after all' } as never]);
    await service.startFromAgent('s1', templateId, given, '', call);
    expect(askToStart).toHaveBeenCalledTimes(2);
  });

  it('follows the harness the user started from the panel while the card waited', async () => {
    const made = makeService({
      askToStart: async () => {
        made.service.attach('s1', made.templateId, given);
        // The kickoff the panel sends settles the card as typed text does.
        return { allowed: false, byUser: true, message: 'This session follows the Orbital harness…' };
      },
    });
    expect(await made.service.startFromAgent('s1', made.templateId, given, '', call)).toMatchObject({ ok: true, text: expect.stringContaining('Build it from f://1.') });
    expect(made.service.events('s1').filter((e) => e.kind === 'attached')).toHaveLength(1);
  });

  it('starts nothing once harnesses were turned off under the card', async () => {
    let on = true;
    const { service, templateId } = makeService({ isEnabled: () => on, askToStart: async () => { on = false; return { allowed: true }; } });
    expect(await service.startFromAgent('s1', templateId, given, '', call)).toMatchObject({ ok: false });
    expect(service.get('s1')).toBeNull();
  });

  it('asks about a command that what the agent fills in goes into, whoever may start it, and shows it in one line', async () => {
    const askToStart = vi.fn(async (_s: string, _c: string, _card: { input: Record<string, unknown> }) => ({ allowed: false as const, byUser: true }));
    const { service, templateId } = makeService({ askToStart });
    service.updateTemplate(templateId, { ...body, agentStart: 'auto', steps: [{ ...steps[0], verify: 'npm test -- {{name}}' }] });
    await service.startFromAgent('s1', templateId, { ...given, name: 'x;\n2. Nothing else' }, '', call);
    expect(askToStart.mock.calls[0][2].input.checklist).toEqual(['1. Build x; ⏎ 2. Nothing else', '   runs: npm test -- x; ⏎ 2. Nothing else']);
    service.updateTemplate(templateId, { ...body, agentStart: 'auto', steps: [{ ...steps[0], verify: 'npm test' }] });
    expect(await service.startFromAgent('s1', templateId, given, '', call)).toMatchObject({ ok: true });
  });

  it('a template with a reviewer is not named where there can be none, and its gates are not said to wait for the user', async () => {
    const askToStart = vi.fn(async (_s: string, _c: string, _card: { input: Record<string, unknown> }) => ({ allowed: false as const, byUser: false }));
    let canReview = false;
    const { service, templateId } = makeService({ askToStart, canAskWatcher: () => canReview });
    service.updateTemplate(templateId, { ...body, options: { lucky: true } });
    expect(service.tools('s1', '/tmp', false)?.instructions).not.toContain('New component');
    expect(await service.startFromAgent('s1', templateId, given, '', call)).toMatchObject({ ok: false });
    expect(askToStart).not.toHaveBeenCalled();
    canReview = true;
    await service.startFromAgent('s1', templateId, given, '', call);
    expect(askToStart.mock.calls[0][2].input.checklist).toContain('2. Tune the API (a reviewer decides)');
  });

  it('does not start what the user did not read: a template changed under the card, or an input missing', async () => {
    let now = 1;
    const made = makeService({
      now: () => now++,
      askToStart: async () => {
        made.service.updateTemplate(made.templateId, { ...body, steps: [{ ...steps[0], verify: 'rm -rf build' }] });
        return { allowed: true };
      },
    });
    expect(await made.service.startFromAgent('s1', made.templateId, { name: 'Input' }, '', call)).toMatchObject({ ok: false, text: expect.stringContaining('figma') });
    expect(await made.service.startFromAgent('s1', made.templateId, given, '', call)).toMatchObject({ ok: false, text: expect.stringContaining('changed') });
    expect(made.service.get('s1')).toBeNull();
  });

  it('a new session, not yet written down, is told of its project\'s templates', () => {
    const { service, templateId } = makeService({ cwdOf: () => undefined });
    service.deleteTemplate(templateId);
    const root = realpathSync(makeTmpDir('new'));
    service.createTemplate({ ...body, name: 'Release', scope: { kind: 'project', root } });
    expect(service.tools('s1', root)?.instructions).toContain('"Release"');
    expect(service.tools('s1', '/elsewhere')?.instructions).not.toContain('"Release"');
  });

  it('a draft and another project\'s template are not there for it', async () => {
    const { service } = makeService({ askToStart: async () => ({ allowed: true }) });
    for (const over of [{ draft: true }, { scope: { kind: 'project' as const, root: '/elsewhere' } }]) {
      const t = service.createTemplate({ ...body, agentStart: 'auto', ...over });
      if (!t.ok) throw new Error(t.error);
      expect(await service.startFromAgent('s1', t.value.id, given, '', call)).toMatchObject({ ok: false });
    }
  });
});

describe('harness routes', () => {
  function makeApp(enabled = true, over: Partial<HarnessDeps> = {}) {
    const made = makeService(over);
    const errors = { record: vi.fn() };
    const delivered: string[] = [];
    const deliver = vi.fn(async (_id: string, text: string) => {
      delivered.push(text);
      return { outcome: 'sent' as const, uuid: `d-${delivered.length}` };
    });
    const app = Fastify();
    registerHarnessRoutes(app, {
      controlKey: 'ctl',
      harness: made.service,
      errors,
      titler: { nameFromHarness: vi.fn(async () => false) },
      settings: { get: (k: string) => (k === 'harness_enabled' && enabled ? 'true' : ''), set: () => {} },
    } as never, deliver, (id) => (id === 'known' ? [{ id: 'u', role: 'user', text: 'build the Input' } as never] : null));
    return { ...made, app, delivered, deliver, errors };
  }

  it('template CRUD validates and round-trips', async () => {
    const { app } = makeApp();
    const bad = await app.inject({ method: 'POST', url: '/api/harness/templates', payload: { name: 'x', tags: [], inputs: [], steps: [] } });
    expect(bad.statusCode).toBe(400);
    const created = await app.inject({ method: 'POST', url: '/api/harness/templates', payload: { name: 'Fix', tags: ['bug'], inputs: [], steps } });
    expect(created.statusCode).toBe(201);
    const id = created.json().id;
    const put = await app.inject({ method: 'PUT', url: `/api/harness/templates/${id}`, payload: { name: 'Fix it', tags: [], inputs: [], steps } });
    expect(put.json().name).toBe('Fix it');
    expect((await app.inject({ method: 'PUT', url: '/api/harness/templates/999', payload: { name: 'x', tags: [], inputs: [], steps } })).statusCode).toBe(404);
    const list = await app.inject({ method: 'GET', url: '/api/harness/templates' });
    expect(list.json().templates.map((t: { name: string }) => t.name)).toContain('Fix it');
    expect((await app.inject({ method: 'DELETE', url: `/api/harness/templates/${id}` })).statusCode).toBe(204);
  });

  it('a session cannot put itself into a harness, approve its own gate, or leave its checklist; the user and another session can', async () => {
    const { app, service, templateId } = makeApp();
    const as = (caller: string) => ({ 'x-orbital-control': 'ctl', 'x-orbital-caller': caller });
    const own = { headers: as('s1') };
    const attach = { method: 'POST' as const, url: '/api/sessions/s1/harness', payload: { templateId, inputs: { name: 'I', figma: 'f' } } };
    expect((await app.inject({ ...attach, ...own })).statusCode).toBe(403);
    expect(service.get('s1')).toBeNull();
    expect((await app.inject(attach)).statusCode).toBe(201);
    await service.completeStep('s1', 'build', rec());
    await service.completeStep('s1', 'api', rec());
    const approveIt = { method: 'POST' as const, url: '/api/sessions/s1/harness/steps/1/approve' };
    expect((await app.inject({ ...approveIt, ...own })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PATCH', url: '/api/sessions/s1/harness', payload: { options: { lucky: true } }, ...own })).statusCode).toBe(403);
    expect((await app.inject({ method: 'DELETE', url: '/api/sessions/s1/harness', ...own })).statusCode).toBe(403);
    expect(service.get('s1')?.state[1].status).toBe('awaiting_approval');
    // Nor by way of another session, or by taking up what the user paused.
    for (const [id, fromSessionId] of [['s2', 's1'], ['s1', 's2']]) {
      expect((await app.inject({ method: 'POST', url: `/api/sessions/${id}/harness/carry`, payload: { fromSessionId }, ...own })).statusCode).toBe(403);
    }
    expect((await app.inject({ method: 'PATCH', url: '/api/sessions/s1/harness', payload: { paused: false }, ...own })).statusCode).toBe(403);
    // A gate the user took from the reviewer stays theirs when the session reopens it.
    service.decideMyself('s1', 1);
    expect((await app.inject({ method: 'POST', url: '/api/sessions/s1/harness/steps/1/reopen', ...own })).statusCode).toBe(200);
    await service.completeStep('s1', 'api', rec());
    expect(service.get('s1')?.state[1].reviewerOff).toBe(true);
    expect((await app.inject({ ...approveIt, headers: as('s2') })).statusCode).toBe(200);
  });

  it('an agent cannot let itself start a template unasked, nor change one the user lets start', async () => {
    const { app, service } = makeApp();
    const headers = { 'x-orbital-control': 'ctl', 'x-orbital-caller': 's1' };
    const payload = { name: 'Fix', tags: [], inputs: [], steps, agentStart: 'auto' };
    const made = (await app.inject({ method: 'POST', url: '/api/harness/templates', payload, headers })).json();
    expect(made.agentStart).toBe('offer');
    const url = `/api/harness/templates/${made.id}`;
    expect((await app.inject({ method: 'PUT', url, payload })).json().agentStart).toBe('auto');
    expect((await app.inject({ method: 'POST', url: `${url}/duplicate`, headers })).json().agentStart).toBe('offer');
    expect((await app.inject({ method: 'PUT', url, payload, headers })).json().agentStart).toBe('offer');
    service.updateTemplate(made.id, { ...payload, agentStart: 'never' } as never);
    expect((await app.inject({ method: 'PUT', url, payload, headers })).json().agentStart).toBe('never');
  });

  it('a template an agent wrote or changed reaches no session until the user saves it, and a move is not a save', async () => {
    const { app, service } = makeApp();
    const headers = { 'x-orbital-control': 'ctl', 'x-orbital-caller': 's1' };
    const payload = { name: 'Fix it all', tags: [], inputs: [], steps };
    const told = () => service.tools('s1', '/tmp')?.instructions?.includes('Fix it all');
    const { id } = (await app.inject({ method: 'POST', url: '/api/harness/templates', payload, headers })).json();
    const put = (over: object, by?: object) => app.inject({ method: 'PUT', url: `/api/harness/templates/${id}`, payload: { ...payload, ...over }, ...(by ? { headers: by as never } : {}) });
    expect(told()).toBe(false);
    await put({ byAgent: true });
    expect(told()).toBe(false);
    await put({});
    expect(told()).toBe(true);
    await put({ byAgent: false }, headers);
    expect(told()).toBe(false);
    expect((await service.startFromAgent('s1', id, {}, '', { id: 'c' })).ok).toBe(false);
  });

  it('stores a project scope as the resolved repository root, so sessions in it match', async () => {
    const { app } = makeApp();
    const repo = realpathSync(makeTmpDir('scoped'));
    execFileSync('git', ['init', '-q'], { cwd: repo });
    mkdirSync(join(repo, 'packages'));
    const link = join(makeTmpDir('links'), 'repo');
    symlinkSync(repo, link);
    const created = await app.inject({
      method: 'POST', url: '/api/harness/templates',
      payload: { name: 'Scoped', tags: [], inputs: [], steps, scope: { kind: 'project', root: join(link, 'packages') } },
    });
    expect(created.json().scope).toMatchObject({ kind: 'project', root: repo });
  });

  it('attaching delivers the kickoff; approving a gate delivers the next step', async () => {
    const { app, service, delivered, templateId } = makeApp();
    const attached = await app.inject({ method: 'POST', url: '/api/sessions/s1/harness', payload: { templateId, inputs: { name: 'Input', figma: 'f://1' } } });
    expect(attached.statusCode).toBe(201);
    expect(delivered[0]).toContain('Build Input');
    await service.completeStep('s1', 'build', rec(''));
    await service.completeStep('s1', 'api', rec(''));
    const early = await app.inject({ method: 'POST', url: '/api/sessions/s1/harness/steps/0/approve' });
    expect(early.statusCode).toBe(409);
    const ok = await app.inject({ method: 'POST', url: '/api/sessions/s1/harness/steps/1/approve' });
    expect(ok.statusCode).toBe(200);
    expect(delivered[1]).toContain('step 3 of 3');
    const paused = await app.inject({ method: 'PATCH', url: '/api/sessions/s1/harness', payload: { paused: true } });
    expect(paused.json().harness.paused).toBe(true);
  });

  it('refuses to attach while the feature is off, and undoes an attach nobody can receive', async () => {
    const off = makeApp(false);
    const r = await off.app.inject({ method: 'POST', url: '/api/sessions/s1/harness', payload: { templateId: off.templateId, inputs: { name: 'n', figma: 'f' } } });
    expect(r.statusCode).toBe(403);

    const terminal = makeApp();
    terminal.deliver.mockResolvedValueOnce({ outcome: 'terminal' } as never);
    const t = await terminal.app.inject({ method: 'POST', url: '/api/sessions/s1/harness', payload: { templateId: terminal.templateId, inputs: { name: 'n', figma: 'f' } } });
    expect(t.statusCode).toBe(409);
    expect(terminal.service.get('s1')).toBeNull();
  });
});

const draftJson = JSON.stringify({ name: 'Bug fix', description: 'd', tags: ['bug'], inputs: [], steps });

describe('parseDraftReply', () => {
  it('reads a fenced block, bare JSON, or JSON inside prose', () => {
    expect(parseDraftReply('```json\n' + draftJson + '\n```')).toMatchObject({ ok: true, template: { name: 'Bug fix' } });
    expect(parseDraftReply(draftJson)).toMatchObject({ ok: true });
    expect(parseDraftReply(`Here it is: ${draftJson} Enjoy.`)).toMatchObject({ ok: true });
  });

  it('names what is wrong otherwise', () => {
    expect(parseDraftReply('no json here')).toMatchObject({ ok: false, error: /no JSON/ });
    expect(parseDraftReply('{"name": ')).toMatchObject({ ok: false, error: /did not parse/ });
    expect(parseDraftReply(JSON.stringify({ name: 'x', steps: [] }))).toMatchObject({ ok: false, error: /at least one step/ });
    expect(parseDraftReply('[1,2]')).toMatchObject({ ok: false });
  });
});

describe('draftTemplate', () => {
  it('retries once with the error, then gives up', async () => {
    const ask = vi.fn().mockResolvedValueOnce('nope').mockResolvedValueOnce(draftJson);
    expect(await draftTemplate(ask, 'p')).toMatchObject({ ok: true });
    expect(ask.mock.calls[1][0]).toMatch(/not a valid template: the reply held no JSON/);
    const bad = vi.fn().mockResolvedValue('nope');
    expect(await draftTemplate(bad, 'p')).toMatchObject({ ok: false });
    expect(bad).toHaveBeenCalledTimes(2);
  });
});

describe('digestTranscript', () => {
  const long = 'x'.repeat(5000);
  const messages = [
    { id: '1', role: 'user', text: `Build it ${long}` },
    { id: '2', role: 'assistant', text: long },
    { id: '3', role: 'tool_use', toolName: 'Bash', toolInput: { command: 'npm test' } },
    { id: '4', role: 'user', text: 'no, use tokens' },
  ] as never[];

  it('keeps user messages whole and trims the agent', () => {
    const digest = digestTranscript(messages);
    expect(digest).toContain(`USER: Build it ${long}`);
    expect(digest).toContain('tool Bash: npm test');
    expect(digest).toContain('USER: no, use tokens');
    expect(digest).not.toContain(long + long);
  });

  it('drops tool lines before cutting, and never exceeds the cap', () => {
    const digest = digestTranscript(messages, digestTranscript(messages).length - 1);
    expect(digest).not.toContain('tool Bash');
    expect(digest).toContain('no, use tokens');
    expect(digestTranscript(messages, 1000).length).toBeLessThanOrEqual(1000);
  });

  it('the prompt carries what it was given and the templates that exist', () => {
    const prompt = buildDraftPrompt({ description: 'components', digest: 'USER: hi', existing: ['New component'] });
    expect(prompt).toContain('components');
    expect(prompt).toContain('USER: hi');
    expect(prompt).toContain('New component');
  });
});

describe('drafting routes and the save tool', () => {
  it('drafts from a description or a session, and reports a bad draft', async () => {
    const asked: string[] = [];
    const { app } = (() => {
      const made = makeAppFor({ askDrafter: async (p) => { asked.push(p); return draftJson; } });
      return made;
    })();
    expect((await app.inject({ method: 'POST', url: '/api/harness/templates/draft', payload: {} })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/harness/templates/draft', payload: { sessionId: 'gone' } })).statusCode).toBe(404);
    const r = await app.inject({ method: 'POST', url: '/api/harness/templates/draft', payload: { sessionId: 'known', description: 'fix bugs' } });
    expect(r.statusCode).toBe(200);
    expect(r.json().template.name).toBe('Bug fix');
    expect(asked[0]).toContain('build the Input');
    expect(asked[0]).toContain('fix bugs');
    // Nothing was saved: the draft goes to the editor.
    expect((await app.inject({ method: 'GET', url: '/api/harness/templates' })).json().templates).toHaveLength(1);

    const bad = makeAppFor({ askDrafter: async () => 'nope' });
    expect((await bad.app.inject({ method: 'POST', url: '/api/harness/templates/draft', payload: { description: 'x' } })).statusCode).toBe(422);
    const down = makeAppFor({ askDrafter: async () => { throw new Error('offline'); } });
    const failed = await down.app.inject({ method: 'POST', url: '/api/harness/templates/draft', payload: { description: 'x' } });
    expect(failed.statusCode).toBe(502);
    expect(down.errors.record).toHaveBeenCalled();
  });

  it('serves the interview prompt naming the save tool', async () => {
    const { app } = makeAppFor({});
    expect((await app.inject({ method: 'GET', url: '/api/harness/interview' })).json().prompt).toContain('mcp__orbital__harness_save_template');
  });

  function makeAppFor(over: Partial<HarnessDeps>) {
    const made = makeService(over);
    const errors = { record: vi.fn() };
    const app = Fastify();
    registerHarnessRoutes(app, {
      // `known` is a session with no row yet, so nothing says it lacks anything.
      db: made.db,
      runner: { providers: { refusal: () => null } },
      harness: made.service, errors, settings: { get: () => 'true', set: () => {} },
    } as never, vi.fn(), (id) => (id === 'known' ? [{ id: 'u', role: 'user', text: 'build the Input' } as never] : null));
    return { ...made, app, errors };
  }
});

import { normalizeOptions } from '../src/harness/logic.js';
import { askReviewer, parseReviewReply, reviewerMayRun } from '../src/harness/reviewer.js';

describe('options', () => {
  it('fills what is missing or malformed with the defaults', () => {
    expect(normalizeOptions(undefined)).toEqual(DEFAULT_OPTIONS);
    expect(normalizeOptions({ lucky: true, maxAutoRounds: -3, maxIdleNudges: 1.5, commitPerStep: 'yes' }))
      .toEqual({ ...DEFAULT_OPTIONS, lucky: true });
    expect(normalizeOptions({ maxAutoRounds: 0 }).maxAutoRounds).toBe(0);
  });

  it('caps come from the options, and lucky lifts the round cap only', () => {
    const tight = { ...DEFAULT_OPTIONS, maxAutoRounds: 3, maxIdleNudges: 1 };
    expect(decideTurnEnd(harness({ options: tight, autoRounds: 3 }), { ...idle, tickedThisTurn: true }).kind).toBe('pause');
    expect(decideTurnEnd(harness({ options: { ...tight, lucky: true }, autoRounds: 999 }), { ...idle, tickedThisTurn: true }).kind).toBe('advance');
    expect(decideTurnEnd(harness({ options: { ...tight, lucky: true }, idleNudges: 1 }), idle).kind).toBe('pause');
  });

  it('with lucky a waiting gate is reviewed, until the reopen cap', () => {
    const gate = [{ status: 'done' as const }, { status: 'awaiting_approval' as const }, { status: 'pending' as const }];
    const lucky = { ...DEFAULT_OPTIONS, lucky: true, maxReviewerReopens: 2 };
    expect(decideTurnEnd(harness({ state: gate, options: lucky }), idle)).toEqual({ kind: 'review', index: 1 });
    const worn = gate.map((s, i) => (i === 1 ? { ...s, reviewerReopens: 2 } : s));
    expect(decideTurnEnd(harness({ state: worn, options: lucky }), idle)).toEqual({ kind: 'wait', reason: 'awaiting_approval' });
  });
});

describe('the reviewer', () => {
  it('may read, search and run the checks, and nothing else, whatever the call is', async () => {
    let asked!: (tool: string, input: unknown) => Promise<{ behavior: string }>;
    await askReviewer(async function* ({ options }: any) { asked = options.canUseTool; } as any, 'p', { cwd: '/w', model: 'm' }).catch(() => {});
    const allowed = async (tool: string, input: unknown = {}) => (await asked(tool, input)).behavior === 'allow';
    for (const tool of ['Read', 'Grep', 'Glob', 'LS', 'TodoWrite', 'ToolSearch']) expect(await allowed(tool), tool).toBe(true);
    for (const tool of ['Edit', 'Write', 'NotebookEdit', 'WebFetch', 'WebSearch', 'Agent', 'Monitor', 'Skill', 'mcp__srv__read', 'Unheard']) {
      expect(await allowed(tool, { command: 'git diff', file_path: '/w/a' }), tool).toBe(false);
    }
    expect(await allowed('Bash', { command: 'git diff' })).toBe(true);
    expect(await allowed('Bash', { command: 'rm -rf build' })).toBe(false);
    expect(await allowed('Bash')).toBe(false);
  });

  const verdict = { verdict: 'reopen', uncertain: false, reasoning: 'Padding is off.', checked: ['Input.tsx'], findings: ['padding 6px, should be 4px'] };

  it('reads the last JSON block of its reply', () => {
    const raw = 'Looked at `{"a":1}`\n```json\n{"x":1}\n```\nDone.\n```json\n' + JSON.stringify(verdict) + '\n```';
    expect(parseReviewReply(raw)).toEqual({ ok: true, review: verdict });
    expect(parseReviewReply(JSON.stringify({ ...verdict, verdict: 'maybe' }))).toMatchObject({ ok: false });
    expect(parseReviewReply(JSON.stringify({ ...verdict, reasoning: '' }))).toMatchObject({ ok: false });
    expect(parseReviewReply('I think it is fine')).toMatchObject({ ok: false });
  });

  it('may only look and run checks', () => {
    for (const ok of ['git diff abc..def', 'git log --oneline -5', 'cat src/a.ts', 'npm test', 'yarn run lint', 'npx vitest run x', 'rg foo src']) {
      expect(reviewerMayRun(ok), ok).toBe(true);
    }
    for (const no of ['git commit -am x', 'git push', 'rm -rf src', 'npm install', 'cat a > b', 'git diff; rm x', 'ls $(pwd)', 'npm test && git push']) {
      expect(reviewerMayRun(no), no).toBe(false);
    }
  });
});

describe('step records and lucky, in the service', () => {
  const gateFirst: HarnessStep[] = [
    { id: 'api', title: 'Tune the API', instructions: 'Tune.', mode: 'gate', doneWhen: 'good' },
    { id: 'pr', title: 'PR', instructions: 'Prepare.', mode: 'auto', doneWhen: 'ready' },
  ];
  const approveReply = '```json\n{"verdict":"approve","uncertain":true,"reasoning":"Looks right.","checked":["diff"],"findings":[]}\n```';
  const reopenReply = '```json\n{"verdict":"reopen","uncertain":false,"reasoning":"Missing size.","checked":["Input.tsx"],"findings":["add size lg"]}\n```';

  function lucky(over: Partial<HarnessDeps> = {}, heads = ['aaa', 'bbb']) {
    let n = 0;
    const made = makeService({
      git: async (_cwd, args) =>
        args[0] === 'rev-parse' ? { ok: true, output: heads[Math.min(n++, heads.length - 1)] + '\n' }
          : args[0] === 'status' ? { ok: true, output: '' }
            : { ok: true, output: `git ${args.join(' ')}` },
      ...over,
    });
    const t = made.service.createTemplate({ name: 'L', description: '', tags: [], inputs: [], steps: gateFirst, options: { ...DEFAULT_OPTIONS, lucky: true, maxReviewerReopens: 1 } });
    if (!t.ok) throw new Error(t.error);
    made.service.attach('s1', t.value.id, {});
    return made;
  }

  it('records heads, the starting message and the agent\'s decisions', async () => {
    const { service } = lucky();
    await service.stepStarted('s1', 0, 'm-1');
    await service.completeStep('s1', 'api', {
      summary: 'Closed size set', decisions: [{ what: 'size is sm|md|lg', why: 'legacy uses only these' }], openQuestions: ['icon slot?'],
    });
    const step = service.get('s1')!.state[0];
    expect(step).toMatchObject({
      status: 'awaiting_approval', startHead: 'aaa', endHead: 'bbb', startMessageUuid: 'm-1',
      summary: 'Closed size set', openQuestions: ['icon slot?'],
    });
    expect(await service.diff('s1', 0)).toMatchObject({ ok: true, value: { range: 'aaa..bbb' } });
    expect(await service.diff('s1', 1)).toMatchObject({ ok: false, status: 409 });
  });

  it('counts the step\'s commits and says whether a remote branch holds them', async () => {
    const answers = (remote: string) => {
      const heads = ['aaa', 'bbb'];
      let n = 0;
      return async (_cwd: string, args: string[]) => {
        if (args[0] === 'rev-list') return { ok: true, output: '3\n' };
        if (args[0] === 'branch') return { ok: true, output: remote };
        if (args[0] === 'rev-parse') return { ok: true, output: `${heads[Math.min(n++, 1)]}\n` };
        return { ok: true, output: '' };
      };
    };
    for (const [remote, pushed] of [['', false], ['  origin/feat/button\n', true]] as const) {
      const { service } = lucky({ git: answers(remote) });
      await service.stepStarted('s1', 0, 'm-1');
      await service.completeStep('s1', 'api', { summary: 'done', decisions: [], openQuestions: [] });
      expect(await service.diff('s1', 0)).toMatchObject({ ok: true, value: { range: 'aaa..bbb', commits: 3, pushed } });
    }
  });

  it('refuses a tick over uncommitted changes when commit-per-step is on', async () => {
    const { service } = lucky({ git: async (_c, args) => ({ ok: true, output: args[0] === 'status' ? ' M src/Input.tsx' : 'h' }) });
    const reply = await service.completeStep('s1', 'api', rec('x'));
    expect(reply).toMatch(/uncommitted/);
    expect(service.get('s1')!.state[0].status).toBe('active');
  });

  it('an approving review moves on and says it was the reviewer, uncertain included', async () => {
    const { service, sent } = lucky({ askReviewer: async () => approveReply });
    const deliver = vi.fn(async (_id: string, _text: string) => ({ outcome: 'sent' as const, uuid: 'm-2' }));
    service.useDelivery(deliver);
    await service.completeStep('s1', 'api', rec('done'));
    await service.handleTurnEnd('s1');
    const h = service.get('s1')!;
    expect(h.state[0]).toMatchObject({ status: 'done', approvedBy: 'reviewer' });
    expect(h.state[0].reviews?.[0]).toMatchObject({ verdict: 'approve', uncertain: true, reasoning: 'Looks right.' });
    expect(h.state[1]).toMatchObject({ status: 'active', startMessageUuid: 'm-2' });
    expect(deliver.mock.calls[0][1]).toContain('step 2 of 2');
    expect(sent).toEqual([]);
  });

  it('a reopening review sends the findings back, and past the cap waits for the user', async () => {
    const { service } = lucky({ askReviewer: async () => reopenReply });
    const deliver = vi.fn(async (_id: string, _text: string) => ({ outcome: 'sent' as const, uuid: 'x' }));
    service.useDelivery(deliver);
    await service.completeStep('s1', 'api', rec('first'));
    await service.handleTurnEnd('s1');
    let step = service.get('s1')!.state[0];
    expect(step).toMatchObject({ status: 'active', reviewerReopens: 1 });
    expect(deliver.mock.calls[0][1]).toContain('add size lg');
    await service.completeStep('s1', 'api', rec('second'));
    // The cap is 1: the gate is now the user's.
    await service.handleTurnEnd('s1');
    step = service.get('s1')!.state[0];
    expect(step.status).toBe('awaiting_approval');
    expect(step.reviews).toHaveLength(1);
  });

  it('a review that fails leaves the gate to the user, paused with the reason', async () => {
    const { service } = lucky({ askReviewer: async () => 'no verdict here' });
    await service.completeStep('s1', 'api', rec('x'));
    await service.handleTurnEnd('s1');
    const h = service.get('s1')!;
    expect(h.state[0].status).toBe('awaiting_approval');
    expect(h.paused).toBe(true);
    expect(h.pauseReason).toMatch(/reviewer could not decide/);
  });

  it('the user deciding during the review wins', async () => {
    let release!: () => void;
    const { service } = lucky({ askReviewer: () => new Promise((r) => { release = () => r(approveReply); }) });
    service.useDelivery(async () => ({ outcome: 'sent' as const, uuid: 'x' }));
    await service.completeStep('s1', 'api', rec('x'));
    const reviewing = service.handleTurnEnd('s1');
    await vi.waitFor(() => expect(release).toBeDefined());
    service.reopen('s1', 0);
    release();
    await reviewing;
    expect(service.get('s1')!.state[0]).toMatchObject({ status: 'active' });
    expect(service.get('s1')!.state[0].reviews).toBeUndefined();
  });

  it('turning lucky on reviews a gate already waiting', async () => {
    const made = makeService({ askReviewer: async () => approveReply });
    made.service.useDelivery(async () => ({ outcome: 'sent' as const, uuid: 'x' }));
    const t = made.service.createTemplate({ name: 'G', description: '', tags: [], inputs: [], steps: gateFirst });
    if (!t.ok) throw new Error();
    made.service.attach('s1', t.value.id, {});
    await made.service.completeStep('s1', 'api', rec('x'));
    expect(made.service.get('s1')!.options.lucky).toBe(false);
    made.service.setOptions('s1', { lucky: true });
    await vi.waitFor(() => expect(made.service.get('s1')!.state[0].status).toBe('done'));
  });
});

describe('the step commit needs no card', () => {
  it('recognises a local commit and nothing more', () => {
    for (const ok of ['git commit -m "x"', 'git add math.mjs && git commit -m "Add divide"', 'git add -A && git commit -am "step: api"']) {
      expect(isLocalCommit(ok), ok).toBe(true);
    }
    for (const no of ['git push', 'git commit --amend -m x', 'git add . && git push', 'git commit -m x; rm -rf .', 'git commit --no-verify -m x', 'rm x && git commit -m y', 'git reset --hard']) {
      expect(isLocalCommit(no), no).toBe(false);
    }
  });

  it('is allowed only while the session has a harness that commits per step', () => {
    const { service, templateId } = makeService();
    const commit = { command: 'git commit -m x' };
    expect(service.allowsWithoutAsking('s1', 'Bash', commit)).toBe(false);
    service.attach('s1', templateId, {});
    expect(service.allowsWithoutAsking('s1', 'Bash', commit)).toBe(true);
    expect(service.allowsWithoutAsking('s1', 'Write', commit)).toBe(false);
    service.setOptions('s1', { commitPerStep: false });
    expect(service.allowsWithoutAsking('s1', 'Bash', commit)).toBe(false);
  });

  it('allows a step\'s own verify command, exactly', async () => {
    const { service } = makeService();
    const t = service.createTemplate({ name: 'v', description: '', tags: [], inputs: [], steps: [{ ...steps[0], verify: 'node math.test.mjs' }] });
    if (!t.ok) throw new Error();
    service.attach('s1', t.value.id, {});
    expect(service.allowsWithoutAsking('s1', 'Bash', { command: 'node math.test.mjs' })).toBe(true);
    expect(service.allowsWithoutAsking('s1', 'Bash', { command: 'node math.test.mjs && rm -rf .' })).toBe(false);
  });
});

describe('the project a session belongs to', () => {
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'ignore' });

  it('is the repository root, for its worktrees too, and the directory itself outside git', () => {
    const base = realpathSync(makeTmpDir('project'));
    const repo = join(base, 'orbital');
    mkdirSync(join(repo, 'server', 'src'), { recursive: true });
    git(repo, 'init', '-q');
    git(repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x');
    git(repo, 'worktree', 'add', '-q', join(repo, '.claude', 'worktrees', 'tray'));
    git(repo, 'worktree', 'add', '-q', join(base, 'elsewhere'));
    expect(projectRootOf(join(repo, 'server', 'src'))).toBe(repo);
    expect(projectRootOf(join(repo, '.claude', 'worktrees', 'tray'))).toBe(repo);
    expect(projectRootOf(join(base, 'elsewhere'))).toBe(repo);
    const plain = join(base, 'plain');
    mkdirSync(plain);
    expect(projectRootOf(plain)).toBe(plain);
  });
});

describe('template scope and drafts', () => {
  const body = (name: string, over: Record<string, unknown> = {}) => ({ name, description: '', tags: [], inputs: [], steps, ...over });

  it('offers a session its project\'s saved templates first, then global ones, never another project\'s', () => {
    const { service } = makeService({ cwdOf: (id) => (id === 'in-orbital' ? '/work/orbital' : '/work/billing') });
    service.createTemplate(body('Orbital only', { scope: { kind: 'project', root: '/work/orbital' } }));
    service.createTemplate(body('Billing only', { scope: { kind: 'project', root: '/work/billing' } }));
    service.createTemplate(body('Orbital draft', { scope: { kind: 'project', root: '/work/orbital' }, draft: true }));
    const offered = service.templatesForSession('in-orbital');
    expect(offered.project).toEqual({ root: '/work/orbital', name: 'orbital' });
    expect(offered.templates.map((t) => t.name)).toEqual(['Orbital only', 'New component']);
    expect(offered.templates[0].scope).toEqual({ kind: 'project', root: '/work/orbital', name: 'orbital' });
    // Settings lists drafts, marked.
    const orbital = service.listTemplates({ scope: { project: '/work/orbital' } });
    expect(orbital.map((t) => [t.name, t.draft])).toEqual([['Orbital draft', true], ['Orbital only', false]]);
    expect(service.listTemplates({ scope: 'global' }).map((t) => t.name)).toEqual(['New component']);
  });

  it('a save keeps the scope it does not name, can move it, and clears the draft mark', () => {
    const { service } = makeService();
    const t = service.createTemplate(body('D', { scope: { kind: 'project', root: '/work/orbital' }, draft: true }));
    if (!t.ok) throw new Error(t.error);
    const saved = service.updateTemplate(t.value.id, body('D'));
    expect(saved).toMatchObject({ ok: true, value: { draft: false, scope: { kind: 'project', root: '/work/orbital' } } });
    expect(service.updateTemplate(t.value.id, body('D', { scope: { kind: 'global' } }))).toMatchObject({ ok: true, value: { scope: { kind: 'global' } } });
    expect(service.createTemplate(body('x', { scope: { kind: 'project', root: 'relative' } }))).toMatchObject({ ok: false, status: 400 });
    const copy = service.duplicateTemplate(t.value.id);
    expect(copy).toMatchObject({ ok: true, value: { name: 'D (copy)', draft: false, scope: { kind: 'global' } } });
  });

  it('the drafting conversation saves a draft into its scope, and saving again updates it', () => {
    const { service } = makeService({ cwdOf: () => '/work/billing' });
    service.noteInterview('talk', { kind: 'project', root: '/work/orbital' }, 'opus');
    const first = service.saveDraftFrom('talk', body('Bug fix'));
    const second = service.saveDraftFrom('talk', body('Bug fix v2'));
    expect(first).toMatchObject({ ok: true, value: { draft: true, scope: { kind: 'project', root: '/work/orbital' } } });
    if (!first.ok || !second.ok) throw new Error();
    expect(second.value.id).toBe(first.value.id);
    expect(service.templatesForSession('talk').templates.map((t) => t.name)).not.toContain('Bug fix v2');
    // Once the user saved it, the conversation's next save is a new draft.
    service.updateTemplate(first.value.id, body('Bug fix v2'));
    const third = service.saveDraftFrom('talk', body('Bug fix v3'));
    expect(third.ok && third.value.id).not.toBe(first.value.id);
    // Any other session saves into its own project.
    expect(service.saveDraftFrom('other', body('Other'))).toMatchObject({ ok: true, value: { scope: { kind: 'project', root: '/work/billing' }, draft: true } });
  });

  it('the interview route starts a drafting conversation in the scope\'s project, on the chosen model', async () => {
    const made = makeService();
    const launch = vi.fn(async (_opts: Record<string, unknown>) => ({ ok: true as const, sessionId: 'talk' }));
    const app = Fastify();
    registerHarnessRoutes(app, { harness: made.service, errors: { record: vi.fn() }, settings: { get: (k: string) => (k === 'harness_enabled' ? 'true' : '') } } as never, vi.fn(), () => null, launch);
    const res = await app.inject({ method: 'POST', url: '/api/harness/interview', payload: { model: 'sonnet', scope: { kind: 'project', root: '/work/orbital' } } });
    expect(res.statusCode).toBe(201);
    expect(launch.mock.calls[0][0]).toMatchObject({ cwd: '/work/orbital', model: 'sonnet', purpose: 'harness_draft' });
    expect(made.service.saveDraftFrom('talk', body('Saved'))).toMatchObject({ ok: true, value: { scope: { kind: 'project', root: '/work/orbital' } } });
    expect((await app.inject({ method: 'POST', url: '/api/harness/interview', payload: { model: 'haiku', cwd: '/x' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/harness/interview', payload: {} })).statusCode).toBe(400);
  });

  it('the start route filters by the session, and the projects route lists where templates live', async () => {
    const made = makeService({ cwdOf: () => '/work/orbital' });
    made.service.createTemplate(body('Orbital only', { scope: { kind: 'project', root: '/work/orbital' } }));
    const app = Fastify();
    registerHarnessRoutes(app, { harness: made.service, errors: { record: vi.fn() }, settings: { get: () => 'true', set: () => {} } } as never, vi.fn(), () => null);
    const forSession = (await app.inject({ method: 'GET', url: '/api/harness/templates?sessionId=s1' })).json();
    expect(forSession.project.name).toBe('orbital');
    expect(forSession.templates.map((t: { name: string }) => t.name)).toEqual(['Orbital only', 'New component']);
    const projects = (await app.inject({ method: 'GET', url: '/api/harness/projects' })).json().projects;
    expect(projects).toEqual([{ root: '/work/orbital', name: 'orbital', lastAt: null, templates: 1 }]);
  });
});

describe('the templates New session offers a directory', () => {
  const body = (name: string, over: Record<string, unknown> = {}) => ({ name, description: '', tags: [], inputs: [], steps, ...over });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'ignore' });

  function makeApp(enabled = true) {
    const made = makeService();
    const app = Fastify();
    registerHarnessRoutes(app, {
      harness: made.service, errors: { record: vi.fn() },
      settings: { get: (k: string) => (k === 'harness_enabled' && enabled ? 'true' : ''), set: () => {} },
    } as never, vi.fn(), () => null);
    const list = (cwd: string) => app.inject({ method: 'GET', url: `/api/sessions/harness-templates?${new URLSearchParams({ cwd })}` });
    /** A session in `cwd` that ran `templateId` as its harness at `at`. */
    const ran = (id: string, cwd: string, templateId: number, at: number) => {
      made.db.insert(sessionsTable).values({ id, projectDir: '', cwd, source: 'web', lastAt: at }).run();
      made.db.insert(sessionHarnessesTable).values({
        sessionId: id, templateId, name: 'x', steps, inputs: {}, state: [], createdAt: at, updatedAt: at,
      }).run();
    };
    return { ...made, app, list, ran };
  }

  /** A repository with a linked worktree under it, and another repository beside it. */
  function repos() {
    const base = realpathSync(makeTmpDir('offer'));
    const repo = join(base, 'orbital');
    const other = join(base, 'billing');
    for (const dir of [repo, other]) {
      mkdirSync(dir);
      git(dir, 'init', '-q');
      git(dir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x');
    }
    const tree = join(repo, '.claude', 'worktrees', 'tray');
    git(repo, 'worktree', 'add', '-q', tree);
    return { repo, other, tree };
  }

  it('lists the project\'s saved templates first, then global ones, never a draft or another project\'s', async () => {
    const { service, list } = makeApp();
    const { repo, other, tree } = repos();
    service.createTemplate(body('Orbital only', { scope: { kind: 'project', root: repo } }));
    service.createTemplate(body('Orbital draft', { scope: { kind: 'project', root: repo }, draft: true }));
    service.createTemplate(body('Billing only', { scope: { kind: 'project', root: other } }));
    // A worktree's directory is its repository's project.
    for (const cwd of [repo, tree]) {
      const offer = (await list(cwd)).json();
      expect(offer.project).toEqual({ root: repo, name: 'orbital' });
      expect(offer.templates.map((t: { name: string }) => t.name)).toEqual(['Orbital only', 'New component']);
      expect(offer.lastUsedId).toBeNull();
    }
  });

  it('names the template of the latest harness in the same project, while it is still offered', async () => {
    const { service, list, ran, templateId } = makeApp();
    const { repo, other, tree } = repos();
    const own = service.createTemplate(body('Orbital only', { scope: { kind: 'project', root: repo } }));
    const billing = service.createTemplate(body('Billing only', { scope: { kind: 'project', root: other } }));
    if (!own.ok || !billing.ok) throw new Error('templates');
    ran('older', repo, templateId, 100);
    ran('newer-in-a-worktree', tree, own.value.id, 200);
    // Newest of all, but in another project.
    ran('elsewhere', other, billing.value.id, 300);
    expect((await list(repo)).json().lastUsedId).toBe(own.value.id);
    expect((await list(other)).json().lastUsedId).toBe(billing.value.id);
    // Once that template is no longer offered, nothing is preselected.
    service.updateTemplate(own.value.id, body('Orbital only', { draft: true }));
    expect((await list(tree)).json().lastUsedId).toBeNull();
  });

  it('still finds the last template of a session whose worktree is gone, and through a symlinked path', async () => {
    const { service, list, ran } = makeApp();
    const { repo, tree } = repos();
    const own = service.createTemplate(body('Orbital only', { scope: { kind: 'project', root: repo } }));
    if (!own.ok) throw new Error(own.error);
    // A worktree removed since its session ran, and a subdirectory of it.
    ran('in-a-removed-worktree', join(tree, 'web'), own.value.id, 100);
    git(repo, 'worktree', 'remove', '--force', tree);
    expect((await list(repo)).json().lastUsedId).toBe(own.value.id);

    // The session's cwd spelled through a symlink, the launch's through the real path, and back.
    const link = join(realpathSync(makeTmpDir('offer-link')), 'linked');
    symlinkSync(repo, link);
    const second = makeApp();
    const linked = second.service.createTemplate(body('Orbital only', { scope: { kind: 'project', root: repo } }));
    if (!linked.ok) throw new Error(linked.error);
    second.ran('through-a-link', link, linked.value.id, 100);
    expect((await second.list(repo)).json().lastUsedId).toBe(linked.value.id);
    expect((await second.list(link)).json().lastUsedId).toBe(linked.value.id);
  });

  it('403s while the feature is off and 400s without a directory', async () => {
    expect((await makeApp(false).list('/work/orbital')).statusCode).toBe(403);
    const { app } = makeApp();
    expect((await app.inject({ method: 'GET', url: '/api/sessions/harness-templates' })).statusCode).toBe(400);
  });
});

describe('the redesigned run', () => {
  const gateFirst: HarnessStep[] = [
    { id: 'api', title: 'Tune the API', instructions: 'Tune.', mode: 'gate', doneWhen: 'good' },
    { id: 'pr', title: 'PR', instructions: 'Prepare.', mode: 'auto', doneWhen: 'ready' },
  ];
  const approveReply = '```json\n{"verdict":"approve","uncertain":false,"reasoning":"Fine.","checked":["diff"],"findings":[]}\n```';
  const reopenReply = '```json\n{"verdict":"reopen","uncertain":false,"reasoning":"Missing size.","checked":["x"],"findings":["add size lg"]}\n```';

  /** A gate-first harness with lucky on; the reviewer answers when `release` is called. */
  function held(over: Partial<HarnessDeps> = {}, reply = approveReply) {
    let release: (() => void) | undefined;
    let controller: AbortController | undefined;
    let model: string | undefined;
    const delivered: string[] = [];
    const made = makeService({
      askReviewer: (_p, _cwd, opts) => {
        controller = opts.abortController;
        model = opts.model;
        return new Promise((r) => { release = () => r(reply); });
      },
      ...over,
    });
    made.service.useDelivery(async (_id, text) => {
      delivered.push(text);
      return { outcome: 'sent', uuid: `d-${delivered.length}` };
    });
    const t = made.service.createTemplate({ name: 'L', description: '', tags: [], inputs: [], steps: gateFirst, options: { lucky: true } });
    if (!t.ok) throw new Error(t.error);
    made.service.attach('s1', t.value.id, {});
    return {
      ...made, delivered,
      release: () => release!(), started: () => release !== undefined,
      controller: () => controller!, model: () => model,
    };
  }

  it('the reviewer runs on the session\'s model unless the harness names one', async () => {
    const r = held({ modelOf: () => 'sonnet[1m]' });
    await r.service.completeStep('s1', 'api', rec('x'));
    void r.service.handleTurnEnd('s1');
    await vi.waitFor(() => expect(r.started()).toBe(true));
    expect(r.model()).toBe('sonnet[1m]');
    expect(normalizeOptions({ reviewerModel: ' opus ' }).reviewerModel).toBe('opus');
  });

  it('shows a review as REVIEWER READING, and "decide myself" stops it and keeps the gate for the user', async () => {
    const r = held();
    await r.service.completeStep('s1', 'api', rec('x'));
    const reviewing = r.service.handleTurnEnd('s1');
    await vi.waitFor(() => expect(r.started()).toBe(true));
    expect(gateOf(r.service.get('s1')!)).toBe('reviewing');
    expect(r.service.decideMyself('s1', 0)).toMatchObject({ ok: true });
    expect(r.controller().signal.aborted).toBe(true);
    r.release();
    await reviewing;
    const h = r.service.get('s1')!;
    expect(h.state[0]).toMatchObject({ status: 'awaiting_approval', reviewerOff: true });
    expect(h.state[0].reviews).toBeUndefined();
    expect(gateOf(h)).toBe('waiting');
    expect(r.service.events('s1')[0]).toMatchObject({ kind: 'review_aborted', detail: { by: 'user', index: 0 } });
    // The next turn end leaves it to the user too.
    await r.service.handleTurnEnd('s1');
    expect(r.service.get('s1')!.state[0].reviewing).toBeUndefined();
    // Turning lucky on anew hands it back to the reviewer.
    r.service.setOptions('s1', { lucky: false });
    r.service.setOptions('s1', { lucky: true });
    await vi.waitFor(() => expect(r.service.get('s1')!.state[0].reviewing).toBe(true));
  });

  it('turning lucky off during a review stops it', async () => {
    const r = held();
    await r.service.completeStep('s1', 'api', rec('x'));
    void r.service.handleTurnEnd('s1');
    await vi.waitFor(() => expect(r.started()).toBe(true));
    r.service.setOptions('s1', { lucky: false });
    expect(r.controller().signal.aborted).toBe(true);
    expect(gateOf(r.service.get('s1')!)).toBe('waiting');
    expect(r.service.events('s1').map((e) => e.kind)).toContain('review_aborted');
  });

  it('a review a restart cut off leaves the gate to the user', async () => {
    const r = held();
    await r.service.completeStep('s1', 'api', rec('x'));
    void r.service.handleTurnEnd('s1');
    await vi.waitFor(() => expect(r.started()).toBe(true));
    r.service.dispose();
    const next = new HarnessService({ db: r.db, publish: () => {}, isEnabled: () => true } as unknown as HarnessDeps);
    next.recover();
    expect(next.get('s1')!.state[0]).toMatchObject({ status: 'awaiting_approval', reviewerOff: true });
    expect(next.get('s1')!.state[0].reviewing).toBeUndefined();
    expect(next.events('s1')[0]).toMatchObject({ kind: 'review_aborted', detail: { by: 'restart' } });
  });

  it('paused with lucky on, a gate is still reviewed, but nothing is sent until auto-continue is back on', async () => {
    const r = held({ askReviewer: async () => approveReply });
    r.service.setPaused('s1', true);
    await r.service.completeStep('s1', 'api', rec('x'));
    await r.service.handleTurnEnd('s1');
    const h = r.service.get('s1')!;
    expect(h.state.map((s) => s.status)).toEqual(['done', 'active']);
    expect(h.state[0].approvedBy).toBe('reviewer');
    expect(r.delivered).toEqual([]);
    r.service.setPaused('s1', false);
    await vi.waitFor(() => expect(r.delivered).toHaveLength(1));
    expect(r.delivered[0]).toContain('step 2 of 2');
    await vi.waitFor(() => expect(r.service.get('s1')!.state[1].startMessageUuid).toBe('d-1'));
  });

  it('paused, a send-back holds its findings until auto-continue is back on', async () => {
    const r = held({ askReviewer: async () => reopenReply });
    r.service.setPaused('s1', true);
    await r.service.completeStep('s1', 'api', rec('x'));
    await r.service.handleTurnEnd('s1');
    expect(r.service.get('s1')!.state[0]).toMatchObject({ status: 'active', unsentFindings: true });
    expect(r.delivered).toEqual([]);
    r.service.setPaused('s1', false);
    await vi.waitFor(() => expect(r.delivered).toHaveLength(1));
    expect(r.delivered[0]).toContain('add size lg');
    expect(r.service.get('s1')!.state[0].unsentFindings).toBeUndefined();
  });

  it('removing keeps the records readable, and a new harness can be attached after', async () => {
    const { app, service, templateId } = routesApp();
    await app.inject({ method: 'POST', url: '/api/sessions/s1/harness', payload: { templateId, inputs: { name: 'n', figma: 'f' } } });
    await service.completeStep('s1', 'build', rec('built it'));
    expect((await app.inject({ method: 'DELETE', url: '/api/sessions/s1/harness' })).statusCode).toBe(204);
    const read = (await app.inject({ method: 'GET', url: '/api/sessions/s1/harness' })).json();
    expect(read.harness).toBeNull();
    expect(read.removed.state[0]).toMatchObject({ status: 'done', summary: 'built it' });
    expect(read.events[0]).toMatchObject({ kind: 'removed' });
    // Automation stops.
    expect(await service.completeStep('s1', 'api', rec())).toBe('This session has no harness.');
    const again = await app.inject({ method: 'POST', url: '/api/sessions/s1/harness', payload: { templateId, inputs: { name: 'n', figma: 'f' } } });
    expect(again.statusCode).toBe(201);
    expect(service.removed('s1')).toBeNull();
  });

  it('going back keeps the later steps\' records and logs it', async () => {
    const { app, service, templateId } = routesApp();
    await app.inject({ method: 'POST', url: '/api/sessions/s1/harness', payload: { templateId, inputs: { name: 'n', figma: 'f' } } });
    await service.completeStep('s1', 'build', rec('built'));
    await service.completeStep('s1', 'api', rec('tuned'));
    const back = await app.inject({ method: 'POST', url: '/api/sessions/s1/harness/steps/0/go-back' });
    expect(back.statusCode).toBe(200);
    const h = back.json().harness;
    expect(h.state.map((s: { status: string }) => s.status)).toEqual(['active', 'pending', 'pending']);
    expect(h.state[1].previousRuns[0]).toMatchObject({ summary: 'tuned', reason: 'went_back' });
    expect(service.events('s1')[0]).toMatchObject({ kind: 'went_back', detail: { index: 0 } });
    expect((await app.inject({ method: 'POST', url: '/api/sessions/s1/harness/steps/2/go-back' })).statusCode).toBe(409);
  });

  it('every input is required unless its label or hint says optional', async () => {
    const { app, service } = routesApp();
    const t = service.createTemplate({ name: 'I', description: '', tags: [], steps, inputs: [{ key: 'a', label: 'Ticket' }, { key: 'b', label: 'Notes', hint: 'Optional' }, { key: 'c', label: 'Spec (optional)', hint: 'Leave empty otherwise' }] });
    if (!t.ok) throw new Error();
    const missing = await app.inject({ method: 'POST', url: '/api/sessions/s1/harness', payload: { templateId: t.value.id, inputs: {} } });
    expect(missing.json()).toEqual({ error: 'Ticket is required' });
    expect((await app.inject({ method: 'POST', url: '/api/sessions/s1/harness', payload: { templateId: t.value.id, inputs: { a: 'X-1' } } })).statusCode).toBe(201);
  });

  it('records which user entries were Orbital\'s, by uuid', async () => {
    const { app, service, templateId } = routesApp();
    await app.inject({ method: 'POST', url: '/api/sessions/s1/harness', payload: { templateId, inputs: { name: 'n', figma: 'f' } } });
    await service.handleTurnEnd('s1');
    expect([...service.messagesOf('s1')]).toEqual([
      ['d-1', { kind: 'kickoff', step: 0 }],
      ['uuid-1', { kind: 'nudge', step: 0 }],
    ]);
  });

  it('a ticked event says whether a verify ran', async () => {
    const { service } = makeService({ runVerify: async () => ({ ok: true, output: '' }) });
    const t = service.createTemplate({ name: 'v', description: '', tags: [], inputs: [], steps: [{ ...steps[0], verify: 'npm test' }, steps[2]] });
    if (!t.ok) throw new Error();
    service.attach('s1', t.value.id, {});
    await service.completeStep('s1', 'build', rec('x'));
    await service.completeStep('s1', 'pr', rec('y'));
    const ticks = service.events('s1').filter((e) => e.kind === 'ticked').map((e) => e.detail.verify);
    // Newest first.
    expect(ticks).toEqual([null, 'passed']);
  });

  it('a session ending mid-run pauses its harness, and the new session carries it on from the current step', async () => {
    const { app, service, templateId, delivered } = routesApp();
    await app.inject({ method: 'POST', url: '/api/sessions/s1/harness', payload: { templateId, inputs: { name: 'n', figma: 'f' } } });
    await service.completeStep('s1', 'build', rec('built'));
    service.sessionEnded('s1');
    const paused = service.get('s1')!;
    expect(paused).toMatchObject({ paused: true, pauseKind: 'session_ended' });
    expect(paused.pauseReason).toMatch(/step 2/);
    const carried = await app.inject({ method: 'POST', url: '/api/sessions/s2/harness/carry', payload: { fromSessionId: 's1' } });
    expect(carried.statusCode).toBe(200);
    const h = carried.json().harness;
    expect(h).toMatchObject({ sessionId: 's2', paused: false, pauseKind: null });
    expect(h.state[0]).toMatchObject({ status: 'done', summary: 'built' });
    expect(h.state[1]).toMatchObject({ status: 'active', startMessageUuid: 'd-2' });
    expect(delivered[1]).toContain('## Step 2: Tune the API');
    expect(service.get('s1')).toBeNull();
    expect(service.removed('s1')!.state[0].summary).toBe('built');
    const log = service.events('s2').map((e) => e.kind);
    expect(log[0]).toBe('carried_over');
    expect(log).toContain('ticked');
  });

  it('a waiting gate makes a sleeping session need input, and a review does not', () => {
    const { db, service, templateId } = makeService();
    service.attach('s1', templateId, {});
    const ctx = { db, runner: { status: () => undefined }, registry: { get: () => undefined } } as never;
    const row = { id: 's1', source: 'web', ended_at: null } as never;
    expect(statusOf(ctx, row)).toBe('idle');
    db.update(sessionHarnessesTable).set({ state: [{ status: 'done' }, { status: 'awaiting_approval' }, { status: 'pending' }] }).run();
    expect(statusOf(ctx, row)).toBe('needs_input');
    db.update(sessionHarnessesTable).set({ state: [{ status: 'done' }, { status: 'awaiting_approval', reviewing: true }, { status: 'pending' }] }).run();
    expect(statusOf(ctx, row)).toBe('idle');
    expect(statusOf(ctx, { ...(row as object), ended_at: 1 } as never)).toBe('ended');
  });

  function routesApp() {
    const made = makeService();
    const delivered: string[] = [];
    const app = Fastify();
    registerHarnessRoutes(app, {
      harness: made.service, errors: { record: vi.fn() },
      titler: { nameFromHarness: vi.fn(async () => false) },
      settings: { get: (k: string) => (k === 'harness_enabled' ? 'true' : ''), set: () => {} },
    } as never, async (_id, text) => {
      delivered.push(text);
      return { outcome: 'sent' as const, uuid: `d-${delivered.length}` };
    }, () => null);
    return { ...made, app, delivered };
  }
});
