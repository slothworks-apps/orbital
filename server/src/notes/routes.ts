/**
 * The routes a client reads and deletes a session's notes through (spec
 * 2026-12-12-session-notes-design § How the Mac keeps it). Both answer 403
 * `session_notes_disabled` while the Labs switch is off: the notes are kept,
 * only hidden. Both are on the phone's allowlist in the `sessions` group.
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

  /** The session's notes, in the order they were made. */
  app.get('/api/sessions/:id/notes', (req, reply) => {
    const { id } = req.params as { id: string };
    if (!notes.isEnabled()) return reply.code(403).send({ error: 'session_notes_disabled' });
    if (!sessionExists(id)) return reply.code(404).send({ error: 'not found' });
    return { notes: notes.list(id) };
  });

  /** One click, no confirmation (spec § What the user does); every open client is told. */
  app.delete('/api/sessions/:id/notes/:noteId', (req, reply) => {
    const { id, noteId } = req.params as { id: string; noteId: string };
    if (!notes.isEnabled()) return reply.code(403).send({ error: 'session_notes_disabled' });
    if (!notes.remove(id, noteId)) return reply.code(404).send({ error: 'not found' });
    return { ok: true };
  });
}
