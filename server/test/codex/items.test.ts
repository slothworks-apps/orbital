import { describe, expect, it } from 'vitest';
import { fileEditOf } from '@orbital/shared/toolActions';
import type { ImageWriter } from '../../src/images/store.js';
import { CODEX_TOOL_SERVER, commandAsWritten, failureText, mcpCall, rowsOf } from '../../src/providers/codex/items.js';
import { hasMethod, modesFrom, threadSettings } from '../../src/providers/codex/modes.js';
import { startMode } from '../../src/providers/modes.js';
import { ask, notification, threadItem, versionOf } from '../../src/providers/codex/protocol.js';
import { answerToQuestions } from '../../src/providers/codex/questions.js';
import { DisconnectedError, RpcError, type RpcClient } from '../../src/providers/codex/rpc.js';

const rows = (item: Record<string, unknown>, images?: ImageWriter) => rowsOf(threadItem({ id: 'i', ...item })!, { images });
const keep = { put: (mediaType: string, base64: string) => ({ ref: `${mediaType}:${base64}`, w: 1, h: 1, bytes: 1 }) } as unknown as ImageWriter;

describe('a Codex command', () => {
  it.each([
    [`/bin/zsh -lc 'echo either'`, 'echo either'],
    ['/bin/zsh -lc ls', 'ls'],
    [`bash -lc 'echo '"'"'x'"'"' && ls'`, `echo 'x' && ls`],
    [`/bin/bash -c "say \\"hi\\" \\n"`, 'say "hi" \\n'],
    // More than the one word, or not plain: shown as Codex ran it.
    [`/bin/zsh -lc 'ls' extra`, `/bin/zsh -lc 'ls' extra`],
    ['/bin/zsh -lc "echo $HOME"', '/bin/zsh -lc "echo $HOME"'],
    [`/bin/zsh -lc 'open`, `/bin/zsh -lc 'open`],
    ['git status', 'git status'],
  ])('%s was written as %s', (ran, written) => {
    expect(commandAsWritten(ran)).toBe(written);
  });
});

describe('a Codex file change', () => {
  const change = (kind: Record<string, unknown>, diff: string) => {
    const { calls } = rows({ type: 'fileChange', status: 'completed', changes: [{ path: '/p/a', kind, diff }] });
    return fileEditOf(calls[0].action!, calls[0].toolInput);
  };

  it('makes a hunk of the content of a new and of a deleted file', () => {
    expect(change({ type: 'add' }, 'one\ntwo\n')).toMatchObject({ diff: '@@ -0,0 +1,2 @@\n+one\n+two\n' });
    expect(change({ type: 'delete' }, 'one')).toMatchObject({ diff: '@@ -1 +0,0 @@\n-one\n\\ No newline at end of file\n' });
    expect(change({ type: 'add' }, '')).toMatchObject({ diff: '' });
  });

  it('takes the note about the move off a moved file, and leaves the same words in a hunk', () => {
    const hunk = '@@ -1 +1 @@\n-x\n+Moved to: here\n';
    expect(change({ type: 'update', move_path: '/p/b' }, `${hunk}\n\nMoved to: /p/b`)).toMatchObject({ path: '/p/b', from: '/p/a', diff: hunk });
    expect(change({ type: 'update', move_path: '/p/b' }, 'Moved to: /p/b')).toMatchObject({ diff: '' });
    expect(change({ type: 'update', move_path: null }, hunk)).toMatchObject({ path: '/p/a', diff: hunk });
  });

  it('skips a change of a kind it does not know, and keeps the others', () => {
    const { calls } = rows({
      type: 'fileChange', status: 'completed',
      changes: [{ path: '/p/a', kind: { type: 'link' }, diff: '' }, { path: '/p/b', kind: { type: 'add' }, diff: 'x\n' }],
    });
    expect(calls.map(({ id, action }) => [id, action])).toEqual([['i', { kind: 'edit', change: 'create', path: '/p/b' }]]);
  });
});

describe('other Codex items', () => {
  it('keep the image one made, by what its bytes are', () => {
    const { calls, outcome } = rows({ type: 'imageGeneration', status: 'completed', revisedPrompt: 'a planet', result: 'iVBORxyz', savedPath: '/p/i.png' }, keep);
    expect(calls[0].action).toEqual({ kind: 'image', path: '/p/i.png' });
    expect(outcome[0].images).toMatchObject([{ ref: 'image/png:iVBORxyz' }]);
    // The row of the call is out before either is known.
    expect(outcome[0].picture).toEqual({ path: '/p/i.png', prompt: 'a planet' });
  });

  it('say of an image that was not made whether the usage limit is why', () => {
    const failed = (failure: object | null) =>
      rows({ type: 'imageGeneration', status: 'failed', revisedPrompt: null, result: '', failure }).outcome[0];
    expect(failed({ type: 'usageLimitExceeded', limitId: 'codex', resetsAt: 1_798_582_885 }))
      .toMatchObject({ isError: true, picture: { limit: { resetsAt: '2026-12-29T22:21:25.000Z' } } });
    // Codex gave no words for it: these are not to be quoted as its own.
    expect(failed(null)).toMatchObject({ isError: true, saidBy: 'orbital' });
    expect(failed(null)).not.toHaveProperty('picture');
  });

  it('of a kind it does not know are a plain row with the type', () => {
    const { calls, outcome } = rows({ type: 'timeTravel', to: 1999 });
    expect(calls).toMatchObject([{ toolName: 'timeTravel', toolInput: { to: 1999 }, action: { kind: 'other' } }]);
    expect(outcome).toHaveLength(1);
  });

  it('have a call and no result until they are over', () => {
    expect(rows({ type: 'commandExecution', command: 'ls', status: 'inProgress' })).toMatchObject({ calls: [{ id: 'i' }], outcome: [] });
  });
});

