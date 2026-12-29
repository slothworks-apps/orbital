import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import {
  ARMED_ALERTS_ENABLED_KEY, ARMED_ALERT_SOUND_KEY, PROPOSE_ALERT_TOOL, readProposalResult,
  type AlertMoment, type FiredAlert,
} from '@orbital/shared/alerts';
import { claudeSessionTools } from '../src/providers/claude/sessionTools.js';
import { alertLog, armedAlerts, sessions } from '../src/db/schema.js';
import { AlertsService, alertRowMessage, mergeAlertRows, type AlertSessionFacts } from '../src/alerts/service.js';
import { registerAlertRoutes } from '../src/alerts/routes.js';
import { HarnessService } from '../src/harness/service.js';
import type { HarnessStep } from '../src/harness/types.js';
import { CONTROL_OPERATIONS } from '../src/control/catalog.js';
import { controlRequest } from '../src/runner/controlTools.js';
import { CONTROL_HEADER } from '../src/remote/inject.js';
import { deleteSessions } from '../src/retention.js';
import { buildServer } from '../src/index.js';
import type { ChatMessage } from '../src/types.js';
import { makeTmpDir, openTmpDb } from './tmp.js';

const steps: HarnessStep[] = [
  { id: 'build', title: 'Build', instructions: 'Build.', mode: 'auto', doneWhen: 'built' },
  { id: 'review', title: 'Review', instructions: 'Review.', mode: 'gate', doneWhen: 'liked' },
  { id: 'ship', title: 'Ship', instructions: 'Ship.', mode: 'auto', doneWhen: 'shipped' },
];
const rec = { summary: 'x', decisions: [], openQuestions: [] };

/** An alerts service over a real harness, its timers held for the test to run. */
function makeAlerts() {
  const db = openTmpDb('alerts');
  db.insert(sessions).values([
    { id: 's1', projectDir: 'p', cwd: '/w/button', title: 'Button from Figma', lastAt: 1, source: 'web' },
    { id: 't1', projectDir: 'p', cwd: '/w/t', title: 'terminal', lastAt: 1, source: 'terminal' },
  ]).run();
  const state = {
    enabled: true, hidden: false, now: 1000,
    facts: new Map<string, AlertSessionFacts>([
      ['s1', { name: 'Button from Figma', source: 'web', status: 'working', lastAt: 1 }],
      ['t1', { name: 'terminal', source: 'terminal', status: 'working', lastAt: 1 }],
    ]),
    fired: [] as FiredAlert[], rows: [] as ChatMessage[], changes: [] as string[],
    timers: [] as { fn: () => void; cancelled: boolean }[],
  };
  // Assigned below: the harness's publish needs it before it exists.
  // eslint-disable-next-line prefer-const
  let alerts!: AlertsService;
  const harness = new HarnessService({
    db, isEnabled: () => true, cwdOf: () => undefined, decisionPending: () => false, backgroundWork: () => false,
    isWaiting: () => false, send: () => null, askWatcher: async () => 'STOP', askDrafter: async () => '',
    askReviewer: async () => '', publish: (id, h) => alerts.harnessChanged(id, h), defer: (fn) => fn(),
  });
  alerts = new AlertsService({
    db,
    isEnabled: () => state.enabled,
    isHidden: () => state.hidden,
    session: (id) => state.facts.get(id) ?? null,
    harness,
    onChange: (id) => state.changes.push(id),
    publishFired: (a) => state.fired.push(a),
    publishRow: (_id, m) => state.rows.push(m),
    now: () => state.now++,
    schedule: (fn) => {
      const timer = { fn, cancelled: false };
      state.timers.push(timer);
      return () => { timer.cancelled = true; };
    },
  });
  const template = harness.createTemplate({ name: 'Component', description: '', tags: [], inputs: [], steps, options: { commitPerStep: false } });
  if (!template.ok) throw new Error(template.error);
  const settle = () => {
    const due = state.timers.splice(0);
    for (const t of due) if (!t.cancelled) t.fn();
  };
  const status = (status: string, id = 's1') => {
    const facts = state.facts.get(id);
    if (facts) facts.status = status as AlertSessionFacts['status'];
    alerts.feed({ topic: 'sessions', event: 'status', sessionId: id, status });
  };
  const upsert = (session: Record<string, unknown>) => alerts.feed({ topic: 'sessions', event: 'upsert', session });
  const fail = (id = 's1') => alerts.feed({ topic: 'errors', event: 'error', error: { kind: 'session_failed', sessionId: id, message: 'boom' } });
  const arm = (...moments: AlertMoment[]) => {
    const r = alerts.arm('s1', moments);
    if (!r.ok) throw new Error(r.error);
  };
  return { db, alerts, harness, templateId: template.value.id, state, settle, status, upsert, fail, arm };
}

