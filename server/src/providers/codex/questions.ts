import * as z from 'zod/v4';
import { refuseSubagents, textAnswer } from '../../runner/mainSessionTools.js';
import { questionAnswersOf } from '../../transcript/parser.js';
import { tool, type OrbitalTool } from '../tools.js';
import type { DecisionResult } from '../types.js';
import { record, type AskedQuestion, type Json } from './protocol.js';

/**
 * Questions to the user, on the card every provider's questions are on. Codex
 * asks its own only in plan mode; everywhere else the model has a tool of
 * Orbital's for it (adr codex-asks-through-a-tool-of-orbitals).
 */

/** The name Codex gives its own question tool. */
export const CODEX_QUESTION_TOOL = 'request_user_input';

/** Orbital's, on the session's MCP server. */
export const ASK_USER_TOOL = 'ask_user';

const MAX_QUESTIONS = 4;
const MAX_OPTIONS = 8;

export type CardQuestion = {
  question: string;
  header: string;
  options: { label: string; description: string }[];
  multiSelect: boolean;
};

/** The questions of a call as the card reads them: whatever the model left out is empty, never missing. */
export function cardQuestions(input: unknown): CardQuestion[] {
  const questions = record(input)?.questions;
  if (!Array.isArray(questions)) return [];
  const word = (value: unknown) => (typeof value === 'string' ? value : '');
  return questions.map(record).flatMap((q) => {
    if (!q || word(q.question) === '') return [];
    const options = Array.isArray(q.options) ? q.options.map(record) : [];
    return [{
      question: word(q.question), header: word(q.header), multiSelect: q.multiSelect === true,
      options: options.flatMap((o) => (o && word(o.label) !== '' ? [{ label: word(o.label), description: word(o.description) }] : [])),
    }];
  });
}

/** Codex's own questions without those it may not have an answer to: a typed secret would stay in the transcript. */
export function askable(questions: AskedQuestion[]): AskedQuestion[] {
  return questions.filter(({ secret }) => !secret);
}

/** The card's answers as the call's result: what the card reads them back from. */
export function answersEnvelope(result: DecisionResult): string | null {
  const answers = result.allowed ? questionAnswersOf(result.input) : undefined;
  return answers ? JSON.stringify({ answers }) : null;
}

/** What Codex's own client puts before words that are none of the options. */
const note = (text: string): string => `user_note: ${text}`;

/** The card's answers in the shape Codex's question takes. One not answered has none. */
export function answerToQuestions(questions: AskedQuestion[], result: DecisionResult): Json {
  const given = result.allowed ? questionAnswersOf(result.input) ?? {} : {};
  const answers = questions.map(({ id, question, options }) => {
    // Refused in words, as a subagent's is: the model has to hear why.
    const said = result.allowed ? given[question] : result.message;
    if (!said) return [id, { answers: [] }];
    return [id, { answers: [options.some(({ label }) => label === said) ? said : note(said)] }];
  });
  return { answers: Object.fromEntries(answers) };
}

const DESCRIPTION = [
  'Ask the user up to four questions and wait for the answers.',
  'Use it when you need a decision or a fact only the user has, instead of ending your turn with a question.',
  'Orbital shows the questions as a card. The user can take minutes or hours; the call waits.',
  'Give each question the options you see, the one you recommend first; the user can always write an answer of their own.',
  'The result is JSON: the answers by the text of the question.',
].join(' ');

const SUBAGENT_REFUSAL =
  'Only the main session can ask the user. Finish with what you know, and put the question into your answer.';

/** `ask` puts the questions to the user on the call `callId`, and resolves with the call's result. */
export function askUserTool(ask: (callId: string, input: { questions: CardQuestion[] }, signal?: AbortSignal) => Promise<string | null>): OrbitalTool {
  return tool(
    ASK_USER_TOOL,
    DESCRIPTION,
    {
      questions: z.array(z.object({
        question: z.string().min(1).describe('The whole question, as the user reads it.'),
        header: z.string().optional().describe('One or two words that name it.'),
        options: z.array(z.object({
          label: z.string().min(1).describe('A few words.'),
          description: z.string().optional().describe('What choosing it means.'),
        })).max(MAX_OPTIONS).optional(),
        multiSelect: z.boolean().optional().describe('Several options can be chosen together.'),
      })).min(1).max(MAX_QUESTIONS),
    },
    async (args, call) => {
      if (call?.id === undefined) return textAnswer({ ok: false, text: 'Orbital could not tell which call this is. Ask in your answer instead.' });
      const answers = await ask(call.id, { questions: cardQuestions(args) }, call.signal);
      return textAnswer(answers !== null ? { ok: true, text: answers } : { ok: false, text: 'The user did not answer.' });
    },
    { asks: false, alwaysLoad: true, beforeCall: refuseSubagents(SUBAGENT_REFUSAL) },
  );
}
