/**
 * Session notes on the Mac (spec 2026-12-12-session-notes-design): the four
 * tools every Orbital session gets while the Labs switch is on, the rules
 * they keep, the sentence the session's appendix carries, and the
 * `session_notes` rows they write. Unlike the progress list, notes are not
 * folded from the transcript: the user deletes them from the UI, which the
 * transcript cannot represent, and they outlive a rewind. A user's deletion
 * only marks the row, so it can be restored for ever; the agent no longer
 * sees a deleted note and is not told of the deletion or the restore.
 */

import { randomBytes } from 'node:crypto';
import { tool } from '@anthropic-ai/claude-agent-sdk';
import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  NOTES_ADD_TOOL_NAME, NOTES_LIST_TOOL_NAME, NOTES_PER_SESSION_MAX, NOTES_REMOVE_TOOL_NAME, NOTES_TOOLS,
  NOTES_UPDATE_TOOL_NAME, NOTE_BODY_MAX, NOTE_TITLE_MAX, noteResultText, type SessionNote,
} from '@orbital/shared/notes';
import type { OrbitalDb } from '../db/database.js';
import { sessionNotes } from '../db/schema.js';
import type { SessionTools } from '../providers/claude/sessionTools.js';
import { refuseSubagents, textAnswer } from '../runner/mainSessionTools.js';

/** The appendix's paragraph for a session with the note tools (spec § Who writes notes). */
export const SESSION_NOTES_INSTRUCTION =
  `You can keep notes for the user in this session with ${NOTES_ADD_TOOL_NAME}, ${NOTES_UPDATE_TOOL_NAME}, ` +
  `${NOTES_REMOVE_TOOL_NAME} and ${NOTES_LIST_TOOL_NAME}; Orbital shows them beside the session. ` +
  'Save a note when the user asks for one, with `asked` true. On your own (`asked` false), save one only for ' +
  'something durable the user will come back to: a procedure, a command, where something lives, a decision. Prefer ' +
  'updating an existing note to adding a near-duplicate. Never put secrets in a note: passwords, tokens or keys.';

/** Answered to a subagent's call: notes are the main session's. */
export const SUBAGENT_REFUSAL =
  'The note tools are for the main session only. Report back instead, and the main session can save the note.';

/** Answered to a call made after the Labs switch was turned off since the session started. */
export const DISABLED_REFUSAL = 'Session notes are turned off in Orbital. Nothing was written.';

const RETRY = 'Nothing was written; fix it and call again.';

/** What a call to change a note asks for, before it is checked. */
export interface NoteInput {
  title?: string;
  body?: string;
}

/** `notes_add`'s input: a note, and whether the user asked for it. */
export interface NewNote {
  title: string;
  body: string;
  asked: boolean;
}

/** Why a title cannot be kept, or null when it can. */
function titleRefusal(title: string): string | null {
  const trimmed = title.trim();
  if (trimmed === '') return `A note needs a title. ${RETRY}`;
  if (/[\r\n]/.test(trimmed)) return `A note's title is one line. ${RETRY}`;
  if (trimmed.length > NOTE_TITLE_MAX) return `A note's title is at most ${NOTE_TITLE_MAX} characters; this one has ${trimmed.length}. ${RETRY}`;
  return null;
}

/** Why a body cannot be kept, or null when it can. */
function bodyRefusal(body: string): string | null {
  if (body.trim() === '') return `A note needs a body. ${RETRY}`;
  if (body.length > NOTE_BODY_MAX) {
    return `A note's body is at most ${NOTE_BODY_MAX} characters; this one has ${body.length}. Keep it shorter, or split it into two notes. ${RETRY}`;
  }
  return null;
}

/**
 * Why `notes_add` may not write this note, or null when it may. `count` is
 * how many notes the session holds already.
 */
export function addRefusal(input: NoteInput, count: number): string | null {
  if (count >= NOTES_PER_SESSION_MAX) {
    return `This session holds ${NOTES_PER_SESSION_MAX} notes, the most it may. Update or remove a note first (${NOTES_LIST_TOOL_NAME} lists them). ${RETRY}`;
  }
  return titleRefusal(input.title ?? '') ?? bodyRefusal(input.body ?? '');
}