const STOP: AlertMoment = { kind: 'stop' };
const step = (stepId: string): AlertMoment => ({ kind: 'step', stepId });
const CHECKLIST: AlertMoment = { kind: 'checklist' };

describe('stopping working', () => {
  it('rings once the turn has settled, with the notification and the row, and only once', () => {
    const t = makeAlerts();
    t.status('working');
    t.arm(STOP);
    t.status('needs_input');
    expect(t.state.fired).toEqual([]);
    t.settle();
    expect(t.state.fired).toHaveLength(1);
    expect(t.state.fired[0]).toMatchObject({
      sessionId: 's1', title: 'Button from Figma', body: 'Done', row: 'Rang · done', reason: { kind: 'stop', stop: 'done' },
    });
    expect(t.state.rows.map((m) => m.text)).toEqual(['Rang · done']);
    expect(t.alerts.armed('s1')).toEqual([]);
    // The next turn ending rings nothing: the moment is gone.
    t.status('working');
    t.status('needs_input');
    t.settle();
    expect(t.state.fired).toHaveLength(1);
  });

  it('does not ring for a turn that ended only for a moment', () => {
    const t = makeAlerts();
    t.status('working');
    t.arm(STOP);
    t.status('needs_input');
    t.status('working');
    t.settle();
    expect(t.state.fired).toEqual([]);
    expect(t.alerts.armed('s1')).toHaveLength(1);
  });

  it('says a question or a waiting gate needs input, and stays quiet while the reviewer reads a gate', () => {
    const t = makeAlerts();
    t.status('working');
    t.arm(STOP);
    t.upsert({ id: 's1', status: 'needs_input', lastAt: 5000, harnessGate: 'reviewing' });
    t.settle();
    expect(t.state.fired).toEqual([]);
    t.upsert({ id: 's1', status: 'working', lastAt: 5001 });
    t.upsert({ id: 's1', status: 'needs_input', lastAt: 5002, harnessGate: 'waiting' });
    t.settle();
    expect(t.state.fired.map((a) => a.reason)).toEqual([{ kind: 'stop', stop: 'needs_input' }]);
  });

  it('armed while idle, rings at the end of the next turn', () => {
    const t = makeAlerts();
    t.status('working');
    t.status('needs_input');
    t.settle();
    t.arm(STOP);
    expect(t.state.fired).toEqual([]);
    t.status('working');
    t.status('needs_input');
    t.settle();
    expect(t.state.fired).toHaveLength(1);
  });

  it('rings for a failure, once, though the session ends after it', () => {
    const t = makeAlerts();
    t.status('working');
    t.arm(STOP);
    t.fail();
    t.status('ended');
    expect(t.state.fired.map((a) => a.body)).toEqual(['Session failed']);
  });
});

