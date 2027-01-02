/** The tools of standing agents (spec 2027-01-02-standing-agents-design): a round's own, and the one that proposes an agent. */

import * as z from 'zod/v4';
import { EVERY_MIN, STANDING_MISSION_MAX, STANDING_NAME_MAX, STANDING_NOTES_MAX, standingProposedText, type StandingDraft } from '@orbital/shared/standing';
import { tool, type SessionTools, type ToolResult } from '../providers/tools.js';
import { refuseSubagents, textAnswer } from '../runner/mainSessionTools.js';
import { goesOut } from './guard.js';
import { REPORT_TOOL } from './prompt.js';
import { StandingRefusal, type StandingService } from './service.js';

export const PROPOSE_TOOL = 'standing_propose';

/** A refusal is the tool's answer; anything else is a failure of Orbital's. */
function answered(run: () => string): Promise<ToolResult> {
  try {
    return Promise.resolve(textAnswer({ ok: true, text: run() }));
  } catch (err) {
    if (!(err instanceof StandingRefusal)) throw err;
    return Promise.resolve(textAnswer({ ok: false, text: err.message }));
  }
}

/** What a round has in place of every other tool of Orbital's, and the check before each call it makes. */
export function roundTools(service: StandingService, sessionId: string): SessionTools | undefined {
  if (!service.isRound(sessionId)) return undefined;
  const shimDir = service.shimDirOf(sessionId);
  return {
    ...(shimDir ? { shimDir } : {}),
    tools: [tool(
      REPORT_TOOL,
      'Write into the record of the standing agent you are. kind "result": one thing worth the user\'s attention, as soon as you have it. kind "done": the round is over; end your turn after it.',
      {
        kind: z.enum(['result', 'done']),
        title: z.string().optional().describe('For a result: what it is, in one short line.'),
        text: z.string().optional().describe('For a result: what came of it and why it matters, in a few sentences. Markdown.'),
        url: z.string().optional().describe('For a result: a link to it, such as the pull request.'),
        words: z.string().optional().describe('For done: what came of the round, in a few words.'),
        notes: z.string().max(STANDING_NOTES_MAX).optional().describe('For done: all your notes as the next round should read them; they replace the earlier ones. Leave out to keep those.'),
      },
      ({ kind, title, text, url, words, notes }) => answered(() => service.report(sessionId, kind === 'result'
        ? { kind, title: title ?? '', text: text ?? '', ...(url ? { url } : {}) }
        : { kind, words: words ?? '', ...(notes === undefined ? {} : { notes }) })),
      { asks: false, alwaysLoad: true, beforeCall: refuseSubagents('Only the main session reports. Put it into your answer.') },
    )],
    isolated: true,
    asksNobody: true,
    guardCall: (name, input) => goesOut(name, input, service.boundsOf(sessionId)),
  };
}

const wakeShape = z.object({
  kind: z.enum(['every', 'at', 'always', 'manual']),
  minutes: z.number().int().min(EVERY_MIN).optional().describe('For every.'),
  times: z.array(z.string()).optional().describe('For at: times of day as 08:00.'),
  days: z.array(z.number().int().min(1).max(7)).optional().describe('For at: 1 is Monday, 7 Sunday. Leave out for every day.'),
});

/** What an ordinary session has while standing agents are on: proposing one, which the user approves. */
export function proposeTools(service: StandingService, sessionId: string, at: { cwd: string; claudeDirId: number }): SessionTools {
  return {
    tools: [tool(
      PROPOSE_TOOL,
      'Propose a standing agent to the user: one that wakes by itself on a schedule, does a round of work nobody watches, and leaves results in a record. ' +
        'Use it when the user wants something looked after, watched or done again and again, or wants to change one they have (agent_id, from list_standing_agents in orbital_operations). ' +
        'Say only what the user asked for; what you leave out has a default. They see a card, may change it, and nothing exists before they approve. Returns at once: end your turn, the answer comes as a message.',
      {
        said: z.string().max(400).describe('One or two sentences to the user about what you propose.'),
        agent_id: z.string().optional().describe('The standing agent to change. Leave out for a new one.'),
        name: z.string().max(STANDING_NAME_MAX).optional().describe('Short, as it stands in a list. Needed for a new one.'),
        mission: z.string().max(STANDING_MISSION_MAX).optional().describe(
          'What it should do, whole: a round knows nothing of this conversation. Where to look, what counts as worth doing, what to leave. In a repository Orbital gives each round a worktree and a branch of its own and lets it push only that branch, so say nothing of making, naming or cleaning up either. It keeps notes between rounds, and rounds come slower while there is nothing new. In the user\'s language. Needed for a new one.',
        ),
        folder: z.string().optional().describe('The absolute path it works in. Leave out for yours.'),
        wakes: z.array(wakeShape).optional().describe('When it works: every N minutes, at times of day, always (one round after another), or manual. Default every day at 08:00.'),
        hours: z.object({ from: z.string(), to: z.string() }).nullable().optional().describe('The only hours it may work in, as 22:00 and 07:00. Null for always.'),
        model: z.string().nullable().optional().describe('Only when the user named one.'),
        may: z.array(z.string()).optional().describe('The MCP tools it may call, by full names as mcp__server__tool. It has no others. Name only what the mission needs, reading ones if you can.'),
        reserve: z.number().int().optional().describe('The share of the plan\'s limit it leaves the user, in per cent. Default 30.'),
        most_waiting: z.number().int().optional().describe('With so many results waiting for the user it stops. Default 5.'),
        round_minutes: z.number().int().optional().describe('The longest one round may take. Default 120.'),
        notify: z.boolean().optional().describe('Whether a result notifies the user. Default true.'),
      },
      (args) => answered(() => {
        const wakes = args.wakes?.map((wake) => (wake.kind === 'at' ? { ...wake, days: wake.days ?? [1, 2, 3, 4, 5, 6, 7] } : wake)) as StandingDraft['wakes'] | undefined;
        const said: Partial<StandingDraft> = {
          name: args.name, mission: args.mission, cwd: args.folder, wakes, hours: args.hours, model: args.model, may: args.may,
          reserve: args.reserve, mostWaiting: args.most_waiting, roundMinutes: args.round_minutes, notify: args.notify,
        };
        const draft = Object.fromEntries(Object.entries(said).filter(([, value]) => value !== undefined)) as Partial<StandingDraft>;
        const { id } = service.propose(sessionId, args.said, args.agent_id ? draft : { ...at, ...draft }, args.agent_id ?? null);
        return standingProposedText(id);
      }),
      { asks: false, beforeCall: refuseSubagents('Only the main session proposes a standing agent.') },
    )],
  };
}