/** Why `notes_update` may not apply this change, or null when it may. */
export function updateRefusal(input: NoteInput): string | null {
  if (input.title === undefined && input.body === undefined) return `Send a new \`title\`, a new \`body\`, or both. ${RETRY}`;
  return (input.title !== undefined ? titleRefusal(input.title) : null)
    ?? (input.body !== undefined ? bodyRefusal(input.body) : null);
}

/** A new note id: short and opaque, in the alphabet the result line reads. */
function newNoteId(): string {
  return randomBytes(6).toString('base64url');
}

/** `notes_list`'s answer: every note with its id, newest first. */
function listText(notes: readonly SessionNote[]): string {
  if (notes.length === 0) return 'This session has no notes.';
  return notes
    .map((note) => `## ${note.title}\nid: ${note.id} · ${note.asked ? 'the user asked for it' : 'saved on your own'}\n\n${note.body}`)
    .join('\n\n---\n\n');
}

export interface NotesDeps {
  db: OrbitalDb;
  /** The `SESSION_NOTES_ENABLED_KEY` setting, read at the point of use. */
  isEnabled(): boolean;
  /** The session's notes changed: its shape is published again, and open clients read them again. */
  onChange(sessionId: string): void;
  /**
   * `onChange` threw after a note was written: the write stands and the tool
   * answers success, so the failure goes to Orbital's error log
   * (decision errors-are-recorded-not-announced).
   */
  recordError(sessionId: string, err: unknown): void;
  now?: () => number;
}

type Answer = { ok: boolean; text: string };

const NOTE_COLUMNS = {
  id: sessionNotes.id, title: sessionNotes.title, body: sessionNotes.body, asked: sessionNotes.asked,
  createdAt: sessionNotes.createdAt, updatedAt: sessionNotes.updatedAt, deletedAt: sessionNotes.deletedAt,
};