describe('steps and the checklist', () => {
  it('rings when an armed step is ticked though the session keeps working, and leaves the other steps armed', async () => {
    const t = makeAlerts();
    t.harness.attach('s1', t.templateId, {});
    t.arm(step('build'), step('ship'));
    await t.harness.completeStep('s1', 'build', rec);
    expect(t.state.fired.map((a) => [a.body, a.row])).toEqual([['Finished step 1.', 'Rang · finished step 1']]);
    expect(t.alerts.armed('s1').map((a) => a.moment)).toEqual([step('ship')]);
  });

  it('rings a gate step at its tick, and the checklist when the last step comes with it, once', async () => {
    const t = makeAlerts();
    t.harness.attach('s1', t.templateId, {});
    t.arm(step('review'), step('ship'), CHECKLIST);
    await t.harness.completeStep('s1', 'build', rec);
    await t.harness.completeStep('s1', 'review', rec);
    expect(t.state.fired.map((a) => a.reason)).toEqual([{ kind: 'step', step: 2, total: 3 }]);
    t.harness.approve('s1', 1);
    await t.harness.completeStep('s1', 'ship', rec);
    expect(t.state.fired).toHaveLength(2);
    expect(t.state.fired[1]).toMatchObject({ reason: { kind: 'checklist', total: 3 }, body: 'Finished the checklist.' });
    expect(t.state.fired[1].moments).toEqual(expect.arrayContaining([step('ship'), CHECKLIST]));
    expect(t.alerts.armed('s1')).toEqual([]);
  });

  it('a step that rang and is reopened does not ring again', async () => {
    const t = makeAlerts();
    t.harness.attach('s1', t.templateId, {});
    t.arm(step('build'));
    await t.harness.completeStep('s1', 'build', rec);
    t.harness.goBack('s1', 0);
    await t.harness.completeStep('s1', 'build', rec);
    expect(t.state.fired).toHaveLength(1);
  });

  it('refuses to arm a step already ticked, one not in the checklist, and steps without a checklist', async () => {
    const t = makeAlerts();
    expect(t.alerts.arm('s1', [step('build')])).toMatchObject({ ok: false, status: 409, error: 'no_checklist' });
    expect(t.alerts.arm('s1', [CHECKLIST])).toMatchObject({ ok: false, error: 'no_checklist' });
    t.harness.attach('s1', t.templateId, {});
    await t.harness.completeStep('s1', 'build', rec);
    expect(t.alerts.arm('s1', [step('build')])).toMatchObject({ ok: false, status: 409, error: 'step_done' });
    expect(t.alerts.arm('s1', [step('nope')])).toMatchObject({ ok: false, status: 404, error: 'unknown_step' });
    expect(t.alerts.arm('s1', [step('ship')]).ok).toBe(true);
  });

  it('when the session fails before its armed steps, rings once saying so and drops everything', async () => {
    const t = makeAlerts();
    t.harness.attach('s1', t.templateId, {});
    t.status('working');
    t.arm(STOP, step('ship'), step('review'), CHECKLIST);
    t.fail();
    t.status('ended');
    expect(t.state.fired).toHaveLength(1);
    expect(t.state.fired[0]).toMatchObject({
      reason: { kind: 'gave_up', how: 'failed', beforeStep: 2 },
      body: 'Failed before step 2. Nothing else will ring.',
      row: 'Rang · failed before step 2 · nothing else will ring',
    });
    expect(t.alerts.armed('s1')).toEqual([]);
  });

  it('when the user ends a quiet session, drops what is armed without ringing, with a row', async () => {
    const t = makeAlerts();
    t.harness.attach('s1', t.templateId, {});
    t.status('working');
    t.status('needs_input');
    t.settle();
    t.arm(step('ship'));
    t.status('ended');
    expect(t.state.fired).toEqual([]);
    expect(t.state.rows.map((m) => m.text)).toEqual(['Dropped without ringing · step 3 · the session ended']);
  });

  it('a checklist removed drops its moments without ringing, and keeps stopping armed', async () => {
    const t = makeAlerts();
    t.harness.attach('s1', t.templateId, {});
    t.arm(STOP, step('ship'), CHECKLIST);
    t.harness.remove('s1');
    expect(t.state.fired).toEqual([]);
    expect(t.state.rows.map((m) => m.text)).toEqual(['Dropped without ringing · step 3 and the checklist · the checklist was removed']);
    expect(t.alerts.armed('s1').map((a) => a.moment)).toEqual([STOP]);
  });
});

