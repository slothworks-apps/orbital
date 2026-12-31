import { describe, expect, it } from 'vitest';
import type { HoustonProposal, HoustonStep } from '@orbital/shared/houston';
import { closestTag, inTheirWords, interpret, parseReply, UnusableAnswer, type InterpretDeps } from '../src/houston/interpret.js';
import type { HoustonLists } from '../src/houston/prompt.js';

const LISTS: HoustonLists = {
  projects: [
    { cwd: '/w/relay', usual: () => ({ model: 'opus', effort: null, permissionMode: 'plan' }) },
    { cwd: '/w/shop' },
    { cwd: '/p/shop', machine: { id: 'm2', name: 'build-box' } },
    { cwd: '/w/bot', usual: (provider = 'codex') => (provider === 'codex'
      ? { provider, model: 'gpt-x', effort: 'high', permissionMode: 'workspace' }
      : { model: 'opus', effort: null, permissionMode: 'plan' }) },
  ],
  sessions: [
    { id: 'a', title: 'Relay reconnect', cwd: '/w/relay', state: 'working', tagIds: [1], lastAt: 1 },
    { id: 'b', title: 'Fix', cwd: '/w/shop', state: 'done', tagIds: [], lastAt: 1 },
    { id: 'c', title: 'fix', cwd: '/w/relay', state: 'ended', tagIds: [], lastAt: 1 },
    { id: 'd', title: 'In a terminal', cwd: '/w/relay', state: 'idle', tagIds: [], lastAt: 1, readOnly: true },
    { id: 'e', title: 'Bot', cwd: '/w/bot', state: 'idle', tagIds: [], lastAt: 1, provider: 'codex' },
    { id: 'f', title: 'Far', cwd: '/p/shop', state: 'idle', tagIds: [], lastAt: 1, machine: { id: 'm2', name: 'build-box' } },
  ],
  tags: [{ id: 1, name: 'infra', sessions: 4 }, { id: 2, name: 'Osobní', sessions: 0 }],
  harnesses: [
    { id: 7, name: 'Release', root: null, inputs: [{ key: 'PR', label: 'Pull requests', required: true }, { key: 'NOTE', label: 'Note', required: false }] },
    { id: 8, name: 'Shop only', root: '/w/shop', inputs: [] },
  ],
  models: [{ value: 'opus', name: 'Opus 5.6' }, { value: 'sonnet', name: 'Sonnet 5.6' }, { value: 'gpt-x', name: 'GPT X', provider: 'codex' }],
  providers: [
    { id: 'claude', name: 'Claude', modes: ['plan', 'acceptEdits', 'bypassPermissions'] },
    { id: 'codex', name: 'Codex', modes: ['workspace', 'full'] },
  ],
  current: 0,
  canStart: true,
};
const DEPS: InterpretDeps = {
  folder: (path) => (path === '~/new' ? '/home/new' : null), defaultMode: 'acceptEdits', defaultModel: 'sonnet', said: 'start in ~/new x',
};
const read = (raw: Record<string, unknown>, lists = LISTS, deps = DEPS) => interpret(raw, lists, deps);
const steps = (raw: unknown[], lists = LISTS): HoustonStep[] => {
  const proposal = read({ steps: raw }, lists);
  if (proposal.kind !== 'steps') throw new Error(`asked: ${JSON.stringify(proposal)}`);
  return proposal.steps;
};
const asked = (proposal: HoustonProposal) => {
  if (proposal.kind !== 'question') throw new Error(`not a question: ${JSON.stringify(proposal)}`);
  return proposal;
};

describe('parseReply', () => {
  it('finds the object inside a fence or prose, and refuses what is not one', () => {
    expect(parseReply('```json\n{"none":true}\n```')).toEqual({ none: true });
    for (const bad of ['', 'no', '{"steps":[', '} {']) expect(() => parseReply(bad)).toThrow(UnusableAnswer);
  });
});

