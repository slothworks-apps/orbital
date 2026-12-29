import type { ChatMessage } from '../../types.js';
import { resultRow } from './items.js';
import type { Turn } from './protocol.js';

/**
 * Plans of Codex's plan mode, which come as an item of a turn that then ends.
 * Codex keeps the plan and not what became of it, so that is read off the
 * turn after it, live and from the history alike.
 */

/** The words Codex's own client starts an approved plan with. */
export const IMPLEMENT_PLAN = 'Implement the plan.';

/** What a plan came to. `open`: the user has it in front of them. */
export type PlanFate = 'approved' | 'refused' | 'open';

export function planResultRow(id: string, fate: Exclude<PlanFate, 'open'>, timestamp?: string): ChatMessage {
  return resultRow(id, timestamp, fate === 'approved' ? { text: 'Approved.' } : { text: 'Not approved.', isError: true });
}

/** Whether a turn begins with the approval of a plan. */
export function startsWithApproval(turn: Turn): boolean {
  const first = turn.items.find((item) => item.type === 'userMessage');
  return first?.type === 'userMessage' && first.text === IMPLEMENT_PLAN;
}

/** The last plan of a turn: the one the user is asked about. */
export function lastPlanOf(turn: Pick<Turn, 'items'>): string | null {
  return turn.items.filter((item) => item.type === 'plan').at(-1)?.id ?? null;
}
