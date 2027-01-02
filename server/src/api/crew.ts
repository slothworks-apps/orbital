/**
 * The routes of crews (spec 2026-12-29-crew-design). Everything about a
 * member goes through its lead's id: the lead is the one session every
 * client knows, and another device of the group is asked for by it.
 */

import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sessionOfRequest } from '@orbital/shared/remote/segments';
import type { CrewAgentFile, CrewProposal, CrewRole, CrewTemplateBody, CrewTemplateBrief, CrewView } from '@orbital/shared/crew';
import { providerNameOf } from '@orbital/shared/providers';
import { CrewRefusal, type CrewService } from '../crew/service.js';
import { EXAMPLE_TEMPLATES, type Checked, type CrewTemplates } from '../crew/templates.js';
import { cut } from '../harness/drafter.js';
import type { SessionRow } from '../types.js';
import type { ApiSession } from './shape.js';

/** The answer to whatever would change a member without its lead. */
export const CREW_MEMBER_REFUSAL = { error: 'crew_member', message: 'This session is a member of a crew. Write to the lead, who passes it on.' } as const;

/** Set on the requests these routes make of a member's own ones: the only ones a member takes. */
const PASS_HEADER = 'x-orbital-crew';
const pass = randomUUID();

/** What the lead of a crew cannot do: its members would be left without the one they answer to. */
const NOT_ON_A_LEAD = /^\/api\/sessions\/[^/?]+\/(?:clear|rewind|move|relocate)(?:\?|$)/;
const FORK = /^\/api\/sessions\/[^/?]+\/fork(?:\?|$)/;

/**
 * Keeps everybody out of a crew but the routes below (spec § Staying inside
 * the crew): a member takes nothing but reading, whoever asks. Off, members
 * are ordinary sessions and nothing is refused.
 */
export function guardCrews(app: FastifyInstance, crew: CrewService): void {
  app.addHook('preHandler', async (req, reply) => {
    if (req.method === 'GET' || req.method === 'HEAD' || !crew.isEnabled()) return;
    const id = sessionOfRequest(req.url);
    if (id === null) return;
    if (crew.hides(id)) {
      if (req.headers[PASS_HEADER] === pass) return;
      return reply.code(409).send(CREW_MEMBER_REFUSAL);
    }
    const leaves = NOT_ON_A_LEAD.test(req.url) || (FORK.test(req.url) && (req.body as { mode?: unknown } | null)?.mode === 'handoff');
    if (leaves && crew.leadsCrew(id)) {
      return reply.code(409).send({ error: 'crew_lead', message: 'This session leads a crew. End the crew first.' });
    }
  });
}

export interface CrewRouteDeps {
  crew: CrewService;
  templates: CrewTemplates;
  shape: (row: SessionRow) => ApiSession;
  sessionExists: (id: string) => boolean;
  /** Where a session works: its project's templates are offered too. */
  cwdOf: (id: string) => string | null;
  /** Whether the request is a session's own and not the user's. */
  isAgents: (req: FastifyRequest) => boolean;
  agentFiles: (cwd: string | null) => CrewAgentFile[];
  /** Lets a session that was started before it could lead a crew start anew with its next message. */
  restartForTools: (sessionId: string) => Promise<void>;
}

const STATUS: Record<string, number> = { not_found: 404, crew_off: 403, invalid_roles: 400, invalid_limit: 400, invalid_template: 400 };

