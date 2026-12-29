import type { DecisionKind } from '../types.js';

/** The tool whose call becomes a question card rather than a permission prompt. */
const QUESTION_TOOL = 'AskUserQuestion';

/**
 * The tool that asks to leave plan mode. It is a permission request as far as
 * the SDK is concerned, but approving it does something no other approval
 * does — it changes the session's permission mode — so it gets its own kind.
 */
const PLAN_TOOL = 'ExitPlanMode';

/**
 * Which surface a tool's ask belongs on. Total by design: any tool that is not
 * one of the two named ones is an ordinary permission prompt, which is the
 * whole point — the CLI can ask about a tool this build has never heard of and
 * still get a surface instead of a synthetic denial.
 */
export function decisionKindFor(toolName: string): DecisionKind {
  if (toolName === QUESTION_TOOL) return 'question';
  if (toolName === PLAN_TOOL) return 'plan';
  return 'permission';
}
