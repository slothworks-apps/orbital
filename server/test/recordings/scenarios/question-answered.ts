import { decisionQuestions } from '../../../src/runner/runner.js';
import type { Scenario } from '../stage.js';

/** A question with options, answered. */
export const questionAnswered: Scenario = {
  name: 'question-answered',
  async run(stage) {
    const session = await stage.start(
      'Use the AskUserQuestion tool to ask me exactly one question, "Which colour?", with exactly two options, Red and Blue. Then reply with only the colour I picked.',
    );
    const question = await session.until(session.decision('question'));
    await session.answer(Object.fromEntries(decisionQuestions(question.input).map((text) => [text, 'Blue'])));
    await session.until(session.turnEnd());
  },
};
