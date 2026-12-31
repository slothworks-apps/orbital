import type { FastifyInstance, FastifyRequest } from 'fastify';
import { eq } from 'drizzle-orm';
import { isCompactCommand } from '@orbital/shared/compaction';
import type { Capability } from '@orbital/shared/providers';
import type { OrbitalDb } from '../db/database.js';
import { sessions } from '../db/schema.js';
import { handoffSummaryOf } from '../fork/routes.js';
import type { ProviderAbilities, ProviderRefusal, ProviderRegistry } from '../providers/registry.js';

/** What a request asks of a session's provider. */
export interface Need {
  /** How the refusal names it, at the start of its sentence. */
  operation: string;
  /** Absent: any provider with a driver can. */
  capability?: Capability;
}

type Body = Record<string, unknown>;

/** What a turn asks, by its words: a message's, or the first one of a session resumed with it. */
export function turnNeed(text: unknown): Need {
  return typeof text === 'string' && isCompactCommand(text)
    ? { operation: 'Compacting the context', capability: 'compact' }
    : { operation: 'Sending a message' };
}

const HARNESS: Need = { operation: 'Following a harness' };
const MOVE: Need = { operation: 'Moving the session to another folder' };

/**
 * What each route on a session needs of its provider, by method and route
 * template. A route that is not here needs nothing: it reads, or it changes
 * only what is Orbital's own (a title, a tag, a pin, the End stamp).
 * `sessionRoutes.test.ts` fails on a route that is in neither list.
 */
export const NEEDS: Record<string, Need | ((body: Body) => Need | null)> = {
  'POST /api/sessions/:id/messages': ({ text }) => turnNeed(text),
  'POST /api/sessions/:id/decision/:decisionId': { operation: 'Answering the session' },
  'POST /api/sessions/:id/interrupt': { operation: 'Interrupting the turn' },
  'POST /api/sessions/:id/model': { operation: 'Changing the model', capability: 'setModel' },
  'POST /api/sessions/:id/permission-mode': { operation: 'Changing the permission mode', capability: 'setMode' },
  'GET /api/sessions/:id/context-report': { operation: 'The context report', capability: 'contextReport' },
  'POST /api/sessions/:id/tasks/:taskId/stop': { operation: 'Stopping a background task', capability: 'stopTask' },
  'POST /api/sessions/:id/rewind': { operation: 'Rewinding the conversation', capability: 'rewind' },
  // Without a summary of its own, a handoff asks the provider to write one.
  'POST /api/sessions/:id/fork': (body) =>
    body.mode === 'handoff'
      ? { operation: 'Handing the session off', ...(handoffSummaryOf(body) !== undefined ? {} : { capability: 'helperQueries' as const }) }
      : { operation: 'Forking the session', capability: 'fork' },
  'POST /api/sessions/:id/crew': { operation: 'Leading a crew', capability: 'crew' },
  'POST /api/sessions/:id/retitle': { operation: 'Naming the session from its contents', capability: 'helperQueries' },
  'POST /api/sessions/:id/walkthrough/narrate': { operation: 'Narrating the walkthrough', capability: 'helperQueries' },
  // A Clear that starts nothing only ends the session.
  'POST /api/sessions/:id/clear': ({ startNew }) => (startNew ? { operation: 'Starting over in a new session' } : null),
  'POST /api/sessions/:id/take-over': { operation: 'Taking the session over' },
  'POST /api/sessions/:id/setup/retry': { operation: 'Starting the session' },
  'POST /api/sessions/:id/relocate': MOVE,
  'POST /api/sessions/:id/move': MOVE,
  'POST /api/sessions/:id/harness': HARNESS,
  // Pausing and turning things off ask nothing. Lucky hands the gates to a reviewer of Orbital's own.
  'PATCH /api/sessions/:id/harness': ({ paused, options }) =>
    (options as { lucky?: unknown } | null | undefined)?.lucky === true
      ? { operation: 'Feeling lucky', capability: 'helperQueries' }
      : paused === false ? HARNESS : null,
  'POST /api/sessions/:id/harness/steps/:index/approve': HARNESS,
  'POST /api/sessions/:id/harness/steps/:index/reopen': HARNESS,
  'POST /api/sessions/:id/harness/steps/:index/go-back': HARNESS,
  'POST /api/sessions/:id/harness/carry': HARNESS,
  // The wait it brings back ends in a message.
  'POST /api/sessions/:id/limit-wait/undo': { operation: 'Going on after the limit' },
};

