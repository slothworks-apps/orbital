import type { Scenario } from '../stage.js';

/** A fork, and a rewind of the newest turn. */
export const forkAndRewind: Scenario = {
  name: 'fork-and-rewind',
  async run(stage) {
    const session = await stage.start('The word is PLUM. Reply with exactly this and nothing else: OK');
    await session.until(session.turnEnd());
    await session.send('The word is now PEAR. Reply with exactly this and nothing else: OK');
    await session.until(session.turnEnd());
    const fork = await session.fork('Reply with only the word it is now.');
    await fork.until(fork.turnEnd());
    await fork.stop();
    await session.rewind('Reply with only the word it is now.');
    await session.until(session.turnEnd());
  },
};
