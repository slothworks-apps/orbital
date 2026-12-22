/**
 * The user's routes for armed alerts (spec 2026-12-21-armed-alert-design):
 * read and replace a session's armed set, answer the agent's proposals, and
 * mark which steps of a template ring.
 *
 * None of them is in the control catalog (`control/catalog.ts`), so a
 * session's `orbital_act` cannot reach them (spec § 7); a request that
 * comes through the control tools anyway is refused here too. Every one
 * answers 403 `armed_alerts_disabled` while the Labs switch is off.
 */

import type { FastifyInstance } from 'fastify';
import { readMoments } from '@orbital/shared/alerts';
import type { HarnessService } from '../harness/service.js';
import { isControlRequest } from '../remote/inject.js';
import type { AlertsService } from './service.js';

export interface AlertRoutesContext {
  alerts: AlertsService;
  harness: Pick<HarnessService, 'setRingSteps'>;
  /** The control tools' key: a request carrying it is an agent's, which these routes refuse. */
  controlKey?: string;
}

export function registerAlertRoutes(app: FastifyInstance, ctx: AlertRoutesContext): void {
  const { alerts } = ctx;

  /** Refuses an agent's request (403 `not_for_agents`); null lets the user's through. */
  const agentRefusal = (headers: Parameters<typeof isControlRequest>[0]) =>
    isControlRequest(headers, ctx.controlKey) ? { status: 403, error: 'not_for_agents' } : null;

  /** The session's armed set and proposals: `{ alert: SessionAlert }`. */
  app.get('/api/sessions/:id/alert', (req, reply) => {
    const { id } = req.params as { id: string };
    const result = alerts.read(id);
    if (!result.ok) return reply.code(result.status).send({ error: result.error });
    return { alert: result.value };
  });

  /** The whole armed set, `{ moments: AlertMoment[] }`; empty clears it. Answers `{ alert }`. */
  app.put('/api/sessions/:id/alert', (req, reply) => {
    const refused = agentRefusal(req.headers);
    if (refused) return reply.code(refused.status).send({ error: refused.error });
    const { id } = req.params as { id: string };
    const moments = readMoments(((req.body ?? {}) as { moments?: unknown }).moments);
    if (!moments) return reply.code(400).send({ error: 'invalid_moments' });
    const result = alerts.arm(id, moments);
    if (!result.ok) return reply.code(result.status).send({ error: result.error });
    return { alert: result.value };
  });

  /** Allow: the proposal's moment joins the armed set (or the proposal folds to `late`). Answers `{ proposal, alert }`. */
  app.post('/api/sessions/:id/alert/proposals/:proposalId/allow', (req, reply) => {
    const refused = agentRefusal(req.headers);
    if (refused) return reply.code(refused.status).send({ error: refused.error });
    const { id, proposalId } = req.params as { id: string; proposalId: string };
    const result = alerts.allow(id, proposalId);
    if (!result.ok) return reply.code(result.status).send({ error: result.error });
    return result.value;
  });

  /** No: the proposal is inert. Answers `{ proposal }`. */
  app.post('/api/sessions/:id/alert/proposals/:proposalId/decline', (req, reply) => {
    const refused = agentRefusal(req.headers);
    if (refused) return reply.code(refused.status).send({ error: refused.error });
    const { id, proposalId } = req.params as { id: string; proposalId: string };
    const result = alerts.decline(id, proposalId);
    if (!result.ok) return reply.code(result.status).send({ error: result.error });
    return result.value;
  });

  /** The steps of a template marked to ring, `{ stepIds: string[] }`, the whole set. Answers the template. */
  app.put('/api/harness/templates/:id/ring-steps', (req, reply) => {
    const refused = agentRefusal(req.headers);
    if (refused) return reply.code(refused.status).send({ error: refused.error });
    if (!alerts.isEnabled()) return reply.code(403).send({ error: 'armed_alerts_disabled' });
    const { id } = req.params as { id: string };
    const stepIds = ((req.body ?? {}) as { stepIds?: unknown }).stepIds;
    if (!Array.isArray(stepIds) || !stepIds.every((s): s is string => typeof s === 'string')) {
      return reply.code(400).send({ error: 'invalid_step_ids' });
    }
    const result = ctx.harness.setRingSteps(Number(id), stepIds);
    if (!result.ok) return reply.code(result.status).send({ error: result.error });
    return result.value;
  });
}
