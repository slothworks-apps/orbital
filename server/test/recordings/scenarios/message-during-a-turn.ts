import type { Scenario } from '../stage.js';

/** A message sent while a turn runs. */
export const messageDuringATurn: Scenario = {
  name: 'message-during-a-turn',
  async run(stage) {
    const session = await stage.start(
      'Run exactly this command with the Bash tool: node -e "setTimeout(() => console.log(\'waited\'), 3000)"\nThen reply with only: FIRST',
    );
    await session.until(session.decision('permission'));
    await session.allow();
    await session.send('Also reply with exactly this on a line of its own: LATER');
    await session.allowUntil(session.says('LATER'));
    await session.until(session.turnEnd());
  },
};
