import { describe, expect, it } from 'vitest';
import {
  NOTES_ADD_TOOL, NOTES_PER_SESSION_MAX, NOTES_TOOLS, NOTE_BODY_MAX, NOTE_TITLE_MAX, noteResultText, readNoteResult,
} from '@orbital/shared/notes';
import { claudeSessionTools } from '../src/providers/claude/sessionTools.js';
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
  const state = { enabled: true, changes: [] as string[], errors: [] as string[], failChange: false, now: 1000 };
  const service = new NotesService({
    db,
    isEnabled: () => state.enabled,
    onChange: (id) => {
      if (state.failChange) throw new Error('publish failed');
      state.changes.push(id);
    },
    recordError: (id, err) => state.errors.push(`${id}: ${(err as Error).message}`),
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
  it('adds, lists newest first, updates in place and removes, publishing each change', () => {
    const { service, state } = makeService();
    const a = idOf(service.add('s', { title: ' First ', body: 'one', asked: true }));
    const b = idOf(service.add('s', { title: 'Second', body: 'two', asked: false }));
    expect(service.list('s').map((n) => [n.title, n.asked])).toEqual([['Second', false], ['First', true]]);
    const updated = service.update('s', a, { body: 'one, again' });
    expect(readNoteResult(updated.text)).toEqual({ change: 'updated', id: a, title: 'First' });
    // An update does not move the note.
    expect(service.list('s').map((n) => [n.title, n.body])).toEqual([['Second', 'two'], ['First', 'one, again']]);
    expect(service.remove('s', b)).toEqual({ id: b, title: 'Second' });
    expect(service.list('s').map((n) => n.id)).toEqual([a]);
    expect(state.changes).toEqual(['s', 's', 's', 's']);
  });

  it('keeps each session to its own notes: another session\'s id is not found', () => {
    const { service } = makeService();
    const a = idOf(service.add('s', { title: 'Mine', body: 'b', asked: true }));
    expect(service.update('t', a, { body: 'x' }).ok).toBe(false);
    expect(service.remove('t', a)).toBeNull();
    expect(service.list('s')).toHaveLength(1);
  });

  it('refuses the add past the limit', () => {
    const { service } = makeService();
    for (let i = 0; i < NOTES_PER_SESSION_MAX; i++) idOf(service.add('s', { title: `n${i}`, body: 'b', asked: true }));
    const refused = service.add('s', { title: 'one more', body: 'b', asked: true });
    expect(refused.ok).toBe(false);
    expect(service.count('s')).toBe(NOTES_PER_SESSION_MAX);
  });

  it('carries a count once the session has had a note, 0 when all are deleted, and only while the switch is on', () => {
    const { service, state } = makeService();
    expect(service.countOf('s')).toBeNull();
    const a = idOf(service.add('s', { title: 't', body: 'b', asked: true }));
    expect(service.countOf('s')).toBe(1);
    service.deleteByUser('s', a);
    // Notes still exist here: the client keeps the Undo of the deleted one alive.
    expect(service.countOf('s')).toBe(0);
    service.restore('s', a);
    expect(service.countOf('s')).toBe(1);
    state.enabled = false;
    expect(service.countOf('s')).toBeNull();
    // Hidden, not deleted.
    expect(service.count('s')).toBe(1);
  });

  it('copies the notes to a new session under the same ids; from then on each changes on its own', () => {
    const { service } = makeService();
    const a = idOf(service.add('s', { title: 'A', body: 'a', asked: true }));
    const b = idOf(service.add('s', { title: 'B', body: 'b', asked: true }));
    service.copy('s', 't');
    const copied = service.list('t');
    expect(copied.map((n) => [n.id, n.title])).toEqual([[b, 'B'], [a, 'A']]);
    // The same id names a different note in each session.
    service.remove('s', a);
    expect(service.list('t').map((n) => n.id)).toEqual([b, a]);
    expect(service.update('t', b, { body: 'changed in t' }).ok).toBe(true);
    expect(service.list('s').map((n) => n.body)).toEqual(['b']);
    service.deleteByUser('t', b);
    expect(service.list('s').map((n) => n.id)).toEqual([b]);
  });

  it('records a failed publish and still answers the write as done', () => {
    const { service, state } = makeService();
    state.failChange = true;
    const answer = service.add('s', { title: 'A', body: 'a', asked: true });
    expect(answer.ok).toBe(true);
    expect(service.list('s')).toHaveLength(1);
    expect(state.errors).toEqual(['s: publish failed']);
  });

  it('gives the tools while the switch is on, and refuses a call made after it was turned off', async () => {
    const { service, state } = makeService();
    const tools = claudeSessionTools(service.sessionTools('s')!);
    expect(tools.tools.map((t) => t.name)).toEqual(['notes_add', 'notes_update', 'notes_remove', 'notes_list']);
    expect(tools.allowedTools).toEqual([...NOTES_TOOLS]);
    state.enabled = false;
    const add = tools.tools[0];
    const result = await add.handler({ title: 't', body: 'b', asked: true }, {});
    expect(result).toMatchObject({ isError: true, content: [{ type: 'text', text: DISABLED_REFUSAL }] });
    expect(service.count('s')).toBe(0);
    expect(service.sessionTools('s')).toBeUndefined();
  });

  it('hides a note the user deleted from the agent, the count, the limit and a copy, and restores it', () => {
    const { service, state } = makeService();
    const a = idOf(service.add('s', { title: 'A', body: 'a', asked: true }));
    const b = idOf(service.add('s', { title: 'B', body: 'b', asked: false }));
    state.changes.length = 0;
    expect(service.deleteByUser('s', a)).toBe(true);
    expect(state.changes).toEqual(['s']);
    // Gone for the agent: not listed, not updatable, not removable.
    expect(service.list('s').map((n) => n.id)).toEqual([b]);
    expect(service.update('s', a, { body: 'x' }).ok).toBe(false);
    expect(service.remove('s', a)).toBeNull();
    // Still there for the user's Undo.
    expect(service.list('s', { withDeleted: true }).map((n) => [n.id, n.deletedAt !== null])).toEqual([[b, false], [a, true]]);
    expect(service.count('s')).toBe(1);
    expect(service.countOf('s')).toBe(1);
    service.copy('s', 't');
    expect(service.list('t', { withDeleted: true }).map((n) => n.title)).toEqual(['B']);
    // Deleting it again changes nothing; another session's id is not found.
    expect(service.deleteByUser('s', a)).toBe(true);
    expect(service.deleteByUser('t', a)).toBe(false);
    expect(service.restore('t', a)).toBe(false);
    expect(service.restore('s', a)).toBe(true);
    expect(service.list('s').map((n) => n.id)).toEqual([b, a]);
    expect(service.count('s')).toBe(2);
  });

  it('does not count deleted notes against the limit', () => {
    const { service } = makeService();
    const ids = Array.from({ length: NOTES_PER_SESSION_MAX }, (_, i) => idOf(service.add('s', { title: `n${i}`, body: 'b', asked: false })));
    expect(service.add('s', { title: 'over', body: 'b', asked: false }).ok).toBe(false);
    service.deleteByUser('s', ids[0]);
    expect(service.add('s', { title: 'fits now', body: 'b', asked: false }).ok).toBe(true);
  });

  it('removes for good what the agent removes: nothing to restore', () => {
    const { service } = makeService();
    const a = idOf(service.add('s', { title: 'A', body: 'a', asked: true }));
    service.remove('s', a);
    expect(service.list('s', { withDeleted: true })).toEqual([]);
    expect(service.restore('s', a)).toBe(false);
  });

  it('copies at most the session limit, the newest, and keeps asked and times', () => {
    const { db, service } = makeService();
    // More than the limit can only come from restores; written straight in here.
    const rows = Array.from({ length: NOTES_PER_SESSION_MAX + 3 }, (_, i) => ({
      id: `n${i}`, sessionId: 's', title: `n${i}`, body: 'b', asked: i % 2 === 0, createdAt: 100 + i, updatedAt: 100 + i,
    }));
    db.insert(sessionNotes).values(rows).run();
    service.copy('s', 't');
    const copied = service.list('t');
    expect(copied).toHaveLength(NOTES_PER_SESSION_MAX);
    expect(copied[0]).toMatchObject({ title: `n${NOTES_PER_SESSION_MAX + 2}`, asked: true, createdAt: 100 + NOTES_PER_SESSION_MAX + 2 });
    expect(copied.map((n) => n.title)).not.toContain('n0');
    expect(copied[0].id).toBe(`n${NOTES_PER_SESSION_MAX + 2}`);
    service.drop('t');
    expect(service.list('t', { withDeleted: true })).toEqual([]);
  });

  it('refuses the tools to a subagent, and lets the main session through', async () => {
    const hook = claudeSessionTools(makeService().service.sessionTools('s')!).preToolUse![0];
    expect(new RegExp(`^(${hook.matcher})$`).test(NOTES_ADD_TOOL)).toBe(true);
    const base = {
      hook_event_name: 'PreToolUse' as const, session_id: 's', transcript_path: '', cwd: '/',
      tool_name: NOTES_ADD_TOOL, tool_input: { title: 't', body: 'b', asked: true }, tool_use_id: 'x',
    };
    const signal = new AbortController().signal;
    expect(await hook.hooks[0]({ ...base }, 'x', { signal })).toEqual({});
    expect(await hook.hooks[0]({ ...base, agent_id: 'agent-1' }, 'x', { signal })).toEqual({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: SUBAGENT_REFUSAL },
    });
  });

  it('goes with its session when the session is deleted or swept', () => {
    const { db, service } = makeService();
    idOf(service.add('s', { title: 'A', body: 'a', asked: true }));
    idOf(service.add('t', { title: 'B', body: 'b', asked: true }));
    deleteSessions(db, ['s']);
    expect(db.select().from(sessionNotes).all().map((n) => n.sessionId)).toEqual(['t']);
    sweepSessions(db, 10, 100);
    expect(db.select().from(sessionNotes).all()).toEqual([]);
  });
});

describe('readNoteResult', () => {
  it('reads the line noteResultText writes, tolerant of what a later Mac may put around it', () => {
    const line = noteResultText('saved', { id: 'Ab3_x-9', title: 'Deploy: staging' });
    expect(readNoteResult(line)).toEqual({ change: 'saved', id: 'Ab3_x-9', title: 'Deploy: staging' });
    expect(readNoteResult(`\n  ${line}\r\nasked: yes\nmore`)).toEqual({ change: 'saved', id: 'Ab3_x-9', title: 'Deploy: staging' });
    expect(readNoteResult('A note needs a body. Nothing was written; fix it and call again.')).toBeNull();
    expect(readNoteResult('Note saved (id a b): x')).toBeNull();
    expect(readNoteResult('Note saved (id ab):  ')).toBeNull();
    expect(readNoteResult('')).toBeNull();
  });
});