export function registerCrewRoutes(app: FastifyInstance, deps: CrewRouteDeps): void {
  const { crew, templates } = deps;

  /** Runs what the user asked of a crew; a refusal answers with its own words. */
  const asUser = async (req: FastifyRequest, reply: FastifyReply, run: () => unknown): Promise<unknown> => {
    // An agent that could answer for the user would approve its own crew.
    if (deps.isAgents(req)) return reply.code(403).send({ error: 'users_only', message: 'Only the user does this.' });
    try {
      return (await run()) ?? { ok: true };
    } catch (err) {
      if (!(err instanceof CrewRefusal)) throw err;
      return reply.code(STATUS[err.code] ?? 409).send({ error: err.code, message: err.message });
    }
  };
  const lead = (req: FastifyRequest): string => (req.params as { id: string }).id;
  const memberOf = (req: FastifyRequest): string => (req.params as { memberId: string }).memberId;
  const isMember = (req: FastifyRequest): boolean => crew.member(memberOf(req))?.leadId === lead(req);

  /** A member's own route, asked in its lead's name. */
  const forward = async (req: FastifyRequest, reply: FastifyReply, path: string): Promise<unknown> => {
    if (!isMember(req)) return reply.code(404).send({ error: 'not found' });
    const { search } = new URL(req.url, 'http://orbital');
    const res = await app.inject({
      method: req.method as 'GET' | 'POST', url: `/api/sessions/${encodeURIComponent(memberOf(req))}${path}${search}`,
      headers: {
        host: '127.0.0.1', [PASS_HEADER]: pass,
        ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}),
        ...(req.headers.cookie ? { cookie: req.headers.cookie } : {}),
        ...(req.body ? { 'content-type': 'application/json' } : {}),
      },
      ...(req.body ? { payload: req.body } : {}),
    });
    return reply.code(res.statusCode).header('content-type', 'application/json').send(res.body);
  };

  app.get('/api/sessions/:id/crew', (req, reply) => {
    if (!crew.isEnabled() || !deps.sessionExists(lead(req))) return reply.code(404).send({ error: 'not found' });
    const view = crew.view(lead(req), deps.shape);
    return (req.query as { brief?: string }).brief === '1' ? briefView(view) : view;
  });

  app.get('/api/sessions/:id/crew/members/:memberId/messages', (req, reply) => forward(req, reply, '/messages'));

  app.post('/api/sessions/:id/crew/members/:memberId/decision/:decisionId', (req, reply) =>
    asUser(req, reply, () => forward(req, reply, `/decision/${encodeURIComponent((req.params as { decisionId: string }).decisionId)}`)));

  // Stop. `members`: whoever works under it too, which is asked after it has stopped.
  app.post('/api/sessions/:id/crew/members/:memberId/stop', (req, reply) => asUser(req, reply, async () => {
    if ((req.body as { members?: unknown } | null)?.members === true) {
      if (!isMember(req)) throw new CrewRefusal('There is no such member.', 'not_found');
      await crew.stopUnder(memberOf(req));
      return { working: [] };
    }
    return { working: await crew.userStopped(lead(req), memberOf(req)) };
  }));

  app.post('/api/sessions/:id/crew/members/:memberId/continue', (req, reply) =>
    asUser(req, reply, () => crew.continueMember(lead(req), memberOf(req))));

  app.post('/api/sessions/:id/crew/members/:memberId/remove', (req, reply) =>
    asUser(req, reply, () => crew.removeMember(lead(req), memberOf(req))));

  // What the crew is made of, whole, and the user's change of it. The view the phone reads leaves the long texts out.
  app.get('/api/sessions/:id/crew/setup', (req, reply) => asUser(req, reply, () => {
    const setup = crew.setup(lead(req));
    if (!setup) throw new CrewRefusal('This session leads no crew.', 'not_found');
    return setup;
  }));
  app.put('/api/sessions/:id/crew/setup', (req, reply) =>
    asUser(req, reply, () => crew.change(lead(req), (req.body ?? {}))));

  app.post('/api/sessions/:id/crew/stop-members', (req, reply) => asUser(req, reply, () => crew.stopUnder(lead(req))));
  app.post('/api/sessions/:id/crew/pause', (req, reply) => asUser(req, reply, () => crew.pause(lead(req), 'user')));
  app.post('/api/sessions/:id/crew/continue', (req, reply) => asUser(req, reply, () => crew.resume(lead(req))));

  app.post('/api/sessions/:id/crew/proposals/:proposalId', (req, reply) => asUser(req, reply, () => {
    const { approve, roles, limit, saveAs } = (req.body ?? {}) as Record<string, unknown>;
    if (typeof approve !== 'boolean') throw new CrewRefusal('approve must be a boolean', 'invalid_roles');
    crew.answer(lead(req), Number((req.params as { proposalId: string }).proposalId), { approve, roles, limit, saveAs });
  }));

  // Make it a crew: from a template, or with the lead proposing one.
  app.post('/api/sessions/:id/crew', (req, reply) => asUser(req, reply, async () => {
    if (!deps.sessionExists(lead(req))) throw new CrewRefusal('There is no such session.', 'not_found');
    const picked = pickedTemplate((req.body ?? {}), templates);
    if (!picked.ok) throw new CrewRefusal(picked.error, 'invalid_template');
    if (!crew.isEquipped(lead(req))) await deps.restartForTools(lead(req));
    crew.startFor(lead(req), picked.value);
  }));

  // What the phone picks from. By the session, so that the computer it runs on answers.
  app.get('/api/sessions/:id/crew/templates', (req, reply) => asUser(req, reply, () => {
    if (!crew.isEnabled()) throw new CrewRefusal('Crew is switched off in Orbital\'s Settings.', 'crew_off');
    if (!deps.sessionExists(lead(req))) throw new CrewRefusal('There is no such session.', 'not_found');
    const cwd = deps.cwdOf(lead(req));
    return {
      templates: templates.list(cwd?.startsWith('/') ? cwd : undefined).map(({ id, name, description, scope, limit, roles }): CrewTemplateBrief =>
        ({ id, name, description: cut(description, BRIEF_REPORT_CHARS), scope, limit, roles: roles.map((r) => r.name) })),
    };
  }));

  app.get('/api/crew/templates', (req) => {
    const { cwd } = req.query as { cwd?: string };
    return { templates: templates.list(cwd?.startsWith('/') ? cwd : undefined), examples: EXAMPLE_TEMPLATES };
  });
  app.post('/api/crew/templates', (req, reply) => {
    const saved = templates.create(req.body);
    return saved.ok ? reply.code(201).send(saved.value) : reply.code(400).send({ error: 'invalid_template', message: saved.error });
  });
  app.put('/api/crew/templates/:id', (req, reply) => {
    const saved = templates.update(Number((req.params as { id: string }).id), req.body);
    if (saved === null) return reply.code(404).send({ error: 'not found' });
    return saved.ok ? saved.value : reply.code(400).send({ error: 'invalid_template', message: saved.error });
  });
  app.delete('/api/crew/templates/:id', (req, reply) =>
    templates.remove(Number((req.params as { id: string }).id)) ? { ok: true } : reply.code(404).send({ error: 'not found' }));
  app.get('/api/crew/agents', (req) => {
    const { cwd } = req.query as { cwd?: string };
    return { agents: deps.agentFiles(cwd?.startsWith('/') ? cwd : null) };
  });
}

