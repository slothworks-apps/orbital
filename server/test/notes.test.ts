import { describe, expect, it } from 'vitest';
import {
  NOTES_ADD_TOOL, NOTES_PER_SESSION_MAX, NOTES_TOOLS, NOTE_BODY_MAX, NOTE_TITLE_MAX, readNoteResult,
} from '@orbital/shared/notes';
import { sessionNotes, sessions } from '../src/db/schema.js';
import { DISABLED_REFUSAL, NotesService, SUBAGENT_REFUSAL, addRefusal, updateRefusal } from '../src/notes/service.js';
import { deleteSessions, sweepSessions } from '../src/retention.js';
import { openTmpDb } from './tmp.js';

function makeService() {
  const db = openTmpDb('notes');
  db.insert(sessions).values([
    { id: 's', projectDir: 'p', cwd: '/w', lastAt: 1, source: 'web' },
    { id: 't', projectDir: 'p', cwd: '/w', lastAt: 1, source: 'web' },
  ]).run();
  const state = { enabled: true, changes: [] as string[], now: 1000 };
  const service = new NotesService({
    db,
    isEnabled: () => state.enabled,
    onChange: (id) => state.changes.push(id),
    now: () => state.now++,
  });
  return { db, service, state };
}

/** The id an accepted add answered with. */
function idOf(answer: { ok: boolean; text: string }): string {
  const read = readNoteResult(answer.text);
  if (!answer.ok || !read) throw new Error(`not saved: ${answer.text}`);
  return read.id;
}

describe('note refusals', () => {
  it('refuses a blank or multi-line title and one past the limit, and a blank body or one past the limit', () => {
    expect(addRefusal({ title: ' ', body: 'b' }, 0)).toMatch(/needs a title/);
    expect(addRefusal({ title: 'a\nb', body: 'b' }, 0)).toMatch(/one line/);
    expect(addRefusal({ title: 'x'.repeat(NOTE_TITLE_MAX + 1), body: 'b' }, 0)).toMatch(new RegExp(`at most ${NOTE_TITLE_MAX}`));
    expect(addRefusal({ title: 'x'.repeat(NOTE_TITLE_MAX), body: 'b' }, 0)).toBeNull();
    expect(addRefusal({ title: 't', body: '  ' }, 0)).toMatch(/needs a body/);
    expect(addRefusal({ title: 't', body: 'x'.repeat(NOTE_BODY_MAX + 1) }, 0)).toMatch(new RegExp(`at most ${NOTE_BODY_MAX}`));
  });

  it('refuses an add past the session limit, telling the agent to update or remove one first', () => {
    expect(addRefusal({ title: 't', body: 'b' }, NOTES_PER_SESSION_MAX - 1)).toBeNull();
    expect(addRefusal({ title: 't', body: 'b' }, NOTES_PER_SESSION_MAX)).toMatch(/Update or remove a note first/);
  });

  it('refuses an update that changes nothing, and checks what it does change', () => {
    expect(updateRefusal({})).toMatch(/Send a new `title`/);
    expect(updateRefusal({ body: 'new' })).toBeNull();
    expect(updateRefusal({ title: '' })).toMatch(/needs a title/);
  });
});

