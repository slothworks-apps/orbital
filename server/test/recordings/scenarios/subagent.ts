import type { Scenario } from '../stage.js';

/** A subagent, with its own tool calls. */
export const subagent: Scenario = {
  name: 'subagent',
  files: { 'notes.txt': 'the word is PEAR\n' },
  async run(stage) {
    const session = await stage.start(
      [
        'Use the Agent tool once, with the general-purpose agent and this prompt:',
        '"Read notes.txt. Then run exactly this command with the Bash tool: node -e \\"console.log(3 + 3)\\". Report the word in the file and the output."',
        'Use no other tool yourself. When the agent has reported back, and not before, reply with only: REPORTED',
      ].join('\n'),
    );
    await session.allowUntil(session.taskEnd());
    await session.allowUntil(session.says('REPORTED'));
    await session.until(session.turnEnd());
  },
};