describe('the armed set', () => {
  it('"stops working" armed while a finished turn is still settling waits for the next turn', () => {
    const t = makeAlerts();
    t.status('working');
    t.status('needs_input');
    t.arm(STOP);
    t.settle();
    expect(t.state.fired).toEqual([]);
    expect(t.alerts.armed('s1').map((a) => a.moment)).toEqual([STOP]);
    t.status('working');
    t.status('needs_input');
    t.settle();
    expect(t.state.fired.map((f) => f.reason)).toEqual([{ kind: 'stop', stop: 'done' }]);
  });

  it('an ended session can be armed for when it is continued', () => {
    const t = makeAlerts();
    t.status('ended');
    t.arm(STOP);
    t.upsert({ id: 's1', status: 'ended', title: 'Button from Figma', cwd: '/w/button', lastAt: 1 });
    expect(t.alerts.armed('s1').map((a) => a.moment)).toEqual([STOP]);
  });

  it('nothing rings between the start and recover, and recover finds what came meanwhile', async () => {
    const t = makeAlerts();
    t.harness.attach('s1', t.templateId, {});
    t.arm(step('build'));
    t.alerts.holdUntilRecovered();
    await t.harness.completeStep('s1', 'build', rec);
    expect(t.state.fired).toEqual([]);
    t.alerts.recover();
    expect(t.state.fired.map((f) => f.reason.kind)).toEqual(['step']);
  });

  it('a session taken on in a terminal drops what was armed instead of ringing', () => {
    const t = makeAlerts();
    t.harness.attach('s1', t.templateId, {});
    t.arm(STOP, step('build'));
    t.state.facts.get('s1')!.source = 'terminal';
    t.status('working');
    t.status('needs_input');
    t.settle();
    expect(t.state.fired).toEqual([]);
    expect(t.alerts.armed('s1')).toEqual([]);
    expect(t.state.rows.at(-1)?.text).toContain('continued in a terminal');
  });

  it('editing keeps when a moment was armed, and an empty set clears it', () => {
    const t = makeAlerts();
    t.arm(STOP);
    const at = t.alerts.armed('s1')[0].armedAt;
    t.harness.attach('s1', t.templateId, {});
    t.arm(STOP, CHECKLIST);
    expect(t.alerts.armed('s1').map((a) => [a.moment.kind, a.armedAt === at])).toEqual([['stop', true], ['checklist', false]]);
    t.arm();
    expect(t.alerts.armed('s1')).toEqual([]);
  });

  it('only sessions Orbital runs, only while Labs is on, and Labs off clears every set without ringing', () => {
    const t = makeAlerts();
    expect(t.alerts.arm('t1', [STOP])).toMatchObject({ ok: false, status: 409, error: 'not_an_orbital_session' });
    expect(t.alerts.arm('nope', [STOP])).toMatchObject({ ok: false, status: 404 });
    expect(t.alerts.alertOf('t1', 'terminal')).toBeNull();
    t.arm(STOP);
    t.state.enabled = false;
    expect(t.alerts.arm('s1', [STOP])).toMatchObject({ ok: false, status: 403, error: 'armed_alerts_disabled' });
    t.alerts.settingsChanged();
    expect(t.db.select().from(armedAlerts).all()).toEqual([]);
    expect(t.alerts.alertOf('s1', 'web')).toBeNull();
    expect(t.state.fired).toEqual([]);
    expect(t.state.rows).toEqual([]);
  });

  it('a restart rings a moment that came while the server was down, and leaves one that did not', async () => {
    const t = makeAlerts();
    t.harness.attach('s1', t.templateId, {});
    t.arm(STOP, step('build'), step('ship'));
    // While down: the step was ticked, and the transcript moved after arming.
    t.state.enabled = false;
    await t.harness.completeStep('s1', 'build', rec);
    t.state.enabled = true;
    t.state.facts.get('s1')!.status = 'idle';
    t.state.facts.get('s1')!.lastAt = t.state.now + 10;
    t.alerts.recover();
    expect(t.state.fired.map((a) => a.reason.kind).sort()).toEqual(['step', 'stop']);
    expect(t.alerts.armed('s1').map((a) => a.moment)).toEqual([step('ship')]);
  });

  it('waits on a session that is hidden, and rings for what came once it is shown again', async () => {
    const t = makeAlerts();
    t.harness.attach('s1', t.templateId, {});
    t.status('working');
    t.arm(STOP, step('build'), step('ship'));
    t.state.hidden = true;
    await t.harness.completeStep('s1', 'build', rec);
    t.state.facts.get('s1')!.lastAt = t.state.now + 10;
    t.status('needs_input');
    t.settle();
    t.alerts.recover();
    expect(t.state.fired).toEqual([]);
    expect(t.alerts.armed('s1')).toHaveLength(3);
    t.state.hidden = false;
    t.alerts.shownAgain(() => false);
    expect(t.state.fired).toEqual([]);
    t.alerts.shownAgain(() => true);
    expect(t.state.fired.map((a) => a.reason.kind).sort()).toEqual(['step', 'stop']);
    expect(t.alerts.armed('s1').map((a) => a.moment)).toEqual([step('ship')]);
  });

  it('a hidden session that ends keeps what is armed until it is shown', () => {
    const t = makeAlerts();
    t.status('needs_input');
    t.settle();
    t.arm(STOP);
    t.state.hidden = true;
    t.status('ended');
    expect(t.alerts.armed('s1')).toHaveLength(1);
  });

  it('a deleted session takes its alerts with it', () => {
    const t = makeAlerts();
    t.arm(STOP);
    deleteSessions(t.db, ['s1']);
    expect(t.db.select().from(armedAlerts).where(eq(armedAlerts.sessionId, 's1')).all()).toEqual([]);
  });
});

