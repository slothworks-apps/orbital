import type { Scenario } from '../stage.js';

/** An edit, a new file and a failed command, after the mode was switched on a running session. */
export const editWriteAndFailure: Scenario = {
  name: 'edit-write-and-failure',
  files: { 'notes.txt': 'first line\nsecond line\n' },
  async run(stage) {
    const session = await stage.start('Reply with exactly this and nothing else: READY', { permissionMode: 'plan' });
    await session.until(session.turnEnd());
    await session.setPermissionMode('acceptEdits');
    await session.send(
      [
        'Do these three steps in this order, one tool call each, and nothing more:',
        '1. Read notes.txt, then use the Edit tool to change "second line" to "changed line".',
        '2. Use the Write tool to create new.txt with the text: hello',
        '3. Run exactly this command with the Bash tool: node -e "process.exit(3)"',
        'The command is meant to fail; do not run it again. Then reply with only: DONE',
      ].join('\n'),
    );
    await session.allowUntil(session.turnEnd());
  },
};