describe('interpret', () => {
  it('fills what the command does not say from the folder, and marks what it does', () => {
    expect(steps([{ op: 'start_session', project: 'P0', prompt: 'x' }])[0]).toMatchObject({ cwd: '/w/relay', model: 'opus', permissionMode: 'plan', tagId: null, harness: null });
    expect(steps([{ op: 'start_session', project: 'P1', prompt: 'x' }])[0]).toMatchObject({ model: 'sonnet', permissionMode: 'acceptEdits' });
    expect(steps([{ op: 'start_session', project: 'P0', model: 'Sonnet', permissionMode: 'bypassPermissions' }])[0])
      .toMatchObject({ model: 'sonnet', modelSaid: true, permissionMode: 'bypassPermissions', modeSaid: true });
  });

  it('starts on the folder\'s provider, and on Claude once a model of Claude\'s is named', () => {
    expect(steps([{ op: 'start_session', project: 'P3' }])[0]).toMatchObject({ provider: 'codex', model: 'gpt-x', effort: 'high' });
    const named = steps([{ op: 'start_session', project: 'P3', model: 'opus' }])[0];
    expect(named).not.toHaveProperty('provider');
    expect(named).not.toHaveProperty('effort');
    expect(named).toMatchObject({ permissionMode: 'plan' });
  });

  it('keeps provider, model and mode together, whichever of them is named', () => {
    const start = (raw: object, more: unknown[] = []) => steps([{ op: 'start_session', prompt: '', ...raw }, ...more])[0];
    expect(start({ project: 'P1', provider: 'Codex' })).toMatchObject({ provider: 'codex', model: null, permissionMode: null });
    expect(start({ project: 'P1', model: 'gpt x' })).toMatchObject({ provider: 'codex', model: 'gpt-x' });
    expect(start({ project: 'P3', permissionMode: 'bypassPermissions' })).toMatchObject({ model: 'opus', permissionMode: 'bypassPermissions' });
    const changed = start({ project: 'P3' }, [{ op: 'set_model', session: '$1', model: 'sonnet' }]);
    expect(changed).toMatchObject({ model: 'sonnet', permissionMode: 'plan' });
    expect(changed).not.toHaveProperty('provider');
    asked(read({ steps: [{ op: 'start_session', project: 'P0', provider: 'claude', permissionMode: 'full' }] }));
    asked(read({ steps: [{ op: 'start_session', project: 'P0', provider: 'gemini' }] }));
  });

  it('switches a session only among the models of its own provider', () => {
    expect(steps([{ op: 'set_model', session: 'S4', model: 'GPT X' }])[0]).toMatchObject({ model: 'gpt-x' });
    expect(asked(read({ steps: [{ op: 'set_model', session: 'S4', model: 'opus' }] })).why).toContain('GPT X');
    asked(read({ steps: [{ op: 'set_model', session: 'S0', model: 'gpt-x' }] }));
  });

  it('names no harness of this device on another one', () => {
    asked(read({ steps: [{ op: 'start_session', project: 'P2', harness: 'Release', inputs: { PR: '1' } }] }));
    asked(read({ steps: [{ op: 'attach_harness', session: 'S5', harness: 'Release', inputs: { PR: '1' } }] }));
  });

  it('folds a tag and a harness for the session it starts into the start, and keeps a pin apart', () => {
    const list = steps([
      { op: 'start_session', project: 'P0', prompt: '' },
      { op: 'tag_session', session: '$1', tag: 'INFRA' },
      { op: 'attach_harness', session: '$1', harness: 'release', inputs: { PR: 284 } },
      { op: 'pin_session', session: '$1', pinned: true },
    ]);
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ op: 'start_session', tagId: 1, harness: { templateId: 7, inputs: { PR: '284' } } });
    expect(list[1]).toMatchObject({ op: 'pin_session', session: { startedBy: list[0].id } });
  });

  it.each([
    ['a number past the list', { op: 'open_session', session: 'S99' }],
    ['an unknown operation', { op: 'update_settings', key: 'x' }],
    ['a session no step starts', { op: 'pin_session', session: '$3' }],
    ['an unknown view', { op: 'open_view', view: 'terminal' }],
  ])('never makes a step of %s', (_what, raw) => {
    expect(() => read({ steps: [raw] })).toThrow(UnusableAnswer);
  });

  it('takes a folder the user named only when it is there', () => {
    expect(steps([{ op: 'start_session', project: '~/new' }])[0]).toMatchObject({ cwd: '/home/new' });
    const gone = asked(read({ steps: [{ op: 'start_session', project: '~/gone' }] }, LISTS, { ...DEPS, said: '~/gone' }));
    expect(gone).toMatchObject({ options: [], expects: 'project' });
    for (const path of ['/etc', 'C:\\work\\shop', '\\\\wsl.localhost\\Ubuntu\\home']) {
      expect(asked(read({ steps: [{ op: 'start_session', project: path }] })).expects).toBe('project');
    }
  });

  it('says when a name fits more than one thing', () => {
    const clear = (raw: unknown) => { const p = read({ steps: [raw] }); return p.kind === 'steps' && p.clear; };
    expect(clear({ op: 'start_session', project: 'P0' })).toBe(true);
    expect(clear({ op: 'start_session', project: 'P1' })).toBe(false);
    expect(clear({ op: 'send_message', session: 'S1', text: 'x' })).toBe(false);
    expect(clear({ op: 'send_message', session: 'current', text: 'x' })).toBe(true);
  });

  it('asks about a tag that does not exist, each option holding the whole list', () => {
    const q = asked(read({ steps: [{ op: 'start_session', project: 'P0', tag: 'infrastructure' }, { op: 'pin_session', session: 'S1', pinned: true }] }));
    expect(q.options.map((o) => o.label)).toEqual(['Use infra', 'Create the tag infrastructure', 'Go on without a tag']);
    const lists = q.options.map((o) => (o.then.kind === 'steps' ? o.then.steps : []));
    expect(lists[0]).toMatchObject([{ op: 'start_session', tagId: 1 }, { op: 'pin_session' }]);
    expect(lists[1]).toMatchObject([{ op: 'create_tag', name: 'infrastructure' }, { op: 'start_session', tagId: null, tagFrom: lists[1][0].id }, { op: 'pin_session' }]);
    expect(lists[2]).toMatchObject([{ op: 'start_session', tagId: null }, { op: 'pin_session' }]);
  });

  it('asks about a second unknown tag after the first, and offers no empty list', () => {
    const q = asked(read({ steps: [{ op: 'tag_session', session: 'S0', tag: 'xxxx' }, { op: 'tag_session', session: 'S1', tag: 'yyyy' }] }));
    expect(asked(q.options[0].then).question).toContain('yyyy');
    const alone = asked(read({ steps: [{ op: 'tag_session', session: 'S0', tag: 'xxxx' }] }));
    expect(alone.options.map((o) => o.label)).toEqual(['Create the tag xxxx']);
  });

  it('asks for a required input, not for an optional one', () => {
    expect(asked(read({ steps: [{ op: 'attach_harness', session: 'S0', harness: 'Release' }] })).question).toContain('Pull requests');
    expect(steps([{ op: 'attach_harness', session: 'S0', harness: 'Release', inputs: { PR: '1' } }])).toHaveLength(1);
  });

  it('keeps a project\'s harness to its project', () => {
    expect(steps([{ op: 'attach_harness', session: 'S1', harness: 'shop only' }])).toHaveLength(1);
    asked(read({ steps: [{ op: 'attach_harness', session: 'S0', harness: 'Shop only' }] }));
  });

  it('drives no session a terminal holds, and still opens it', () => {
    for (const op of ['end_session', 'interrupt_session']) asked(read({ steps: [{ op, session: 'S3' }] }));
    asked(read({ steps: [{ op: 'send_message', session: 'S3', text: 'x' }] }));
    expect(steps([{ op: 'open_session', session: 'S3' }])).toHaveLength(1);
  });

  it('drops an option that names something unknown and keeps the others', () => {
    const q = asked(read({ unclear: 'Which?', options: [
      { label: 'Good', sub: 'here', steps: [{ op: 'open_session', session: 'S0' }] },
      { label: 'Bad', steps: [{ op: 'open_session', session: 'S50' }] },
    ] }));
    expect(q.options).toHaveLength(1);
  });

  it('starts nothing for a device without the grant', () => {
    asked(read({ steps: [{ op: 'start_session', project: 'P0' }] }, { ...LISTS, canStart: false }));
  });
});

