/** The crew's tools for the agents (spec 2026-12-29-crew-design § Assignments and reports). */

import * as z from 'zod/v4';
import { CREW_LIMIT_MAX, type CrewRole } from '@orbital/shared/crew';
import { tool, type OrbitalTool, type SessionTools, type ToolResult } from '../providers/tools.js';
import { CrewRefusal, type CrewService } from './service.js';

const says = (text: string): ToolResult => ({ content: [{ type: 'text', text }] });

/** A refusal is the tool's answer; anything else is a failure of Orbital's. */
async function answered(run: () => string | Promise<string>): Promise<ToolResult> {
  try {
    return says(await run());
  } catch (err) {
    if (!(err instanceof CrewRefusal)) throw err;
    return { ...says(err.message), isError: true };
  }
}

const roleShape = (agents: { id: string; name: string }[]) => z.object({
  name: z.string().describe('Short, as the user will see it: Developer, Reviewer.'),
  instructions: z.string().describe('What every member of this role is told, whatever its assignment.'),
  access: z.enum(['write', 'read']).describe('read: Orbital refuses its edits. Use it for reviewers and thinkers.'),
  ...(agents.length > 1 ? {
    provider: z.string().optional().describe(
      `The agent the members of this role run on: ${agents.map(({ id, name }) => `\`${id}\` (${name})`).join(', ')}. Leave out for your own. Name another only when the user asked for it.`,
    ),
  } : {}),
  model: z.string().optional().describe('Leave out for your own, or on another agent for that one\'s default.'),
  place: z.enum(['shared', 'own']).optional().describe('shared (default): your worktree, writing only in its territory. own: a worktree and branch of its own, made from your last commit.'),
  territory: z.array(z.string()).optional().describe('For a shared place: the paths it always writes to, relative to the worktree\'s root. Leave out to name them with each assignment.'),
  starts_members: z.boolean().optional().describe('Whether it may split its work among members of its own. Default true.'),
});

type RoleInput = Omit<z.output<ReturnType<typeof roleShape>>, 'provider'> & { provider?: string };
const roleOf = ({ starts_members, ...role }: RoleInput): Partial<CrewRole> => ({ ...role, startsMembers: starts_members ?? true });

function proposeTool(crew: CrewService, id: string): OrbitalTool {
  return tool('crew_propose',
    'Ask the user to approve a crew: other sessions that work for you, each with a role, while the user talks to you only. Propose one when the user asks for a crew, or for more roles or members than they approved. Do not propose one unasked: every member is a whole session with its own context and cost. The user sees a card, may change it, and nobody starts before they approve. Returns at once: end your turn, the answer comes as a message.',
    {
      said: z.string().describe('One or two sentences to the user: why this crew, or why more.'),
      roles: z.array(roleShape(crew.agents())).optional().describe('The roles; when the crew exists, only the new ones.'),
      limit: z.number().int().min(1).max(CREW_LIMIT_MAX).optional().describe('The most members at all, on every level together. As few as the work needs.'),
      for_role: z.string().optional().describe('When you are out of members: the role you need the next one for.'),
    },
    (args) => answered(() => {
      crew.propose(id, { said: args.said, roles: args.roles?.map((role) => roleOf(role as RoleInput)), limit: args.limit, forRole: args.for_role });
      return 'The user sees the proposal. End your turn; the answer comes as a message.';
    }),
    { asks: false });
}

function handingTools(crew: CrewService, id: string): OrbitalTool[] {
  return [
    tool('crew_assign',
      'Give a member of your crew a piece of work. Name a role to start a new member, or a member of yours that has finished to give it a next piece that goes on from what it did, in the same conversation; for unrelated work start a new one while there is room. The assignment is all it knows: what to do, what is already decided, where to look, what counts as finished. Returns at once; the report comes as a message after your turn is over, so do not wait or poll. With planned it only goes on the board; hand it out later with assignment.',
      {
        role: z.string().optional().describe('The role of a new member.'),
        member: z.string().optional().describe('A member you have, by its name in crew_status, instead of role.'),
        title: z.string().max(120).optional().describe('A few words for the board. Needed unless assignment is given.'),
        text: z.string().optional().describe('The whole assignment. Needed unless assignment is given.'),
        territory: z.array(z.string()).optional().describe('In a shared worktree: the paths it may write to, relative to its root. A path covers all beneath it; * and ** work. Nobody else may hold the same ones, and you do not edit them until it reports.'),
        place: z.enum(['shared', 'own']).optional().describe('For a new member; its role\'s when left out. A worktree of its own starts from your last commit: what you have not committed is not in it.'),
        after: z.array(z.number().int()).optional().describe('Numbers of the assignments that have to be done first.'),
        planned: z.boolean().optional().describe('Only put it on the board.'),
        assignment: z.number().int().optional().describe('The number of a planned one to hand out now.'),
      },
      (args) => answered(async () => {
        const { assignment, member } = await crew.assign(id, { ...args, title: args.title ?? '', text: args.text ?? '' });
        return member === null ? `#${assignment.id} is planned.` : `#${assignment.id} went to ${member}.`;
      }),
      { asks: false }),
    tool('crew_send',
      'Answer a member\'s question, or correct what it is doing. A finished or stopped one goes on with its last assignment. For new work use crew_assign.',
      { member: z.string().describe('Its name in crew_status, or the number of its assignment.'), text: z.string() },
      (args) => answered(() => {
        const { label, answers } = crew.send(id, args.member, args.text);
        return `${answers ? 'Answered' : 'Sent to'} ${label}.`;
      }),
      { asks: false }),
    tool('crew_stop',
      'Stop a member of yours, and those working under it. Its conversation stays, and crew_send lets it go on.',
      { member: z.string().describe('Its name in crew_status, or the number of its assignment.') },
      (args) => answered(async () => `${await crew.stopChild(id, args.member)} is stopped.`),
      { asks: false }),
  ];
}

