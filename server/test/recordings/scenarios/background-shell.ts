import type { Scenario } from '../stage.js';

/** A background shell that outlives its turn, then ends. */
export const backgroundShell: Scenario = {
  name: 'background-shell',
  files: { 'notes.txt': 'the word is PEAR\n' },
  async run(stage) {
    const session = await stage.start(
      [
        'Run exactly this command with the Bash tool, with run_in_background set to true and the description "[wait] short timer":',
        'node -e "setTimeout(() => console.log(\'finished\'), 15000)"',
        'Do not wait for it and use no other tool: reply at once with only: STARTED',
        // More than one frame in the turn the CLI starts by itself: with one,
        // a turn begun twice looks the same as a turn begun once.
        'When you are told that it has ended, read notes.txt with the Read tool, then reply with only: ENDED',
      ].join('\n'),
    );
    await session.until(session.decision('permission'));
    await session.allow();
    await session.until(session.turnEnd());
    await session.until(session.status('working'));
    await session.until(session.taskEnd());
    await session.until(session.says('ENDED'));
    await session.until(session.turnEnd());
  },
};
