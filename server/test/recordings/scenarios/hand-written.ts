import type { Scenario } from '../stage.js';

/**
 * Not recorded: its files were written by hand, before there was anything to
 * record with, to prove the replay. They show the format in one short read.
 */
export const handWritten: Scenario = {
  name: 'hand-written',
  async run(stage) {
    const session = await stage.start('Look around.');
    await session.until(session.streaming());
    await session.until(session.decision('permission'));
    await session.deny('Not this one.');
    await session.until(session.decision('permission'));
    await session.allow();
    await session.until(session.turnEnd());
    // The turn is over and the shell is not, so nobody is asked for anything.
    await session.until(session.status('working'));
    await session.until(session.taskEnd());
    await session.until(session.turnEnd());
    await session.until(session.status('needs_input'));
  },
};
