import type { Scenario } from '../stage.js';

/** Stop, then resume with the next message. */
export const stopAndResume: Scenario = {
  name: 'stop-and-resume',
  async run(stage) {
    const session = await stage.start('The word is PLUM. Reply with exactly this and nothing else: OK');
    await session.until(session.turnEnd());
    await session.stop();
    await session.resume('Reply with only the word I gave you.');
    await session.until(session.turnEnd());
  },
};