export class NotesService {
  constructor(private readonly deps: NotesDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  isEnabled(): boolean {
    return this.deps.isEnabled();
  }

  /** Tells `onChange`; a throw is recorded, never answered to the agent as a failed write. */
  private changed(sessionId: string): void {
    try {
      this.deps.onChange(sessionId);
    } catch (err) {
      this.deps.recordError(sessionId, err);
    }
  }

  /**
   * The session's notes, newest first; an update does not move one. Only
   * the standing ones — what the agent sees — unless `withDeleted`, which
   * the route uses so a transcript row can offer Undo.
   */
  list(sessionId: string, { withDeleted = false }: { withDeleted?: boolean } = {}): SessionNote[] {
    return this.deps.db
      .select(NOTE_COLUMNS)
      .from(sessionNotes)
      .where(withDeleted ? eq(sessionNotes.sessionId, sessionId) : and(eq(sessionNotes.sessionId, sessionId), isNull(sessionNotes.deletedAt)))
      .orderBy(desc(sessionNotes.createdAt), sql`rowid DESC`)
      .all();
  }

  /** How many notes the session holds; deleted ones do not count. */
  count(sessionId: string): number {
    return this.deps.db
      .select({ n: sql<number>`COUNT(*)` })
      .from(sessionNotes)
      .where(and(eq(sessionNotes.sessionId, sessionId), isNull(sessionNotes.deletedAt)))
      .get()?.n ?? 0;
  }

  /**
   * `ApiSession.noteCount`: how many standing notes the session holds, as a
   * number whenever it has any note rows at all, the user's deleted ones
   * included — 0 when every note is deleted, so a client still knows notes
   * exist here and the switch is on, and keeps offering Undo. Null for a
   * session that never had a note, and for every session while the Labs
   * switch is off: the desktop and the phone alike stop showing them, and
   * nothing is deleted.
   */
  countOf(sessionId: string): number | null {
    if (!this.deps.isEnabled()) return null;
    const row = this.deps.db
      .select({
        all: sql<number>`COUNT(*)`,
        standing: sql<number>`COUNT(*) FILTER (WHERE ${sessionNotes.deletedAt} IS NULL)`,
      })
      .from(sessionNotes)
      .where(eq(sessionNotes.sessionId, sessionId))
      .get();
    return row && row.all > 0 ? row.standing : null;
  }

  /** A standing note of the session: a deleted one is gone for the agent. */
  private find(sessionId: string, noteId: string) {
    return this.deps.db
      .select({ id: sessionNotes.id, title: sessionNotes.title })
      .from(sessionNotes)
      .where(and(eq(sessionNotes.id, noteId), eq(sessionNotes.sessionId, sessionId), isNull(sessionNotes.deletedAt)))
      .get();
  }

  add(sessionId: string, input: NewNote): Answer {
    const refusal = addRefusal(input, this.count(sessionId));
    if (refusal) return { ok: false, text: refusal };
    const at = this.now();
    const note = { id: newNoteId(), title: input.title.trim(), body: input.body };
    this.deps.db.insert(sessionNotes).values({ ...note, asked: input.asked, sessionId, createdAt: at, updatedAt: at }).run();
    this.changed(sessionId);
    return { ok: true, text: noteResultText('saved', note) };
  }

  update(sessionId: string, noteId: string, input: NoteInput): Answer {
    const found = this.find(sessionId, noteId);
    if (!found) return { ok: false, text: `No note with id ${noteId} in this session (${NOTES_LIST_TOOL_NAME} lists them). ${RETRY}` };
    const refusal = updateRefusal(input);
    if (refusal) return { ok: false, text: refusal };
    const title = input.title !== undefined ? input.title.trim() : found.title;
    this.deps.db.update(sessionNotes)
      .set({ title, ...(input.body !== undefined ? { body: input.body } : {}), updatedAt: this.now() })
      .where(and(eq(sessionNotes.sessionId, sessionId), eq(sessionNotes.id, noteId)))
      .run();
    this.changed(sessionId);
    return { ok: true, text: noteResultText('updated', { id: noteId, title }) };
  }

  /**
   * The agent's `notes_remove`: the row goes, there is nothing to restore.
   * Answers the note, or null when the session has no standing note of that id.
   */
  remove(sessionId: string, noteId: string): { id: string; title: string } | null {
    const found = this.find(sessionId, noteId);
    if (!found) return null;
    this.deps.db.delete(sessionNotes).where(and(eq(sessionNotes.sessionId, sessionId), eq(sessionNotes.id, noteId))).run();
    this.changed(sessionId);
    return found;
  }

  /**
   * The user's deletion: the note is marked, hidden from the agent, and
   * restorable for ever. False when the session has no note of that id;
   * deleting one already deleted changes nothing and answers true.
   */
  deleteByUser(sessionId: string, noteId: string): boolean {
    const marked = this.deps.db.update(sessionNotes)
      .set({ deletedAt: this.now() })
      .where(and(eq(sessionNotes.id, noteId), eq(sessionNotes.sessionId, sessionId), isNull(sessionNotes.deletedAt)))
      .run().changes;
    if (marked > 0) this.changed(sessionId);
    return marked > 0 || this.exists(sessionId, noteId);
  }

  /**
   * Undoes the user's deletion. False when the session has no note of that
   * id (the agent removed it since, say). A restore is the user's own act,
   * so it is not held to `NOTES_PER_SESSION_MAX`: the limit is the agent's.
   */
  restore(sessionId: string, noteId: string): boolean {
    const marked = this.deps.db.update(sessionNotes)
      .set({ deletedAt: null })
      .where(and(eq(sessionNotes.id, noteId), eq(sessionNotes.sessionId, sessionId), isNotNull(sessionNotes.deletedAt)))
      .run().changes;
    if (marked > 0) this.changed(sessionId);
    return marked > 0 || this.exists(sessionId, noteId);
  }

  private exists(sessionId: string, noteId: string): boolean {
    return this.deps.db
      .select({ id: sessionNotes.id })
      .from(sessionNotes)
      .where(and(eq(sessionNotes.id, noteId), eq(sessionNotes.sessionId, sessionId)))
      .get() !== undefined;
  }

  /**
   * The new session of a fork, a handoff or a Clear on this device gets a
   * copy of the standing notes under the same ids (spec § Lifecycle): the
   * forked conversation remembers them, so its tool calls and transcript
   * rows keep resolving to the copies. At most
   * `NOTES_PER_SESSION_MAX` of them, the newest. From then on each
   * session's notes change on their own. Called before the new session
   * starts, under the id it will start with, so its first turn already has
   * them; the caller publishes the session once it exists.
   */
  copy(fromId: string, toId: string): void {
    const notes = this.list(fromId).slice(0, NOTES_PER_SESSION_MAX);
    if (notes.length === 0) return;
    this.deps.db.insert(sessionNotes)
      .values(notes.map((note) => ({ ...note, sessionId: toId })))
      .run();
  }

  /** Takes back a `copy` made for a session that then failed to start. */
  drop(sessionId: string): void {
    this.deps.db.delete(sessionNotes).where(eq(sessionNotes.sessionId, sessionId)).run();
  }

  /**
   * What a starting session gets while the Labs switch is on: the four tools,
   * their cards skipped, and the hook that refuses them to subagents.
   * Nothing while it is off; a call made after it was turned off since is
   * refused by the handlers. The session's appendix carries
   * `SESSION_NOTES_INSTRUCTION` on the same condition (`isEnabled`).
   */
  sessionTools(sessionId: string): SessionTools | undefined {
    if (!this.deps.isEnabled()) return undefined;
    return {
      tools: this.tools(sessionId),
      allowedTools: [...NOTES_TOOLS],
      preToolUse: [{ matcher: NOTES_TOOLS.join('|'), hooks: [refuseSubagents(SUBAGENT_REFUSAL)] }],
    };
  }

  /** A handler's answer as the MCP result, refused while the switch is off. */
  private answer(run: () => Answer) {
    return Promise.resolve(textAnswer(this.deps.isEnabled() ? run() : { ok: false, text: DISABLED_REFUSAL }));
  }

  private tools(sessionId: string) {
    // Deferred behind ToolSearch, the agent would have to go looking for them first.
    const always = { alwaysLoad: true };
    return [
      tool(
        NOTES_ADD_TOOL_NAME,
        'Save a note for the user in this session: a short one-line title and a markdown body. Orbital shows the ' +
          'session\'s notes beside it. Save one when the user asks; on your own only for something durable they will come ' +
          'back to (a procedure, a command, where something lives, a decision). Never put secrets in a note. ' +
          `At most ${NOTES_PER_SESSION_MAX} notes per session; prefer ${NOTES_UPDATE_TOOL_NAME} to a near-duplicate.`,
        {
          title: z.string().describe(`One line, at most ${NOTE_TITLE_MAX} characters.`),
          body: z.string().describe(`Markdown, at most ${NOTE_BODY_MAX} characters.`),
          asked: z.boolean().describe('True when the user asked for this note; false when you save it on your own. The user sees which.'),
        },
        (args) => this.answer(() => this.add(sessionId, args)),
        always,
      ),
      tool(
        NOTES_UPDATE_TOOL_NAME,
        `Change a note of this session: a new title, a new body, or both. The id comes from ${NOTES_LIST_TOOL_NAME} or ` +
          `${NOTES_ADD_TOOL_NAME}'s result. The note keeps its place in the list.`,
        {
          id: z.string(),
          title: z.string().optional().describe(`One line, at most ${NOTE_TITLE_MAX} characters.`),
          body: z.string().optional().describe(`Markdown, at most ${NOTE_BODY_MAX} characters; replaces the whole body.`),
        },
        ({ id, ...input }) => this.answer(() => this.update(sessionId, id, input)),
        always,
      ),
      tool(
        NOTES_REMOVE_TOOL_NAME,
        'Remove a note of this session that is no longer true or useful.',
        { id: z.string() },
        ({ id }) => this.answer(() => {
          const removed = this.remove(sessionId, id);
          return removed
            ? { ok: true, text: noteResultText('removed', removed) }
            : { ok: false, text: `No note with id ${id} in this session (${NOTES_LIST_TOOL_NAME} lists them).` };
        }),
        always,
      ),
      tool(
        NOTES_LIST_TOOL_NAME,
        'List this session\'s notes with their ids, titles and bodies, newest first. The user may have deleted some ' +
          'since you saved them.',
        {},
        () => this.answer(() => ({ ok: true, text: listText(this.list(sessionId)) })),
        always,
      ),
    ];
  }
}
