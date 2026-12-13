/**
 * The routes a client reads, deletes and restores a session's notes through
 * (spec 2026-12-12-session-notes-design § How the Mac keeps it). Each answers
 * 403 `session_notes_disabled` while the Labs switch is off: the notes are
 * kept, only hidden. All are on the phone's allowlist in the `sessions` group.
 */

import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { OrbitalDb } from '../db/database.js';
import { sessions } from '../db/schema.js';
import type { NotesService } from './service.js';

export interface NoteRoutesContext {
  db: OrbitalDb;
  notes: NotesService;
}

export function registerNoteRoutes(app: FastifyInstance, ctx: NoteRoutesContext): void {
  const { db, notes } = ctx;
  const sessionExists = (id: string) => db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, id)).get() !== undefined;

  /** The session's notes, newest first, the user's deleted ones included and marked (`deletedAt`) so a row can offer Undo. */
  app.get('/api/sessions/:id/notes', (req, reply) => {
    const { id } = req.params as { id: string };
    if (!notes.isEnabled()) return reply.code(403).send({ error: 'session_notes_disabled' });
    if (!sessionExists(id)) return reply.code(404).send({ error: 'not found' });
    return { notes: notes.list(id, { withDeleted: true }) };
  });

  /** One click, no confirmation (spec § What the user does): marked, restorable for ever; every open client is told. */
  app.delete('/api/sessions/:id/notes/:noteId', (req, reply) => {
    const { id, noteId } = req.params as { id: string; noteId: string };
    if (!notes.isEnabled()) return reply.code(403).send({ error: 'session_notes_disabled' });
    if (!notes.deleteByUser(id, noteId)) return reply.code(404).send({ error: 'not found' });
    return { ok: true };
  });

  /** Undo, from the panel or the transcript row, at any time after (spec § What the user does). */
  app.post('/api/sessions/:id/notes/:noteId/restore', (req, reply) => {
    const { id, noteId } = req.params as { id: string; noteId: string };
    if (!notes.isEnabled()) return reply.code(403).send({ error: 'session_notes_disabled' });
    if (!notes.restore(id, noteId)) return reply.code(404).send({ error: 'not found' });
    return { ok: true };
  });
}
