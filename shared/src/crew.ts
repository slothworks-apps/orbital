/**
 * Crew: a group of sessions that works on one task and is one body on the map
 * (spec 2026-12-29-crew-design). The user writes to one session, the lead;
 * the lead hands work to members with roles.
 */

/** Settings → Experimental → Crew. Off, members are listed as the ordinary sessions they are. */
export const CREW_ENABLED_KEY = 'crew_enabled';

/** The most members a crew may be approved with. Each is a whole session with its own context. */
export const CREW_LIMIT_MAX = 30;
/** What a new template and an empty proposal start at. */
export const CREW_LIMIT_DEFAULT = 5;
export const CREW_ROLES_MAX = 20;
export const CREW_NAME_MAX = 60;
export const CREW_TEXT_MAX = 20_000;

/** How many times work may come back to the lead without the user writing before the crew pauses. */
export const CREW_ROUNDS_CAP = 20;

/** What a member is for. A crew keeps its own copy, so editing a template changes no crew that runs. */
export interface CrewRole {
  id: string;
  name: string;
  instructions: string;
  /** The agent its members run on; absent or null, the lead's. */
  provider?: string | null;
  /** The provider's own word for a model; null for the lead's. */
  model: string | null;
  /** `read`: Orbital refuses its edits, and no permission mode is shown for it. */
  access: 'write' | 'read';
  /** The mode it works in where the lead's is not narrower; null for the lead's. */
  mode: string | null;
  /** The lead's worktree, or one of its own. */
  place: 'shared' | 'own';
  /** The paths it writes to when its assignment names none; empty: the lead says with each assignment. */
  territory: string[];
  startsMembers: boolean;
}

export interface CrewTemplateBody {
  name: string;
  description: string;
  /** What the lead is told besides what every lead is. */
  leadInstructions: string;
  /** The most members at any time, on every level together. */
  limit: number;
  roles: CrewRole[];
  /**
   * When its members sum up their conversations, as the `auto_compact_window`
   * setting says it; absent from an Orbital older than it. Read through
   * `memberWindowOf`. The lead's conversation goes by the user's own setting.
   */
  memberWindow?: string;
}

/** What the user may change of a crew that runs. */
export type CrewSetup = Pick<CrewTemplateBody, 'roles' | 'limit' | 'leadInstructions' | 'memberWindow'> & {
  /** What was read, sent back with a change of it: refused (`crew_changed`) when the crew is another by now. */
  version?: string;
};

export type CrewScope = { kind: 'global' } | { kind: 'project'; root: string; name: string };

export interface CrewTemplate extends CrewTemplateBody {
  id: number;
  scope: CrewScope;
  updatedAt: number;
}

/** A template as it is picked from on the phone: an answer with all of them fits one frame. */
export interface CrewTemplateBrief extends Pick<CrewTemplate, 'id' | 'name' | 'description' | 'scope' | 'limit'> {
  /** The names of its roles. */
  roles: string[];
}

/** An agent file a role can be started from. The role is a copy. */
export interface CrewAgentFile {
  name: string;
  description: string;
  instructions: string;
  model: string | null;
  /** The file, `~` for home. */
  path: string;
  /** The project it belongs to, null for the user's own. */
  project: string | null;
}

export type CrewAssignmentState =
  /** On the board, not handed out: the lead does that. */
  | 'planned'
  /** Handed to a member. */
  | 'open'
  /** The member asked and waits for the answer. */
  | 'question'
  | 'done'
  /** The member cannot go on. */
  | 'blocked'
  | 'stopped';

/** The states in which an assignment holds its member and its territory. */
export const HELD_ASSIGNMENT: readonly CrewAssignmentState[] = ['open', 'question', 'blocked'];

export interface CrewAssignment {
  id: number;
  /** Null while it is planned and no member has it. */
  memberId: string | null;
  role: string;
  /** Who handed it out: the lead or a member. */
  parentId: string;
  title: string;
  text: string;
  place: 'shared' | 'own';
  territory: string[];
  /** The assignments it waits for. */
  after: number[];
  state: CrewAssignmentState;
  /** The member's last report on it. */
  report: string | null;
  /** The member's turn ended without a report, and this is the end of what it said. */
  unreported: boolean;
  createdAt: number;
  openedAt: number | null;
  closedAt: number | null;
}

/** What a member is doing, for its row and its body. */
export type CrewMemberState = 'waiting' | 'working' | 'paused' | 'done' | 'idle' | 'ended';

/** `Session` is what the client knows a session as. */
export interface CrewMember<Session = unknown> {
  session: Session;
  role: CrewRole;
  /** Its role, numbered when the crew has several of it. */
  label: string;
  /** Where it works, which its role only suggests. */
  place: 'shared' | 'own';
  /** The session that started it: the lead or another member. */
  parentId: string;
  /** The labels from the lead down to it, its own last. */
  path: string[];
  state: CrewMemberState;
  /** Its newest assignment. */
  assignmentId: number | null;
}

