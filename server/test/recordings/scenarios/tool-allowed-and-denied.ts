import type { Scenario } from '../stage.js';

/** A tool call allowed, and one denied. */
export const toolAllowedAndDenied: Scenario = {
  name: 'tool-allowed-and-denied',
  async run(stage) {
    const session = await stage.start(
      'Run exactly this command with the Bash tool: node -e "console.log(1 + 1)"\nThen reply with only its output.',
    );
    await session.until(session.decision('permission'));
    await session.allow();
    await session.until(session.turnEnd());
    await session.send(
      'Run exactly this command with the Bash tool: node -e "console.log(2 + 2)"\nIf it is refused, do not try anything else and reply with only: REFUSED',
    );
    await session.until(session.decision('permission'));
    await session.deny('Not this one.');
    await session.until(session.turnEnd());
  },
};