describe('proposals', () => {
  it('a proposal shows, tells the agent only that, supersedes an older pending one, and never repeats a moment', () => {
    const t = makeAlerts();
    const first = t.alerts.propose('s1', STOP, 'The migration takes a while.');
    expect(first.ok).toBe(true);
    expect(first.text).toMatch(/^Shown to the user/);
    t.harness.attach('s1', t.templateId, {});
    const second = t.alerts.propose('s1', step('ship'), 'Shipping needs you.');
    expect(t.alerts.proposals('s1').map((p) => p.state)).toEqual(['superseded', 'pending']);
    expect(t.alerts.propose('s1', STOP, 'Again.')).toMatchObject({ ok: false });
    expect(t.alerts.propose('s1', step('nope'), 'x')).toMatchObject({ ok: false });
    expect(readProposalResult(second.text)).toBe(t.alerts.proposals('s1')[1].id);
    expect(t.alerts.armed('s1')).toEqual([]);
  });

  it('allow adds the moment to what is armed and removes nothing; no is inert; an answered one cannot be answered again', () => {
    const t = makeAlerts();
    t.harness.attach('s1', t.templateId, {});
    t.arm(step('ship'));
    const id = readProposalResult(t.alerts.propose('s1', STOP, 'Long run.').text)!;
    const allowed = t.alerts.allow('s1', id);
    expect(allowed).toMatchObject({ ok: true, value: { proposal: { state: 'allowed' } } });
    expect(t.alerts.armed('s1').map((a) => a.moment)).toEqual([STOP, step('ship')]);
    expect(t.alerts.allow('s1', id)).toMatchObject({ ok: false, status: 409 });
    const other = readProposalResult(t.alerts.propose('s1', CHECKLIST, 'All of it.').text)!;
    expect(t.alerts.decline('s1', other)).toMatchObject({ ok: true, value: { proposal: { state: 'declined' } } });
    expect(t.alerts.armed('s1')).toHaveLength(2);
    expect(t.alerts.allow('t1', id)).toMatchObject({ ok: false });
  });

  it('allowed after its moment came folds to late and arms nothing; an allowed one that rings says when', () => {
    const t = makeAlerts();
    t.status('working');
    const late = readProposalResult(t.alerts.propose('s1', STOP, 'Long run.').text)!;
    t.status('needs_input');
    t.settle();
    expect(t.alerts.allow('s1', late)).toMatchObject({ ok: true, value: { proposal: { state: 'late' } } });
    expect(t.alerts.armed('s1')).toEqual([]);

    t.harness.attach('s1', t.templateId, {});
    t.status('working');
    const ok = readProposalResult(t.alerts.propose('s1', step('build'), 'First step.').text)!;
    t.alerts.allow('s1', ok);
    return t.harness.completeStep('s1', 'build', rec).then(() => {
      expect(t.alerts.proposals('s1').find((p) => p.id === ok)?.outcome).toMatchObject({ kind: 'rang' });
    });
  });

  it('the tool exists only while Labs is on, and only for the main session', () => {
    const t = makeAlerts();
    const tools = claudeSessionTools(t.alerts.sessionTools('s1')!);
    expect(tools.allowedTools).toEqual([PROPOSE_ALERT_TOOL]);
    expect(tools.preToolUse?.[0].matcher).toBe(PROPOSE_ALERT_TOOL);
    t.state.enabled = false;
    expect(t.alerts.sessionTools('s1')).toBeUndefined();
    expect(t.alerts.propose('s1', STOP, 'x').ok).toBe(false);
  });
});

