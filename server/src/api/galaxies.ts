/** The routes of the groups of sessions (spec 2026-12-29-galaxy-design). */

import type { FastifyInstance } from 'fastify';
import type { EndGalaxyResult } from '@orbital/shared/galaxies';
import type { GalaxyService } from '../galaxies/service.js';
import type { SessionRow, SessionSource, SessionStatus } from '../types.js';

export interface GalaxyRouteDeps {
  galaxies: GalaxyService;
  sessionExists: (id: string) => boolean;
  statusOf: (row: SessionRow) => SessionStatus;
  /** Who holds the session now: a terminal's is not Orbital's to end. */
  sourceOf: (row: SessionRow) => SessionSource;
  /** The user's End, its worktree kept. */
  end: (row: SessionRow) => Promise<void>;
  /** A session of an End group that would not end. */
  failed: (sessionId: string, err: unknown) => void;
  publish: (sessionId: string) => void;
}

/** The body's session ids, or null when it names none or anything else. */
function idsOf(body: unknown): string[] | null {
  const ids = (body as { sessionIds?: unknown } | null)?.sessionIds;
  return Array.isArray(ids) && ids.length > 0 && ids.every((id) => typeof id === 'string') ? ids : null;
}

const nameOf = (body: unknown): unknown => (body as { name?: unknown } | null)?.name;

export function registerGalaxyRoutes(app: FastifyInstance, deps: GalaxyRouteDeps): void {
  const { galaxies, publish } = deps;
  // One that has ended is told of when it is reopened.
  const publishMembers = (id: string) => { for (const row of galaxies.open(id)) publish(row.id); };

  app.post('/api/galaxies', (req, reply) => {
    const ids = idsOf(req.body);
    if (!ids) return reply.code(400).send({ error: 'invalid_body' });
    const galaxy = galaxies.create(ids);
    if (!galaxy) return reply.code(400).send({ error: 'invalid_sessions', message: 'A group takes at least two sessions of this device.' });
    publishMembers(galaxy.id);
    return reply.code(201).send(galaxy);
  });

  app.post('/api/galaxies/:id/sessions', (req, reply) => {
    const { id } = req.params as { id: string };
    const ids = idsOf(req.body);
    if (!ids) return reply.code(400).send({ error: 'invalid_body' });
    if (!galaxies.add(id, ids)) return reply.code(404).send({ error: 'not found' });
    for (const sessionId of ids) publish(sessionId);
    return { ok: true };
  });

  app.delete('/api/sessions/:id/galaxy', (req, reply) => {
    const { id } = req.params as { id: string };
    if (!deps.sessionExists(id)) return reply.code(404).send({ error: 'not found' });
    galaxies.takeOut(id);
    publish(id);
    return { ok: true };
  });

  app.patch('/api/galaxies/:id', (req, reply) => {
    const { id } = req.params as { id: string };
    const name = nameOf(req.body);
    if (typeof name !== 'string' || name.trim() === '') return reply.code(400).send({ error: 'invalid_name' });
    if (!galaxies.rename(id, name)) return reply.code(404).send({ error: 'not found' });
    publishMembers(id);
    return { ok: true };
  });

  // Ungroup: the sessions go on, side by side.
  app.delete('/api/galaxies/:id', (req, reply) => {
    const { id } = req.params as { id: string };
    if (!galaxies.exists(id)) return reply.code(404).send({ error: 'not found' });
    for (const sessionId of galaxies.dissolve(id)) publish(sessionId);
    return { ok: true };
  });

  // End group: every session of it that is Orbital's, at once. Taken back
  // with `reopen` for each one the answer names.
  app.post('/api/galaxies/:id/end', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!galaxies.exists(id)) return reply.code(404).send({ error: 'not found' });
    const open = galaxies.open(id).filter((row) => deps.sourceOf(row) === 'web');
    const cutOff = open.filter((row) => deps.statusOf(row) === 'working').map((row) => row.id);
    // One that would not end takes nobody's Undo away.
    const failed = new Set<string>();
    await Promise.all(open.map((row) => deps.end(row).catch((err: unknown) => {
      failed.add(row.id);
      deps.failed(row.id, err);
    })));
    // One still being set up was discarded, not ended: there is nothing to reopen.
    const ended = open.map((row) => row.id).filter((sid) => !failed.has(sid) && deps.sessionExists(sid));
    return { ended, cutOff: cutOff.filter((sid) => ended.includes(sid)) } satisfies EndGalaxyResult;
  });
}