/** How many assignments the phone gets, the newest and every open one, and how much of a report. */
const BRIEF_ASSIGNMENTS = 40;
const BRIEF_REPORT_CHARS = 300;

/**
 * The crew as the phone reads it: an answer to it fits one frame, and the
 * texts of a long crew alone would not. What a role is told is kept where the
 * user is asked about it.
 */
export function briefView<S>(view: CrewView<S>): CrewView<S> {
  const quiet = (role: CrewRole): CrewRole => ({ ...role, instructions: '' });
  const newest = new Set(view.assignments.slice(-BRIEF_ASSIGNMENTS).map((a) => a.id));
  const current = new Set(view.members.map((m) => m.assignmentId));
  return {
    ...view,
    crew: view.crew && { ...view.crew, roles: view.crew.roles.map(quiet) },
    members: view.members.map((m) => ({ ...m, role: quiet(m.role) })),
    assignments: view.assignments.filter((a) => newest.has(a.id) || current.has(a.id))
      .map((a) => ({ ...a, text: '', report: a.report && cut(a.report, BRIEF_REPORT_CHARS) })),
    proposals: view.proposals.map((p) => (p.state === 'pending' ? { ...p, said: withAgents(p) } : { ...p, roles: p.roles.map(quiet) })),
  };
}

/** What the lead said of its proposal, and who would run on another agent: a phone from before that is asked to approve it shows nothing of it. */
function withAgents({ said, roles }: Pick<CrewProposal, 'said' | 'roles'>): string {
  const others = roles.flatMap((r) => (r.provider ? [`${r.name} runs on ${providerNameOf(r.provider)}.`] : []));
  return [said, ...others].filter(Boolean).join(' ');
}

/** `{ templateId }`, or `{ propose: true }`: null, the lead proposes one. */
export function pickedTemplate(raw: unknown, templates: CrewTemplates): Checked<CrewTemplateBody | null> {
  const { templateId, propose } = (raw ?? {}) as { templateId?: unknown; propose?: unknown };
  if (propose === true) return { ok: true, value: null };
  const template = typeof templateId === 'number' ? templates.get(templateId) : null;
  return template ? { ok: true, value: template } : { ok: false, error: 'There is no such template.' };
}
