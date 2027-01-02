/**
 * What a result of a standing agent says to the desktop (spec
 * 2027-01-02-standing-agents-design § Notifications). The server tells of a
 * result only when its agent is set to, once; this asks Orbital's own switch.
 *
 * Nothing here may import electron or a Node built-in.
 */
import { NOTIFY_STANDING_KEY, STANDING_TOPIC } from '@orbital/shared/standing';

export interface StandingNotice { title: string; body: string; agentId: string }

const field = (of: unknown, key: string): unknown => (typeof of === 'object' && of !== null ? (of as Record<string, unknown>)[key] : undefined);

/** Null for any other frame, a malformed one, and with either switch off. `settings`: what `GET /api/settings` answered. */
export function standingNotice(frame: unknown, settings: unknown): StandingNotice | null {
  if (field(frame, 'topic') !== STANDING_TOPIC || field(frame, 'event') !== 'result') return null;
  if (field(settings, NOTIFY_STANDING_KEY) === 'false') return null;
  const agent = field(frame, 'agent');
  const [agentId, title, body] = [field(agent, 'id'), field(agent, 'name'), field(field(frame, 'result'), 'title')];
  if (field(agent, 'notify') !== true || typeof agentId !== 'string' || typeof title !== 'string' || typeof body !== 'string') return null;
  return { agentId, title, body };
}