describe('NotesService', () => {
  it('adds, lists in creation order, updates in place and removes, publishing each change', () => {
    const { service, state } = makeService();
    const a = idOf(service.add('s', { title: ' First ', body: 'one' }));
    const b = idOf(service.add('s', { title: 'Second', body: 'two' }));
    expect(service.list('s').map((n) => n.title)).toEqual(['First', 'Second']);
    const updated = service.update('s', a, { body: 'one, again' });
    expect(readNoteResult(updated.text)).toEqual({ change: 'updated', id: a, title: 'First' });
    // An update does not move the note.
    expect(service.list('s').map((n) => [n.title, n.body])).toEqual([['First', 'one, again'], ['Second', 'two']]);
    expect(service.remove('s', b)).toEqual({ id: b, title: 'Second' });
    expect(service.list('s').map((n) => n.id)).toEqual([a]);
    expect(state.changes).toEqual(['s', 's', 's', 's']);
  });

  it('keeps each session to its own notes: another session\'s id is not found', () => {
    const { service } = makeService();
    const a = idOf(service.add('s', { title: 'Mine', body: 'b' }));
    expect(service.update('t', a, { body: 'x' }).ok).toBe(false);
    expect(service.remove('t', a)).toBeNull();
    expect(service.list('s')).toHaveLength(1);
  });

  it('refuses the add past the limit', () => {
    const { service } = makeService();
    for (let i = 0; i < NOTES_PER_SESSION_MAX; i++) idOf(service.add('s', { title: `n${i}`, body: 'b' }));
    const refused = service.add('s', { title: 'one more', body: 'b' });
    expect(refused.ok).toBe(false);
    expect(service.count('s')).toBe(NOTES_PER_SESSION_MAX);
  });

  it('carries a count only with notes and while the switch is on', () => {
    const { service, state } = makeService();
    expect(service.countOf('s')).toBeNull();
    idOf(service.add('s', { title: 't', body: 'b' }));
    expect(service.countOf('s')).toBe(1);
    state.enabled = false;
    expect(service.countOf('s')).toBeNull();
    // Hidden, not deleted.
    expect(service.count('s')).toBe(1);
  });

  it('copies the notes to a new session under new ids; from then on each changes on its own', () => {
    const { service } = makeService();
    const a = idOf(service.add('s', { title: 'A', body: 'a' }));
    idOf(service.add('s', { title: 'B', body: 'b' }));
    service.copy('s', 't');
    const copied = service.list('t');
    expect(copied.map((n) => n.title)).toEqual(['A', 'B']);
    expect(copied.map((n) => n.id)).not.toContain(a);
    service.remove('s', a);
    expect(service.list('t')).toHaveLength(2);
  });

  it('gives the tools while the switch is on, and refuses a call made after it was turned off', async () => {
    const { service, state } = makeService();
    const tools = service.sessionTools('s')!;
    expect(tools.tools.map((t) => t.name)).toEqual(['notes_add', 'notes_update', 'notes_remove', 'notes_list']);
    expect(tools.allowedTools).toEqual([...NOTES_TOOLS]);
    expect(service.instructs()).toBe(true);
    state.enabled = false;
    const add = tools.tools[0];
    const result = await add.handler({ title: 't', body: 'b' }, {});
    expect(result).toMatchObject({ isError: true, content: [{ type: 'text', text: DISABLED_REFUSAL }] });
    expect(service.count('s')).toBe(0);
    expect(service.sessionTools('s')).toBeUndefined();
    expect(service.instructs()).toBe(false);
  });

  it('refuses the tools to a subagent, and lets the main session through', async () => {
    const hook = makeService().service.sessionTools('s')!.preToolUse![0];
    expect(new RegExp(`^(${hook.matcher})$`).test(NOTES_ADD_TOOL)).toBe(true);
    const base = {
      hook_event_name: 'PreToolUse' as const, session_id: 's', transcript_path: '', cwd: '/',
      tool_name: NOTES_ADD_TOOL, tool_input: { title: 't', body: 'b' }, tool_use_id: 'x',
    };
    const signal = new AbortController().signal;
    expect(await hook.hooks[0]({ ...base }, 'x', { signal })).toEqual({});
    expect(await hook.hooks[0]({ ...base, agent_id: 'agent-1' }, 'x', { signal })).toEqual({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: SUBAGENT_REFUSAL },
    });
  });

  it('goes with its session when the session is deleted or swept', () => {
    const { db, service } = makeService();
    idOf(service.add('s', { title: 'A', body: 'a' }));
    idOf(service.add('t', { title: 'B', body: 'b' }));
    deleteSessions(db, ['s']);
    expect(db.select().from(sessionNotes).all().map((n) => n.sessionId)).toEqual(['t']);
    sweepSessions(db, 10, 100);
    expect(db.select().from(sessionNotes).all()).toEqual([]);
  });
});
