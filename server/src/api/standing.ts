/** The routes of standing agents (spec 2027-01-02-standing-agents-design). */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sessionOfRequest } from '@orbital/shared/remote/segments';
import type { StandingDraft } from '@orbital/shared/standing';
import { StandingRefusal, type StandingService } from '../standing/service.js';

export const ROUND_REFUSAL = {
  error: 'standing_round', message: 'This is a round of a standing agent. It can be read, and it is steered through its agent.',
} as const;

/** Keeps everybody from writing to a round: it takes nothing but reading, whoever asks. */
export function guardRounds(app: FastifyInstance, standing: StandingService): void {
  app.addHook('preHandler', async (req, reply) => {
    if (req.method === 'GET' || req.method === 'HEAD') return;
    const id = sessionOfRequest(req.url) ?? (req.body as { resume?: unknown } | null | undefined)?.resume;
    if (typeof id === 'string' && standing.isRound(id)) return reply.code(409).send(ROUND_REFUSAL);
  });
}

const STATUS: Record<string, number> = { not_found: 404, standing_off: 403, invalid: 400 };

/** What a body may say of a draft: known parts only, whatever they hold; `checkDraft` judges them. */
function draftOf(body: unknown): Partial<StandingDraft> {
  const given = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const parts: (keyof StandingDraft)[] = [
    'name', 'mission', 'cwd', 'claudeDirId', 'model', 'wakes', 'hours', 'may', 'reserve', 'mostWaiting', 'roundMinutes', 'notify',
  ];
  return Object.fromEntries(parts.flatMap((part) => (given[part] === undefined ? [] : [[part, given[part]]])));
}

export function registerStandingRoutes(app: FastifyInstance, { standing, isAgents }: {
  standing: StandingService;
  /** Whether the request is a session's own and not the user's. */
  isAgents: (req: FastifyRequest) => boolean;
}): void {
  const answer = async (reply: FastifyReply, run: () => unknown): Promise<unknown> => {
    try {
      return (await run()) ?? { ok: true };
    } catch (err) {
      if (!(err instanceof StandingRefusal)) throw err;
      return reply.code(STATUS[err.code] ?? 409).send({ error: err.code, message: err.message });
    }
  };
  /** Making, changing and answering for one is the user's: a session that could would give itself work nobody agreed to. */
  const asUser = (req: FastifyRequest, reply: FastifyReply, run: () => unknown): unknown =>
    isAgents(req) ? reply.code(403).send({ error: 'users_only', message: 'Only the user does this. Propose it with standing_propose.' })
      : answer(reply, run);
  const idOf = (req: FastifyRequest): string => (req.params as { id: string }).id;
  const beforeOf = (req: FastifyRequest): number | undefined => Number((req.query as { before?: string }).before) || undefined;

  app.get('/api/standing', () => ({ agents: standing.list() }));
  app.get('/api/standing/:id', (req, reply) => answer(reply, () => standing.view(idOf(req), { before: beforeOf(req) })));
  app.get('/api/standing/proposals/:id', (req, reply) => answer(reply, () => {
    const proposal = standing.proposal(idOf(req));
    if (!proposal) throw new StandingRefusal('There is no such proposal.', 'not_found');
    return { proposal };
  }));

  app.post('/api/standing', (req, reply) => asUser(req, reply, () => ({ agent: standing.create(draftOf(req.body)) })));
  app.patch('/api/standing/:id', (req, reply) => asUser(req, reply, () => ({ agent: standing.change(idOf(req), draftOf(req.body)) })));
  app.delete('/api/standing/:id', (req, reply) => asUser(req, reply, () => standing.delete(idOf(req))));
  app.post('/api/standing/:id/run', (req, reply) => asUser(req, reply, () => standing.runNow(idOf(req))));
  app.post('/api/standing/:id/pause', (req, reply) => asUser(req, reply, () => standing.pause(idOf(req))));
  app.post('/api/standing/:id/resume', (req, reply) => asUser(req, reply, () => standing.resume(idOf(req))));
  app.post('/api/standing/:id/opened', (req, reply) => asUser(req, reply, () => standing.opened(idOf(req))));
  app.post('/api/standing/results/:id/seen', (req, reply) => asUser(req, reply, () => standing.seen(idOf(req))));
  app.post('/api/standing/proposals/:id', (req, reply) => asUser(req, reply, () => {
    const body = (req.body ?? {}) as { approved?: unknown; draft?: unknown };
    if (typeof body.approved !== 'boolean') throw new StandingRefusal('approved must be true or false.', 'invalid');
    return { agent: standing.answer(idOf(req), { approved: body.approved, ...(body.draft ? { draft: draftOf(body.draft) } : {}) }) };
  }));
}