/** What the user is asked to approve before anything starts. */
export interface CrewProposal {
  id: number;
  /** `crew`: a crew. `more`: a higher limit, or roles it does not have. */
  kind: 'crew' | 'more';
  /** Why, in the lead's words. */
  said: string;
  roles: CrewRole[];
  limit: number;
  /** The template the lead started from, when it did. */
  templateName: string | null;
  /** The role the member is for that did not fit, when one waits for it. */
  forRole: string | null;
  state: 'pending' | 'approved' | 'refused';
  /** Saved as a template under this name when it was answered. */
  savedAs: string | null;
  at: number;
  answeredAt: number | null;
}

export type CrewPause =
  /** The user paused it. */
  | 'user'
  /** `CREW_ROUNDS_CAP` rounds without the user. */
  | 'rounds';

export interface CrewUsage {
  /** Working time, ms. */
  ms: number;
  /** Dollars, as the statistics count them. */
  cost: number;
  /** A part of it has no price: `cost` is the least it can be. */
  partial?: true;
}

export interface CrewView<Session = unknown> {
  leadId: string;
  /** Null until a proposal is approved or a template picked. */
  crew: {
    templateName: string | null;
    limit: number;
    roles: CrewRole[];
    paused: CrewPause | null;
    rounds: number;
  } | null;
  members: CrewMember<Session>[];
  assignments: CrewAssignment[];
  proposals: CrewProposal[];
  usage: { lead: CrewUsage; members: CrewUsage };
}

/** The crew on its lead, in every list. Absent for a session that leads none. */
export interface CrewSummary {
  /** Nothing is approved yet: the session only proposes a crew. */
  proposed?: true;
  /** Members that have not ended. */
  members: number;
  working: number;
  /** Members and proposals that wait for the user. */
  waiting: number;
  paused: CrewPause | null;
  /** What the lead itself is doing: the session's `status` is the whole crew's. */
  leadStatus: 'working' | 'needs_input' | 'idle' | 'ended';
  /** The first line of what the lead said last, once it has said something since Orbital started. */
  said?: string;
  /** Goes up with every change to the crew: read it again. */
  rev: number;
}

/** One message between two sessions of a crew, on the row it was delivered in. */
export interface CrewMessagePart {
  sessionId: string;
  /** The sender's role, or `Lead`. */
  role: string;
  kind: 'assignment' | 'answer' | 'question' | 'result' | 'blocked' | 'stopped' | 'note';
  title: string;
  text: string;
  /** The turn ended without a report; `text` is the end of what was said. */
  unreported?: boolean;
  /** What `text` comes to, for the one line the user sees of a message Orbital wrote itself. */
  brief?: string;
}

/** The sender of a crew's message that no session wrote. */
export const CREW_ORBITAL = 'Orbital';

type Status = CrewSummary['leadStatus'];

/** What a crew reads as: what waits for the user before what works, and only then what the lead itself is. */
export function crewStatus(lead: Status, leadAsks: boolean, crew: Pick<CrewSummary, 'waiting' | 'working'>): Status {
  if (lead === 'ended') return lead;
  if (leadAsks || crew.waiting > 0) return 'needs_input';
  return crew.working > 0 ? 'working' : lead;
}

export function crewMemberState(member: {
  status: Status; asks: boolean; paused: boolean; assignment: Pick<CrewAssignment, 'state'> | null;
}): CrewMemberState {
  if (member.status === 'ended') return 'ended';
  if (member.asks) return 'waiting';
  if (member.status === 'working') return 'working';
  const state = member.assignment?.state;
  if (member.paused && (state === 'open' || state === 'question')) return 'paused';
  return state === 'done' ? 'done' : 'idle';
}

/** The members under one, at every depth, parents before their own. */
export function membersUnder<M extends { parentId: string; session: { id: string } }>(members: readonly M[], id: string): M[] {
  return members.filter((m) => m.parentId === id).flatMap((m) => [m, ...membersUnder(members, m.session.id)]);
}

/** The members in the order of the tree: each followed by those it started. One whose parent is gone hangs on the lead. */
export function crewTree<M extends { parentId: string; session: { id: string } }>(members: readonly M[], leadId: string): (M & { depth: number })[] {
  const known = new Set([leadId, ...members.map((m) => m.session.id)]);
  const walk = (parent: string, depth: number): (M & { depth: number })[] => members
    .filter((m) => (known.has(m.parentId) ? m.parentId : leadId) === parent)
    .flatMap((m) => [{ ...m, depth }, ...walk(m.session.id, depth + 1)]);
  return walk(leadId, 1);
}