describe('what Codex says', () => {
  it('is skipped where it is unknown or not whole', () => {
    expect(notification('thread/sparkled', { threadId: 't' })).toBeNull();
    expect(notification('item/started', { threadId: 't', item: { type: 'agentMessage' } })).toBeNull();
    expect(notification('item/agentMessage/delta', { threadId: 't', itemId: 'i' })).toBeNull();
    expect(ask('item/commandExecution/requestApproval', { threadId: 't' })).toBeNull();
    expect(ask('mcpServer/elicitation/request', { threadId: 't', serverName: 's', _meta: null })).toBeNull();
  });

  it('about a failure is read out of the raw answer of its server', () => {
    const said = (message: string) => failureText({ error: { message, details: null, code: null } });
    expect(said('{"error":{"message":"No."}}')).toBe('No.');
    expect(said('{"detail":"Nor this."}')).toBe('Nor this.');
    expect(said('{"error":{}}')).toBe('{"error":{}}');
    expect(said('Plain.')).toBe('Plain.');
  });

  it('holds its version', () => {
    expect(versionOf({ userAgent: 'orbital/0.180.0 (Mac OS; arm64)' })).toBe('0.180.0');
    expect(versionOf({ userAgent: 'something else' })).toBeNull();
  });
});

describe('modes from Codex', () => {
  const anything = { reviewers: null, policies: null };
  const offered = (offer: Partial<Parameters<typeof modesFrom>[0]>) => {
    const modes = modesFrom({ profiles: [':read-only', ':workspace', ':danger-full-access', 'mine'], plans: true, reviews: true, requirements: anything, ...offer });
    return { modes, ids: modes.list.map(({ id }) => id) };
  };

  it('are the three of its menu, then Plan, and neither its read-only sandbox nor the user’s own profiles', () => {
    expect(offered({}).ids).toEqual([':workspace', 'approve-for-me', ':danger-full-access', 'plan']);
    expect(startMode(offered({}).modes, ':read-only')).toBe(':read-only');
    expect(startMode(offered({}).modes, 'mine')).toBe('plan');
  });

  it('leave out what is not installed or not allowed', () => {
    expect(offered({ reviews: false }).ids).not.toContain('approve-for-me');
    expect(offered({ requirements: { ...anything, reviewers: ['user'] } }).ids).not.toContain('approve-for-me');
    expect(offered({ requirements: { ...anything, reviewers: ['auto_review'] } }).ids).not.toContain(':workspace');
    expect(offered({ requirements: { ...anything, policies: ['on-request'] } }).ids).not.toContain(':danger-full-access');
    const strict = offered({ profiles: [':read-only'] });
    expect(strict.ids).toEqual(['plan']);
    expect(strict.modes).toMatchObject({ default: 'plan', plan: { approvedInto: ':read-only' } });
    expect(offered({ plans: false }).modes.plan).toBeUndefined();
  });

  it('say who is asked, whatever the user’s configuration says', () => {
    expect(['plan', ':workspace', 'approve-for-me'].map((mode) => threadSettings(mode))).toEqual([
      { permissions: ':read-only', approvalPolicy: 'on-request', approvalsReviewer: 'user' },
      { permissions: ':workspace', approvalPolicy: 'on-request', approvalsReviewer: 'user' },
      { permissions: ':workspace', approvalPolicy: 'on-request', approvalsReviewer: 'auto_review' },
    ]);
  });
});

describe('a method of Codex’s', () => {
  const answering = (error?: Error) => ({ call: () => (error ? Promise.reject(error) : Promise.resolve({})) }) as unknown as RpcClient;

  it('is missing only when Codex says it knows none such', async () => {
    expect(await hasMethod(answering(new RpcError('Invalid request: unknown variant `a/b`, expected one of `c`', -32600)), 'a/b')).toBe(false);
    expect(await hasMethod(answering(new RpcError('Invalid request: missing field `threadId`', -32600)), 'a/b')).toBe(true);
    expect(await hasMethod(answering(), 'a/b')).toBe(true);
    // A process that died has said nothing of its methods.
    await expect(hasMethod(answering(new DisconnectedError('gone')), 'a/b')).rejects.toThrow('gone');
  });
});

it('a message to another session is one through Orbital’s own tools, not a namesake’s', () => {
  const args = { operation: 'send_message', params: { id: 'other', text: 'Done.' } };
  expect(mcpCall('c', CODEX_TOOL_SERVER, 'orbital_act', args).action).toEqual({ kind: 'sessionMessage', does: 'send', target: 'other' });
  expect(mcpCall('c', 'orbital', 'orbital_act', args).action).toEqual({ kind: 'mcp', server: 'orbital', tool: 'orbital_act' });
});

describe('an answer to Codex’s own questions', () => {
  const question = (id: string) => ({ id, question: `${id}?`, header: '', secret: false, options: [{ label: 'Yes', description: '' }] });

  it('is the option by its label, other words as a note, and nothing for one left out', () => {
    const input = { answers: { 'a?': 'Yes', 'b?': 'Maybe' } };
    expect(answerToQuestions(['a', 'b', 'c'].map(question), { allowed: true, input })).toEqual({
      answers: { a: { answers: ['Yes'] }, b: { answers: ['user_note: Maybe'] }, c: { answers: [] } },
    });
  });
});