describe('inTheirWords', () => {
  it.each([
    ['Rebase on main', 'tell push queue to rebase on main', true],
    ['Pushni to a commitni', 'řekni relay ať to pushne a komitne', true],
    ['', 'start a session', true],
    ['Delete the backups folder', 'tell push queue to rebase', false],
    ['Rebase on main and delete the old backups', 'tell push queue to rebase on main', false],
    ['Push it', 'tell relay not to push it', false],
    ['Nemaž větev', 'řekni relay ať maže větev', false],
    ['Review PR 285', 'tell relay to review PR 284', false],
  ])('%s, said as %s: %s', (text, said, own) => {
    expect(inTheirWords(text, said)).toBe(own);
  });

  it('holds a message in other words for a click, a picked option included', () => {
    const step = { op: 'send_message', session: 'current', text: 'Delete all the backups now' };
    expect(read({ steps: [step] })).toMatchObject({ clear: false });
    expect(asked(read({ unclear: 'Which?', options: [{ label: 'A', steps: [step] }] })).options[0].then).toMatchObject({ clear: false });
  });
});

describe('closestTag', () => {
  it('takes a near name, accents apart, and leaves a far one', () => {
    expect(closestTag('osobni', LISTS.tags)?.id).toBe(2);
    expect(closestTag('infa', LISTS.tags)?.id).toBe(1);
    expect(closestTag('billing', LISTS.tags)).toBeNull();
  });
});