/** Every route about a session's MCP servers, whatever it does with them. */
const MCP_ROUTE = '/api/sessions/:id/mcp';
const isMcpRoute = (route: string): boolean => route === MCP_ROUTE || route.startsWith(`${MCP_ROUTE}/`);
const MCP: Need = { operation: 'Managing MCP servers', capability: 'mcp' };
/** Those of them that read or write what a server is, rather than ask the session about it. */
const MCP_CONFIG_ROUTES = new Set([`POST ${MCP_ROUTE}`, `GET ${MCP_ROUTE}/:name/config`, `PUT ${MCP_ROUTE}/:name`, `DELETE ${MCP_ROUTE}/:name`]);
const MCP_CONFIG: Need = { operation: 'Changing which MCP servers there are', capability: 'mcpConfig' };

/** Whether the table says what a route needs. */
export function isGuarded(method: string, route: string): boolean {
  return isMcpRoute(route) || `${method} ${route}` in NEEDS;
}

function needOf(method: string, route: string, body: unknown): Need | null {
  // Fastify runs a GET's handler for a HEAD too.
  const key = `${method === 'HEAD' ? 'GET' : method} ${route}`;
  if (isMcpRoute(route)) return MCP_CONFIG_ROUTES.has(key) ? MCP_CONFIG : MCP;
  const need = NEEDS[key] ?? null;
  return typeof need === 'function' ? need(typeof body === 'object' && body !== null ? (body as Body) : {}) : need;
}

/** The wire shape of a refusal, for the hook and for a route that asks on its own. */
export function refusalBody(refusal: ProviderRefusal): { error: string; message: string } {
  return { error: refusal.code, message: refusal.message };
}

/**
 * Why a session's provider cannot be asked for `need`, or null when it can.
 * Null without a row too: whoever asks says what is wrong with the id, or the
 * session is a terminal's not indexed yet.
 */
export function sessionRefusal(db: OrbitalDb, providers: ProviderAbilities, sessionId: string, need: Need): ProviderRefusal | null {
  const row = db.select({ provider: sessions.provider }).from(sessions).where(eq(sessions.id, sessionId)).get();
  return row ? providers.refusal(row.provider, need.operation, need.capability) : null;
}

/**
 * Refuses what would be asked of an agent this Orbital does not know, on a
 * session another device of the group runs. That device may know it, but
 * what this one's window sent would be a guess. Registered before the
 * federation's hook, which hands the rest on.
 */
export function registerUnknownProviderGuard(
  app: FastifyInstance, deps: { providerOf: (sessionId: string) => string | null; providers: Pick<ProviderRegistry, 'refusal' | 'has'> },
): void {
  app.addHook('preHandler', async (req, reply) => {
    const need = sessionNeed(req);
    if (!need) return;
    const provider = deps.providerOf(need.sessionId);
    if (provider === null || deps.providers.has(provider)) return;
    const refusal = deps.providers.refusal(provider, need.operation);
    if (refusal) return reply.code(refusal.statusCode).send(refusalBody(refusal));
  });
}

/** What a request asks of the agent of the session it is about, or null when it asks nothing of one. */
function sessionNeed(req: FastifyRequest): (Need & { sessionId: string }) | null {
  const route = req.routeOptions.url;
  if (!route?.startsWith('/api/sessions/:id/')) return null;
  const need = needOf(req.method, route, req.body);
  return need && { ...need, sessionId: (req.params as { id: string }).id };
}

/**
 * Refuses what a session's provider lacks, for every way into the routes: the
 * browser's request, a phone's, a group member's and a session's own tools all
 * arrive here (adr operations-a-provider-lacks-are-refused-in-one-hook).
 *
 * Registered after the federation's hook, which answers for a member's session
 * before this runs: the member that has the session refuses it itself.
 */
export function registerProviderGuard(app: FastifyInstance, deps: { db: OrbitalDb; providers: () => ProviderAbilities }): void {
  app.addHook('preHandler', async (req, reply) => {
    const need = sessionNeed(req);
    if (!need) return;
    const refusal = sessionRefusal(deps.db, deps.providers(), need.sessionId, need);
    if (refusal) return reply.code(refusal.statusCode).send(refusalBody(refusal));
  });
}
