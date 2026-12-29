import type { SenderSession } from '@orbital/shared/sessionMessages';
import type { ChatMessage } from '../types.js';

/**
 * What a delivery into a session did — `deliverToSession`'s outcome in
 * `routes.ts`. `in_setup`: the session's worktree is being set up, or could
 * not be, and it takes nothing until it starts. `folder_missing`: the session
 * sleeps and the folder it would be revived in is gone; nothing was spawned
 * (spec 2026-12-08-move-a-session-to-another-folder-design).
 */
export type DeliveryOutcome = 'sent' | 'revived' | 'not_found' | 'terminal' | 'in_setup' | 'folder_missing';

/**
 * What the error log says when Orbital's own continuation (a limit reset, a
 * login back) found the session's folder gone and sent nothing.
 */
export const FOLDER_NOT_CONTINUED = 'The session was not continued: its folder no longer exists. Open it to choose where to continue.';

/** A delivery's answer: its outcome, and the uuid the turn's entry is written under when it started one. */
export interface DeliveryResult {
  outcome: DeliveryOutcome;
  uuid: string | null;
}

/** Whether the delivery started a turn: sent to a live session, or revived it. */
export function startedTurn(outcome: DeliveryOutcome): boolean {
  return outcome === 'sent' || outcome === 'revived';
}

/**
 * Orbital's own text into a session through the one delivery path, and the
 * turn it started published on the session's topic: the SDK does not replay
 * Orbital's own sends, and nobody typed this one. The limits' firing and a
 * login's continuation both send this way. Throws what the delivery throws.
 */
export async function deliverOwnTurn(
  deliver: (sessionId: string, text: string) => Promise<DeliveryResult>,
  publish: (sessionId: string, payload: Record<string, unknown>) => void,
  turn: { sessionId: string; text: string; id: string; from?: SenderSession },
  now: () => number,
): Promise<DeliveryResult> {
  const delivery = await deliver(turn.sessionId, turn.text);
  if (startedTurn(delivery.outcome)) {
    const message: ChatMessage = {
      id: turn.id,
      role: 'user',
      text: turn.text,
      timestamp: new Date(now()).toISOString(),
      ...(delivery.uuid ? { uuid: delivery.uuid } : {}),
      ...(turn.from ? { fromSession: turn.from } : {}),
    };
    publish(turn.sessionId, { event: 'message', message });
  }
  return delivery;
}
