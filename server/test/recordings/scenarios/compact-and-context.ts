import type { Scenario } from '../stage.js';

/** `/compact`, and a command the CLI answers itself. */
export const compactAndContext: Scenario = {
  name: 'compact-and-context',
  async run(stage) {
    const session = await stage.start('Reply with exactly this and nothing else: ONE');
    await session.until(session.turnEnd());
    await session.send('Reply with exactly this and nothing else: TWO');
    await session.until(session.turnEnd());
    await session.send('/compact');
    await session.until(session.turnEnd());
    await session.send('/context');
    await session.until(session.turnEnd());
  },
};