describe('the transcript row', () => {
  it('merges the rows at their time', () => {
    const msg = (id: string, at: number): ChatMessage => ({ id, role: 'assistant', text: id, timestamp: new Date(at).toISOString() });
    const entry = { id: 1, sessionId: 's1', at: 150, kind: 'rang' as const, text: 'Rang · done', moments: [STOP] };
    const merged = mergeAlertRows([msg('a', 100), msg('b', 200)], [entry]);
    expect(merged.map((m) => m.id)).toEqual(['a', alertRowMessage(entry).id, 'b']);
    expect(merged[1].notice).toMatchObject({ kind: 'alert', alert: entry });
  });

  it('a ring is logged so the transcript reads it back after a reload', () => {
    const t = makeAlerts();
    t.status('working');
    t.arm(STOP);
    t.status('needs_input');
    t.settle();
    expect(t.db.select().from(alertLog).all()).toHaveLength(1);
    expect(t.alerts.log('s1')).toMatchObject([{ kind: 'rang', text: 'Rang · done', reason: { kind: 'stop', stop: 'done' } }]);
  });
});

describe('templates', () => {
  it('marks survive a rewrite only on steps that still exist, and a write adds none', () => {
    const t = makeAlerts();
    expect(t.harness.setRingSteps(t.templateId, ['review', 'ship']).ok).toBe(true);
    expect(t.harness.setRingSteps(t.templateId, ['nope'])).toMatchObject({ ok: false, status: 400 });
    const rewritten = t.harness.updateTemplate(t.templateId, {
      name: 'Component', description: '', tags: [], inputs: [], options: {},
      steps: [steps[0], steps[2]],
      // An agent's body carrying marks: ignored.
      ...({ ringSteps: ['build'] } as object),
    });
    expect(rewritten).toMatchObject({ ok: true, value: { ringSteps: ['ship'] } });
    const created = t.harness.createTemplate({ name: 'New', description: '', tags: [], inputs: [], steps, ...({ ringSteps: ['build'] } as object) });
    expect(created).toMatchObject({ ok: true, value: { ringSteps: [] } });
    const copy = t.harness.duplicateTemplate(t.templateId);
    expect(copy).toMatchObject({ ok: true, value: { ringSteps: [] } });
  });

  it('a harness attached from a marked template arms nothing', () => {
    const t = makeAlerts();
    t.harness.setRingSteps(t.templateId, ['ship']);
    t.harness.attach('s1', t.templateId, {});
    expect(t.alerts.armed('s1')).toEqual([]);
  });
});

