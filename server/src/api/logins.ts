import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { DEVICE_HEADER, isControlRequest } from '../remote/inject.js';
import { cleanLoginCode, isLoginKind } from '../login/parse.js';
import type { LoginAnswer, LoginRefusal, LoginService, LoginStarter } from '../login/service.js';

/** What the routes ask of the group to name the device that started a login. */
export interface StarterNames {
  /** The name every member sees for this device. */
  selfName(): string;
  /** The name a member goes by here; null for a device this one does not know. */
  nameOf(id: string): string | null;
}

/** What a login started by a session's orbital MCP tools goes by. */
export const SESSION_STARTER_NAME = 'a session';

/**
 * Who started a login: the member whose channel carried the request
 * (`DEVICE_HEADER`, set by the channel, never by the caller's body), a
 * session's orbital MCP tools (`control`, the request carried this start's
 * control key), or this Mac's web. A member this device has no name for
 * goes by the start of its id, as the roster names an undescribed member.
 */
export function loginStarter(device: string | string[] | undefined, names: StarterNames, control = false): LoginStarter {
  if (typeof device === 'string' && device !== '') return { deviceId: device, name: names.nameOf(device) ?? device.slice(0, 8) };
  if (control) return { deviceId: null, name: SESSION_STARTER_NAME };
  return { deviceId: null, name: names.selfName() };
}

const REFUSAL_STATUS: Record<LoginRefusal, number> = {
  not_found: 404, no_cli: 503, no_login: 409, bad_kind: 400, no_code: 409, not_supported: 422,
};

/**
 * A profile's login and its Claude Design sign-in (spec
 * 2026-10-21-log-in-from-orbital-design § 2). Every route answers the
 * profile's `ProfileLogin`; errors are `{ error }` — `not_found` (404),
 * `no_cli` (503), `no_login` (409: a code or a cancel with nothing running),
 * `no_code` (409: the login takes none), `bad_kind` and `bad_code` (400).
 * The account of another provider's profile is the user's alone to change: a
 * session's own request to is refused (`not_for_a_session`, 403). On the device group's allowlist in the
 * `manage` group: logging this Mac in from a paired device is what that
 * grant is for. `controlKey` tells a session's own request (`CONTROL_HEADER`).
 */
export function registerLoginRoutes(
  app: FastifyInstance, logins: LoginService, names: StarterNames, controlKey?: string,
): void {
  const answer = (reply: FastifyReply, result: LoginAnswer) =>
    result.ok ? reply.send(result.login) : reply.code(REFUSAL_STATUS[result.error]).send({ error: result.error });

  /** A session's own tools read another provider's account and do no more. */
  const forTheUser = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (!isControlRequest(req.headers, controlKey) || !logins.isOthers(Number((req.params as { id: string }).id))) return true;
    void reply.code(403).send({ error: 'not_for_a_session', message: 'Only the user can log in to this provider or change its account.' });
    return false;
  };

  /** The account, the design state and any running login; the status is read when none is cached. */
  app.get('/api/claude-dirs/:id/login', async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const login = await logins.state(id);
    if (!login) return reply.code(404).send({ error: 'not_found' });
    return login;
  });

  /**
   * Starts a login of `kind`, or answers the running one. One a session
   * started runs with `BROWSER` silenced, like another device's: nobody at
   * this Mac asked for a browser, and the session hands the user the page.
   * `elsewhere` asks for the same: the page is opened on another device.
   */
  app.post('/api/claude-dirs/:id/login', (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const body = (req.body ?? {}) as { kind?: unknown; elsewhere?: unknown };
    if (!logins.has(id)) return reply.code(404).send({ error: 'not_found' });
    if (!isLoginKind(body.kind)) return reply.code(400).send({ error: 'bad_kind' });
    if (!forTheUser(req, reply)) return reply;
    const control = isControlRequest(req.headers, controlKey);
    const starter = loginStarter(req.headers[DEVICE_HEADER], names, control);
    return answer(reply, logins.start(id, body.kind, starter, starter.deviceId !== null || control || body.elsewhere === true));
  });

  /** Hands the pasted code to the running login. */
  app.post('/api/claude-dirs/:id/login/code', (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const body = (req.body ?? {}) as { kind?: unknown; code?: unknown };
    if (!logins.has(id)) return reply.code(404).send({ error: 'not_found' });
    if (!isLoginKind(body.kind)) return reply.code(400).send({ error: 'bad_kind' });
    const code = cleanLoginCode(body.code);
    if (code === null) return reply.code(400).send({ error: 'bad_code' });
    if (!forTheUser(req, reply)) return reply;
    return answer(reply, logins.code(id, body.kind, code));
  });

  /** Cancels the running login. */
  app.delete('/api/claude-dirs/:id/login/:kind', (req, reply) => {
    const { id: rawId, kind } = req.params as { id: string; kind: string };
    const id = Number(rawId);
    if (!logins.has(id)) return reply.code(404).send({ error: 'not_found' });
    if (!isLoginKind(kind)) return reply.code(400).send({ error: 'bad_kind' });
    if (!forTheUser(req, reply)) return reply;
    return answer(reply, logins.cancel(id, kind));
  });

  /**
   * Logs another provider's profile out (`not_supported`, 422, for one of
   * Claude's). Not on the allowlist: a paired device could log it in again
   * with a code only.
   */
  app.post('/api/claude-dirs/:id/logout', async (req, reply) => {
    if (!forTheUser(req, reply)) return reply;
    try {
      return answer(reply, await logins.logout(Number((req.params as { id: string }).id)));
    } catch (err) {
      return reply.code(502).send({ error: 'logout_failed', message: err instanceof Error ? err.message : String(err) });
    }
  });
}
