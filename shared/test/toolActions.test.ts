import { describe, expect, it } from 'vitest';
import { actionOf, fileEditOf, sentMessageOf, startedSessionOf, startedSessionText, toolActionOf, type ToolAction } from '../src/toolActions.js';

const FILE = '/w/a.ts';

describe('toolActionOf', () => {
  it.each<[string, unknown, ToolAction]>([
    ['Bash', { command: 'npm test', description: 'Run the tests' }, { kind: 'shell' }],
    ['Edit', { file_path: FILE, old_string: 'a', new_string: 'b' }, { kind: 'edit', change: 'replace', path: FILE }],
    ['MultiEdit', { file_path: FILE, edits: [] }, { kind: 'edit', change: 'multi', path: FILE }],
    ['Write', { file_path: FILE, content: 'x' }, { kind: 'edit', change: 'write', path: FILE }],
    ['NotebookEdit', { notebook_path: '/w/a.ipynb', new_source: 'x' }, { kind: 'edit', change: 'notebook', path: '/w/a.ipynb' }],
    ['Read', { file_path: FILE, limit: 10 }, { kind: 'read', path: FILE }],
    ['Grep', { pattern: 'foo', path: '/w' }, { kind: 'search', pattern: 'foo' }],
    ['Glob', { pattern: '**/*.ts' }, { kind: 'search', pattern: '**/*.ts' }],
    ['WebSearch', { query: 'orbits' }, { kind: 'web', does: 'search', target: 'orbits' }],
    ['WebFetch', { url: 'https://example.com', prompt: 'p' }, { kind: 'web', does: 'fetch', target: 'https://example.com' }],
    ['Agent', { description: 'Look', subagent_type: 'Explore', prompt: 'p' }, { kind: 'subagent', description: 'Look', agentType: 'Explore' }],
    ['Task', { description: 'Look' }, { kind: 'subagent', description: 'Look' }],
    ['AskUserQuestion', { questions: [] }, { kind: 'question' }],
    ['ExitPlanMode', { plan: '# Plan' }, { kind: 'plan' }],
    ['Skill', { skill: 'review' }, { kind: 'other', label: 'review' }],
    ['mcp__github__list_repos', { owner: 'x' }, { kind: 'mcp', server: 'github', tool: 'list_repos' }],
    ['mcp__plugin_a_b__browser_take_screenshot', {}, { kind: 'mcp', server: 'plugin_a_b', tool: 'browser_take_screenshot', screenshot: true }],
    // The server's own name says nothing about what its tool does.
    ['mcp__screenshots__list', {}, { kind: 'mcp', server: 'screenshots', tool: 'list' }],
    ['mcp__srv__a__b', {}, { kind: 'mcp', server: 'srv', tool: 'a__b' }],
    ['mcp__srv', {}, { kind: 'mcp', server: 'srv', tool: '' }],
    ['SomethingNew', { file_path: FILE, command: 'x' }, { kind: 'other' }],
    ['bash', { command: 'x' }, { kind: 'other' }],
    ['constructor', {}, { kind: 'other' }],
    ['', {}, { kind: 'other' }],
  ])('%s', (name, input, action) => {
    expect(toolActionOf(name, input)).toEqual(action);
  });

  it.each([[undefined], [null], ['text'], [7], [[]], [['file_path']], [{}], [{ file_path: 42, notebook_path: null, pattern: {}, query: [], url: 1, description: false, subagent_type: 2, skill: 3 }]])(
    'keeps the kind and leaves out what the input %j does not say',
    (input) => {
      const kinds: Record<string, ToolAction> = {
        Bash: { kind: 'shell' },
        Edit: { kind: 'edit', change: 'replace' },
        Write: { kind: 'edit', change: 'write' },
        NotebookEdit: { kind: 'edit', change: 'notebook' },
        Read: { kind: 'read' },
        Grep: { kind: 'search' },
        WebFetch: { kind: 'web', does: 'fetch' },
        WebSearch: { kind: 'web', does: 'search' },
        Agent: { kind: 'subagent' },
        Skill: { kind: 'other' },
        mcp__a__b: { kind: 'mcp', server: 'a', tool: 'b' },
      };
      for (const [name, action] of Object.entries(kinds)) {
        // Strict: a field set to undefined would tell a live row from its reloaded twin.
        expect(toolActionOf(name, input)).toStrictEqual(action);
        expect(fileEditOf(action, input)).toBeNull();
      }
    },
  );

  it.each([[undefined], [null], [7], [{}]])('takes a name that is no text: %j', (name) => {
    expect(toolActionOf(name, { command: 'x' })).toEqual({ kind: 'other' });
  });
});

