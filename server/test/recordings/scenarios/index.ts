import type { Scenario } from '../stage.js';
import { answerThenSecondTurn } from './answer-then-second-turn.js';
import { backgroundShell } from './background-shell.js';
import { compactAndContext } from './compact-and-context.js';
import { editWriteAndFailure } from './edit-write-and-failure.js';
import { forkAndRewind } from './fork-and-rewind.js';
import { interrupts } from './interrupts.js';
import { messageDuringATurn } from './message-during-a-turn.js';
import { planApproved } from './plan-approved.js';
import { questionAnswered } from './question-answered.js';
import { stopAndResume } from './stop-and-resume.js';
import { subagent } from './subagent.js';
import { toolAllowedAndDenied } from './tool-allowed-and-denied.js';

export { handWritten } from './hand-written.js';

/** The scenarios to record, in the spec's order. */
export const SCENARIOS: Scenario[] = [
  answerThenSecondTurn, toolAllowedAndDenied, editWriteAndFailure, questionAnswered, planApproved, messageDuringATurn,
  interrupts, subagent, backgroundShell, compactAndContext, stopAndResume, forkAndRewind,
];