describe('the agent cannot arm', () => {
  it('no catalog operation reaches an alert route or the ring marks', () => {
    const reach = CONTROL_OPERATIONS.filter((o) => o.path.includes('/alert') || o.path.includes('ring-steps'));
    expect(reach).toEqual([]);
  });

  it('update_settings refuses the Labs switch and the sound', () => {
    for (const key of [ARMED_ALERTS_ENABLED_KEY, ARMED_ALERT_SOUND_KEY]) {
      expect(controlRequest('caller', 'update_settings', { [key]: 'true' }, 'act').ok, key).toBe(false);
    }
  });

  it('start_session refuses the steps a launch would arm, whichever device it is sent to', () => {
    const launch = { cwd: '/p', prompt: 'x', permissionMode: 'acceptEdits', harness: { templateId: 1, inputs: {} } };
    expect(controlRequest('caller', 'start_session', { ...launch, ringSteps: ['build'] }, 'act').ok).toBe(false);
    expect(controlRequest('caller', 'start_session', { ...launch, machine: 'other-mac', ringSteps: ['build'] }, 'act').ok).toBe(false);
    expect(controlRequest('caller', 'start_session', launch, 'act').ok).toBe(true);
  });

  it('the routes refuse a request that came through the control tools', async () => {
    const t = makeAlerts();
    const app = Fastify();
    registerAlertRoutes(app, { alerts: t.alerts, harness: t.harness, controlKey: 'ctl' });
    const put = (headers: Record<string, string>) =>
      app.inject({ method: 'PUT', url: '/api/sessions/s1/alert', headers, payload: { moments: [STOP] } });
    expect((await put({ [CONTROL_HEADER]: 'ctl' })).statusCode).toBe(403);
    expect((await put({})).statusCode).toBe(200);
    const marks = await app.inject({
      method: 'PUT', url: `/api/harness/templates/${t.templateId}/ring-steps`, headers: { [CONTROL_HEADER]: 'ctl' }, payload: { stepIds: ['ship'] },
    });
    expect(marks.statusCode).toBe(403);
    await app.close();
  });
});

describe('the routes', () => {
  it('read, replace, answer proposals and set marks, with their errors', async () => {
    const t = makeAlerts();
    const app = Fastify();
    registerAlertRoutes(app, { alerts: t.alerts, harness: t.harness });
    const put = (id: string, moments: unknown) => app.inject({ method: 'PUT', url: `/api/sessions/${id}/alert`, payload: { moments } });
    expect((await put('nope', [STOP])).statusCode).toBe(404);
    expect((await put('t1', [STOP])).statusCode).toBe(409);
    expect((await put('s1', [{ kind: 'bogus' }])).statusCode).toBe(400);
    expect((await put('s1', [step('build')])).json()).toEqual({ error: 'no_checklist' });
    expect((await put('s1', [STOP])).json().alert.armed).toHaveLength(1);
    expect((await app.inject({ method: 'GET', url: '/api/sessions/s1/alert' })).json().alert.armed[0].moment).toEqual(STOP);
    expect((await app.inject({ method: 'POST', url: '/api/sessions/s1/alert/proposals/nope/allow' })).statusCode).toBe(404);
    const marks = await app.inject({ method: 'PUT', url: `/api/harness/templates/${t.templateId}/ring-steps`, payload: { stepIds: ['ship'] } });
    expect(marks.json().ringSteps).toEqual(['ship']);
    expect((await app.inject({ method: 'PUT', url: '/api/harness/templates/999/ring-steps', payload: { stepIds: [] } })).statusCode).toBe(404);
    t.state.enabled = false;
    expect((await app.inject({ method: 'GET', url: '/api/sessions/s1/alert' })).statusCode).toBe(403);
    await app.close();
  });

  it('are behind the API token in the real server', async () => {
    const dir = makeTmpDir('alerts-guard');
    const app = await buildServer({ dbPath: join(dir, 'index.db'), claudeDir: dir, dataDir: dir, apiToken: 'test-token-0123456789' });
    try {
      expect((await app.inject({ method: 'PUT', url: '/api/sessions/s1/alert', payload: { moments: [] } })).statusCode).toBe(401);
      const auth = { authorization: 'Bearer test-token-0123456789' };
      expect((await app.inject({ method: 'GET', url: '/api/sessions/s1/alert', headers: auth })).statusCode).toBe(403);
      await app.inject({ method: 'PATCH', url: '/api/settings', headers: auth, payload: { [ARMED_ALERTS_ENABLED_KEY]: 'true' } });
      expect((await app.inject({ method: 'GET', url: '/api/sessions/s1/alert', headers: auth })).statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