describe('actionOf', () => {
  it('believes the action that came, and derives one only when none did', () => {
    const action: ToolAction = { kind: 'shell' };
    expect(actionOf({ toolName: 'exec_command', toolInput: {}, action })).toBe(action);
    expect(actionOf({ toolName: 'Read', toolInput: { file_path: FILE } })).toEqual({ kind: 'read', path: FILE });
    expect(actionOf({})).toEqual({ kind: 'other' });
  });
});

describe('fileEditOf', () => {
  const edit = (name: string, input: unknown) => fileEditOf(toolActionOf(name, input), input);

  it('reads each edit whole', () => {
    expect(edit('Edit', { file_path: FILE, old_string: 'a', new_string: '', replace_all: true }))
      .toEqual({ change: 'replace', path: FILE, before: 'a', after: '', replaceAll: true });
    expect(edit('MultiEdit', { file_path: FILE, edits: [{ old_string: 'a', new_string: 'b' }] }))
      .toEqual({ change: 'multi', path: FILE, edits: [{ before: 'a', after: 'b', replaceAll: false }] });
    expect(edit('Write', { file_path: FILE, content: '' })).toEqual({ change: 'write', path: FILE, content: '' });
    expect(edit('NotebookEdit', { notebook_path: '/n.ipynb', new_source: 'x', edit_mode: 'insert', cell_id: 'c' }))
      .toEqual({ change: 'notebook', path: '/n.ipynb', source: 'x', mode: 'insert', cellId: 'c' });
  });

  it('is null for a call that is no edit or is not whole', () => {
    expect(edit('Read', { file_path: FILE })).toBeNull();
    expect(edit('Edit', { file_path: FILE, old_string: 'a' })).toBeNull();
    expect(edit('Write', { file_path: FILE })).toBeNull();
    expect(edit('MultiEdit', { file_path: FILE, edits: 'no' })).toBeNull();
    expect(edit('MultiEdit', { file_path: FILE, edits: [{ old_string: 'a', new_string: 'b' }, null] })).toBeNull();
    // A change only a newer Mac knows.
    expect(fileEditOf({ kind: 'edit', change: 'merge' as never, path: FILE }, { diff: '' })).toBeNull();
  });

  it('reads a change that came as a diff', () => {
    const diff = '@@ -1 +1 @@\n-a\n+b\n';
    expect(fileEditOf({ kind: 'edit', change: 'patch', path: FILE }, { path: FILE, diff }))
      .toEqual({ change: 'patch', path: FILE, diff, from: null });
    expect(fileEditOf({ kind: 'edit', change: 'move', path: '/w/b.ts' }, { path: '/w/b.ts', from: FILE, diff: '' }))
      .toEqual({ change: 'move', path: '/w/b.ts', diff: '', from: FILE });
    expect(fileEditOf({ kind: 'edit', change: 'delete', path: FILE }, { path: FILE })).toBeNull();
  });
});

describe('a message to another session', () => {
  const sending = { operation: 'send_message', params: { id: 's2', text: 'Both are done.' } };
  const spawning = { prompt: 'Draw the hero.', cwd: '/w' };

  it('is told by what the call says, with the message in its input', () => {
    const send = toolActionOf('mcp__orbital__orbital_act', sending);
    expect(send).toEqual({ kind: 'sessionMessage', does: 'send', target: 's2' });
    expect(sentMessageOf(send, sending)).toBe('Both are done.');
    const spawn = toolActionOf('mcp__orbital__spawn_session', spawning);
    expect(spawn).toEqual({ kind: 'sessionMessage', does: 'start' });
    expect(sentMessageOf(spawn, spawning)).toBe('Draw the hero.');
  });

  it.each([
    ['another operation', 'mcp__orbital__orbital_act', { operation: 'end_session', params: { id: 's2', text: 'x' } }],
    ['one without its message', 'mcp__orbital__orbital_act', { operation: 'send_message', params: { id: 's2' } }],
    ['a read', 'mcp__orbital__orbital_read', sending],
    ['another server', 'mcp__other__orbital_act', sending],
    ['the name alone', 'mcp__orbital__spawn_session', undefined],
  ])('%s is a plain call', (_what, name, input) => {
    expect(toolActionOf(name, input).kind).toBe('mcp');
  });

  it('names the session it started once the call is answered', () => {
    const start = toolActionOf('mcp__orbital__spawn_session', spawning);
    expect(startedSessionOf(start, `${startedSessionText('a1b2-c3', '/w')} It runs on its own.`)).toBe('a1b2-c3');
    expect(startedSessionOf(start, '{"ok":true,"sessionId":"a1b2-c3"}')).toBe('a1b2-c3');
    expect(startedSessionOf(start, 'Could not start the session: no such directory')).toBeUndefined();
    expect(startedSessionOf(toolActionOf('mcp__orbital__orbital_act', sending), startedSessionText('x', '/w'))).toBeUndefined();
  });
});