const statusTool = (crew: CrewService, id: string): OrbitalTool => tool('crew_status',
  'The crew: its roles, who works on what, and the board with the short results. Reports come to you by themselves; use this to look something up, not to wait.',
  {}, () => answered(() => crew.status(id)), { asks: false });

const reportTool = (crew: CrewService, id: string): OrbitalTool => tool('crew_report',
  'Tell the one who started you how your assignment stands. done: finished, with what came of it. question: something has to be decided; end your turn unless there is other work to do meanwhile. blocked: you cannot go on. Keep it short and name files instead of repeating them.',
  { kind: z.enum(['done', 'question', 'blocked']), text: z.string().min(1) },
  (args) => answered(() => {
    crew.report(id, args.kind, args.text);
    return args.kind === 'done' ? 'Reported. End your turn.' : 'Sent. The answer comes as a message.';
  }),
  { asks: false });

const editGuard = (crew: CrewService, id: string) => (file: string) => crew.refuseEdit(id, file);

/**
 * What a member has in place of every other tool of Orbital's: with those it
 * could go around the one it works for (spec § Staying inside the crew).
 */
export function memberTools(crew: CrewService, id: string): SessionTools | undefined {
  if (!crew.hides(id)) return undefined;
  const { role } = crew.member(id)!;
  const writesOnly = crew.writesOnly(id);
  return {
    tools: [statusTool(crew, id), reportTool(crew, id), ...(role.startsMembers ? handingTools(crew, id) : [])],
    instructions: 'You are a member of a crew. Nobody reads what you write here but the one who started you, and only what you report with crew_report. The user does not answer you: ask with crew_report.',
    isolated: true, asksNobody: true, guardEdit: editGuard(crew, id), ...(writesOnly ? { writesOnly } : {}),
  };
}

/** What a session that leads a crew, or could, has besides its other tools. */
export function leadTools(crew: CrewService, id: string, supported: boolean): SessionTools | undefined {
  if (!crew.isEnabled() || !supported) return undefined;
  return { tools: [proposeTool(crew, id), ...handingTools(crew, id), statusTool(crew, id)], guardEdit: editGuard(crew, id) };
}
