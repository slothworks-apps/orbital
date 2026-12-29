import type { Scenario } from '../stage.js';

/** A plan, approved. */
export const planApproved: Scenario = {
  name: 'plan-approved',
  async run(stage) {
    const session = await stage.start(
      'Plan this: create hello.txt with the text "hi". Explore nothing and ask nothing. Write a plan of one sentence and call ExitPlanMode. Once it is approved, create the file and reply with only: DONE',
      { permissionMode: 'plan' },
    );
    await session.allowUntil(session.decision('plan'));
    await session.allow();
    await session.allowUntil(session.turnEnd());
  },
};
