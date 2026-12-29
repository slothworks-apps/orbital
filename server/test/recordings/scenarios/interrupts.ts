import type { Scenario } from '../stage.js';

/** An interrupt during an answer, and one during a tool call. */
export const interrupts: Scenario = {
  name: 'interrupts',
  async run(stage) {
    const session = await stage.start('Write the numbers from one to three hundred as words, separated by commas, and nothing else.');
    await session.until(session.streaming());
    await session.interrupt();
    await session.until(session.turnEnd());
    await session.send('Run exactly this command with the Bash tool: node -e "setTimeout(() => {}, 60000)"');
    await session.until(session.decision('permission'));
    await session.allow();
    await session.interrupt();
    await session.until(session.turnEnd());
    // The turn that takes the interrupted call off the live branch.
    await session.send('Reply with exactly this and nothing else: AFTER');
    await session.until(session.says('AFTER'));
    await session.until(session.turnEnd());
  },
};
