import type { Scenario } from '../stage.js';

/** A plain answer with streaming, then a second turn. */
export const answerThenSecondTurn: Scenario = {
  name: 'answer-then-second-turn',
  async run(stage) {
    const session = await stage.start('Write the numbers from one to twenty as words, separated by commas, and nothing else.');
    await session.until(session.streaming());
    await session.until(session.turnEnd());
    await session.send('Reply with exactly this and nothing else: SECOND');
    await session.until(session.turnEnd());
  },
};
