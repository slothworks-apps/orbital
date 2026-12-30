/**
 * Crews (spec 2026-12-29-crew-design): the board, who works for whom, and
 * what they write each other. A crew is named by its lead. Members are
 * sessions as any other, started through the same launch; what makes one a
 * member is its row in `crew_members`.
 *
 * What sessions of a crew write each other goes through `crew_messages`: it
 * is written there first and delivered once its reader can take it, so a
 * restart loses nothing and several reports become one turn.
 */

import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import {
  CREW_ENABLED_KEY, CREW_ROUNDS_CAP, HELD_ASSIGNMENT, crewMemberState, crewStatus, membersUnder,
  type CrewAssignment, type CrewMessagePart, type CrewPause, type CrewProposal, type CrewRole, type CrewSummary, type CrewTemplateBody, type CrewUsage, type CrewView,
} from '@orbital/shared/crew';
import type { SenderSession } from '@orbital/shared/sessionMessages';
import type { OrbitalDb } from '../db/database.js';
import {
  crewAssignments, crewMembers, crewMessages, crewProposals, crews, sessionColumns, sessions, sessionStats,
} from '../db/schema.js';
import { resolveGitDirs } from '../git/gitState.js';
import type { DriverModes } from '../providers/modes.js';
import { sessionCost } from '../stats/pricing.js';
import type { ChatMessage, SessionRow, SessionStatus } from '../types.js';
import { mayStartMembers, memberMode } from './rights.js';
import { checkLimit, checkRoles, type CrewTemplates } from './templates.js';
import { mayWrite, normalTerritory, outsideOf, overlapOf } from './territory.js';

type CrewRow = typeof crews.$inferSelect;
type MemberRow = typeof crewMembers.$inferSelect;
type AssignmentRow = typeof crewAssignments.$inferSelect;
type ProposalRow = typeof crewProposals.$inferSelect;

/** Something asked of a crew that cannot be done, in words for whoever asked. */
export class CrewRefusal extends Error {
  constructor(message: string, readonly code = 'crew_refused') {
    super(message);
  }
}

export interface LaunchMember {
  id: string;
  leadId: string;
  cwd: string;
  prompt: string;
  permissionMode: string;
  model?: string;
  claudeDirId: number;
  provider: string;
  title: string;
  from: SenderSession;
  /** Absent for one that works in its parent's tree. */
  worktree?: { base: string; branch: string };
}

/** What the crew does to sessions, by the ways everything else does it. Set once the routes are there. */
export interface CrewHost {
  /** Rejects with a reason when it could not be started. */
  launch(member: LaunchMember): Promise<void>;
  /** True when it started a turn. */
  deliver(sessionId: string, text: string, from: SenderSession): Promise<boolean>;
  end(sessionId: string): Promise<void>;
  reopen(sessionId: string, cutOff: boolean): void;
  /** Throws away a session that has not started. False when it has. */
  discard(sessionId: string): boolean;
}

export interface CrewDeps {
  db: OrbitalDb;
  setting: (key: string) => string | undefined | null;
  templates: CrewTemplates;
  runner: {
    status(id: string): SessionStatus | undefined;
    pendingDecision(id: string): unknown;
    interrupt(id: string): Promise<void>;
    setPermissionMode(id: string, mode: string): Promise<void>;
  };
  statusOf: (row: SessionRow) => SessionStatus;
  /** Whether it asks the user for something itself: a decision, a gate, a lost login. */
  asks: (row: SessionRow) => boolean;
  describe: (sessionId: string) => SenderSession | null;
  workingDirOf: (row: SessionRow) => string;
  modesOf: (provider: string) => DriverModes | null;
  supports: (provider: string) => boolean;
  isLimitWaiting: (sessionId: string) => boolean;
  /** Where the making of its worktree stands; null for one that has started. */
  setupOf: (sessionId: string) => 'running' | 'failed' | null;
  /** The branch or commit checked out in a directory; null outside a repository. */
  refOf: (cwd: string) => string | null;
  hasBackgroundWork: (sessionId: string) => boolean;
  /** Tells every client how the session stands. */
  publish: (sessionId: string) => void;
  /** Something went wrong that nobody waits to hear. */
  failed: (sessionId: string, doing: string, err: unknown) => void;
  now?: () => number;
}

export interface AssignInput {
  role?: string;
  member?: string;
  title: string;
  text: string;
  territory?: string[];
  place?: 'shared' | 'own';
  after?: number[];
  planned?: boolean;
  /** A planned one to hand out. */
  assignment?: number;
}

/** How long a session is left alone after its turn ended: whoever else has something for it comes first, and reports that arrive together go together. */
const SETTLE_MS = 400;
/** How often a crew at work is told of at most. */
const PUBLISH_MS = 250;
/** How much of a member's last words stands in for a report. */
const UNREPORTED_CHARS = 1500;

const PROPOSE_FIRST = 'The user wants this work done by a crew that you lead. Look at the task first, then propose the crew with crew_propose: the roles it needs and the most members it may have. Nobody starts before the user approves it.';

const LEAD = 'Lead';
/** Who Orbital's own words to a session come from. */
const ORBITAL = 'Orbital';

/** What a card shows of what the lead said. */
const SAID_CHARS = 200;

export class CrewService {
  private host: CrewHost | null = null;
  private readonly lastText = new Map<string, string>();
  private readonly leadSaid = new Map<string, string>();
  /** Members whose turn ended since they were last looked at. */
  private readonly turned = new Set<string>();
  private readonly settling = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly publishing = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly delivering = new Set<string>();
  private readonly revs = new Map<string, number>();
  /** Which session leads each member's crew: asked for every frame published. */
  private leads: Map<string, string> | null = null;
  /** Sessions whose agent was started with the crew's tools. */
  private readonly equipped = new Set<string>();
  /** Sessions started to propose a crew, which have not yet. */
  private readonly proposing = new Set<string>();
  private readonly now: () => number;

  constructor(private readonly deps: CrewDeps) {
    this.now = deps.now ?? Date.now;
  }

  useHost(host: CrewHost): void {
    this.host = host;
  }

  isEnabled(): boolean {
    return this.deps.setting(CREW_ENABLED_KEY) === 'true';
  }

  dispose(): void {
    for (const timer of [...this.settling.values(), ...this.publishing.values()]) clearTimeout(timer);
    this.settling.clear();
    this.publishing.clear();
  }

  // ---- Who is in it -----------------------------------------------------

  private leadIndex(): Map<string, string> {
    return this.leads ??= new Map(this.deps.db.select({ id: crewMembers.sessionId, lead: crewMembers.leadId }).from(crewMembers).all().map((m) => [m.id, m.lead]));
  }

  /** The lead of the crew a session is a member of, or null. Known whatever the switch says. */
  leadOf(sessionId: string): string | null {
    return this.leadIndex().get(sessionId) ?? null;
  }

  /** Whether a session is shown inside its crew only. */
  hides(sessionId: string): boolean {
    return this.leadOf(sessionId) !== null && this.isEnabled();
  }

  memberIds(): string[] {
    return [...this.leadIndex().keys()];
  }

  /** Whether the session leads a crew the user approved. */
  leadsCrew(sessionId: string): boolean {
    return this.crew(sessionId) !== null;
  }

  crew(leadId: string): CrewRow | null {
    return this.deps.db.select().from(crews).where(eq(crews.leadId, leadId)).get() ?? null;
  }

  members(leadId: string): MemberRow[] {
    return this.deps.db.select().from(crewMembers).where(eq(crewMembers.leadId, leadId)).orderBy(asc(crewMembers.createdAt), asc(crewMembers.label)).all();
  }

  member(sessionId: string): MemberRow | null {
    return this.deps.db.select().from(crewMembers).where(eq(crewMembers.sessionId, sessionId)).get() ?? null;
  }

  assignments(leadId: string): AssignmentRow[] {
    return this.deps.db.select().from(crewAssignments).where(eq(crewAssignments.leadId, leadId)).orderBy(asc(crewAssignments.id)).all();
  }

  private latest(memberId: string): AssignmentRow | null {
    return this.deps.db.select().from(crewAssignments).where(eq(crewAssignments.memberId, memberId)).orderBy(desc(crewAssignments.openedAt), desc(crewAssignments.id)).limit(1).get() ?? null;
  }

  private held(memberId: string): AssignmentRow | null {
    const a = this.latest(memberId);
    return a && HELD_ASSIGNMENT.includes(a.state) ? a : null;
  }

  private row(id: string): SessionRow | null {
    return this.deps.db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as SessionRow | undefined ?? null;
  }

  private rootLead(id: string): string {
    return this.leadOf(id) ?? id;
  }

  private labelOf(id: string): string {
    return this.member(id)?.label ?? LEAD;
  }

  // ---- What the clients see ---------------------------------------------

  /** The lead's own summary; null for a session without members and proposals. */
  summaryOf(row: SessionRow): CrewSummary | null {
    if (!this.isEnabled()) return null;
    const crew = this.crew(row.id);
    const proposals = this.pendingProposals(row.id);
    if (!crew && proposals.length === 0) return null;
    let [members, working, waiting] = [0, 0, proposals.length];
    for (const m of this.members(row.id)) {
      const session = this.row(m.sessionId);
      if (!session) continue;
      const status = this.deps.statusOf(session);
      if (status === 'ended') continue;
      members += 1;
      if (this.deps.asks(session)) waiting += 1;
      else if (status === 'working' || this.deps.setupOf(session.id) === 'running') working += 1;
    }
    const said = this.leadSaid.get(row.id);
    return {
      ...(crew ? {} : { proposed: true as const }),
      ...(said ? { said } : {}),
      members, working, waiting, paused: crew?.paused ?? null, leadStatus: this.deps.statusOf(row), rev: this.rev(row.id),
    };
  }

  /** What the session's planet shows: for a lead, how its whole crew stands. */
  effectiveStatus(row: SessionRow, own: SessionStatus): SessionStatus {
    const summary = this.summaryOf(row);
    return summary ? crewStatus(own, this.deps.asks(row), summary) : own;
  }

  view<S>(leadId: string, shape: (row: SessionRow) => S): CrewView<S> {
    const crew = this.crew(leadId);
    const all = this.assignments(leadId);
    const rows = this.members(leadId);
    const label = new Map(rows.map((m) => [m.sessionId, m.label]));
    const parent = new Map(rows.map((m) => [m.sessionId, m.parentId]));
    const pathOf = (id: string): string[] => {
      const path: string[] = [];
      for (let at: string | undefined = id; at !== undefined && label.has(at); at = parent.get(at)) path.unshift(label.get(at)!);
      return path;
    };
    const members = rows.flatMap((m) => {
      const session = this.row(m.sessionId);
      if (!session) return [];
      const assignment = this.latest(m.sessionId);
      const status = this.deps.setupOf(session.id) === 'running' ? 'working' as const : this.deps.statusOf(session);
      return [{
        session: shape(session), role: m.role, label: m.label, place: m.place, parentId: m.parentId, path: pathOf(m.sessionId),
        state: crewMemberState({ status, asks: this.deps.asks(session), paused: crew?.paused != null, assignment }),
        assignmentId: assignment?.id ?? null,
      }];
    });
    return {
      leadId,
      crew: crew && { templateName: crew.templateName, limit: crew.limit, roles: crew.roles, paused: crew.paused, rounds: crew.rounds },
      members, assignments: all.map(toAssignment),
      proposals: this.deps.db.select().from(crewProposals).where(eq(crewProposals.leadId, leadId)).orderBy(asc(crewProposals.id)).all().map(toProposal),
      usage: { lead: this.usageOf([leadId]), members: this.usageOf(rows.map((m) => m.sessionId)) },
    };
  }

  private usageOf(ids: string[]): CrewUsage {
    if (ids.length === 0) return { ms: 0, cost: 0 };
    return this.deps.db.select({ stats: sessionStats, model: sessions.resolvedModel, provider: sessions.provider }).from(sessionStats)
      .innerJoin(sessions, eq(sessions.id, sessionStats.sessionId)).where(inArray(sessionStats.sessionId, ids)).all()
      .reduce<CrewUsage>((sum, { stats, model, provider }) => ({
        ms: sum.ms + stats.apiMs + stats.localToolMs + stats.mcpMs,
        cost: sum.cost + costOfRow(stats, model, provider),
      }), { ms: 0, cost: 0 });
  }

  private rev(leadId: string): number {
    const known = this.revs.get(leadId);
    if (known !== undefined) return known;
    // From the clock, so that a restart does not start below what a client has seen.
    this.revs.set(leadId, this.now());
    return this.revs.get(leadId)!;
  }

  /** Something about the crew changed: its lead is told of again, soon. */
  touch(leadId: string): void {
    this.revs.set(leadId, this.rev(leadId) + 1);
    if (this.publishing.has(leadId)) return;
    const timer = setTimeout(() => {
      this.publishing.delete(leadId);
      this.deps.publish(leadId);
    }, PUBLISH_MS);
    timer.unref?.();
    this.publishing.set(leadId, timer);
  }

  /** The switch was turned: members come out of their crews, or go back into them. */
  switched(): { members: string[]; leads: string[] } {
    this.leads = null;
    return { members: this.memberIds(), leads: this.deps.db.select({ id: crews.leadId }).from(crews).all().map((c) => c.id) };
  }

  // ---- Making one -------------------------------------------------------

  /** The crew a template makes. Picking it was the approval. */
  create(leadId: string, template: CrewTemplateBody): void {
    const from = { templateName: template.name, leadInstructions: template.leadInstructions, roles: template.roles, limit: template.limit };
    this.deps.db.insert(crews).values({ leadId, ...from, createdAt: this.now() }).onConflictDoUpdate({ target: crews.leadId, set: from }).run();
    this.touch(leadId);
  }

  /** Before a session starts that is to lead a crew: from a template, or with one it proposes first. */
  beginLaunch(leadId: string, template: CrewTemplateBody | null): void {
    if (template) this.create(leadId, template);
    else this.proposing.add(leadId);
  }

  /** Takes back a crew made for a launch that failed. */
  forgetLaunch(leadId: string): void {
    this.proposing.delete(leadId);
    this.deps.db.delete(crews).where(eq(crews.leadId, leadId)).run();
  }

  propose(leadId: string, input: { said: string; roles?: unknown; limit?: unknown; forRole?: string }): CrewProposal {
    this.requireOn();
    if (this.leadOf(leadId)) throw new CrewRefusal('Only the lead of a crew asks the user for more. Tell the one who started you, with crew_report.');
    const row = this.row(leadId);
    if (!row || !this.deps.supports(row.provider)) throw new CrewRefusal('This session cannot lead a crew.');
    const crew = this.crew(leadId);
    const roles = checkRoles(input.roles ?? [], crew ? 0 : 1);
    if (!roles.ok) throw new CrewRefusal(roles.error);
    const limit = checkLimit(input.limit ?? crew?.limit);
    if (!limit.ok) throw new CrewRefusal(limit.error);
    if (crew && limit.value < crew.limit) throw new CrewRefusal(`The user approved ${crew.limit} members; you may only ask for more.`);
    const taken = crew && roles.value.find((r) => crew.roles.some((had) => sameName(had.name, r.name)));
    if (taken) throw new CrewRefusal(`The crew already has a role called ${taken.name}.`);
    if (crew && roles.value.length === 0 && limit.value === crew.limit) throw new CrewRefusal('Say what the crew should have more of: roles, or a higher limit.');
    if (this.pendingProposals(leadId).length > 0) throw new CrewRefusal('The user has not answered your last proposal yet. End your turn and wait for the answer.');
    const saved = this.deps.db.insert(crewProposals).values({
      leadId, kind: crew ? 'more' : 'crew', said: input.said.trim(), roles: roles.value, limit: limit.value,
      templateName: crew?.templateName ?? null, forRole: input.forRole ?? null, state: 'pending', at: this.now(),
    }).returning().get();
    this.proposing.delete(leadId);
    this.touch(leadId);
    return toProposal(saved);
  }

  private pendingProposals(leadId: string): ProposalRow[] {
    return this.deps.db.select().from(crewProposals).where(and(eq(crewProposals.leadId, leadId), eq(crewProposals.state, 'pending'))).all();
  }

  /** The user's answer: what they approved, as they left it. */
  answer(leadId: string, proposalId: number, answer: { approve: boolean; roles?: unknown; limit?: unknown; saveAs?: unknown }): void {
    this.requireOn();
    const asked = this.pendingProposals(leadId).find((p) => p.id === proposalId);
    if (!asked) throw new CrewRefusal('The proposal was answered already.', 'proposal_answered');
    const crew = this.crew(leadId);
    let { roles, limit } = asked;
    let savedAs: string | null = null;
    if (answer.approve) {
      if (answer.roles !== undefined) {
        const checked = checkRoles(answer.roles, crew ? 0 : 1);
        if (!checked.ok) throw new CrewRefusal(checked.error, 'invalid_roles');
        roles = checked.value;
      }
      if (answer.limit !== undefined) {
        const checked = checkLimit(answer.limit);
        if (!checked.ok) throw new CrewRefusal(checked.error, 'invalid_limit');
        limit = checked.value;
      }
      if (answer.saveAs !== undefined && answer.saveAs !== null) {
        const all = [...(crew?.roles ?? []), ...roles];
        const saved = this.deps.templates.create({ ...(answer.saveAs), leadInstructions: crew?.leadInstructions ?? '', limit, roles: all });
        if (!saved.ok) throw new CrewRefusal(saved.error, 'invalid_template');
        savedAs = saved.value.name;
      }
    }
    const { db } = this.deps;
    db.transaction((tx) => {
      tx.update(crewProposals).set({ state: answer.approve ? 'approved' : 'refused', roles, limit, savedAs, answeredAt: this.now() }).where(eq(crewProposals.id, proposalId)).run();
      if (!answer.approve) return;
      if (crew) tx.update(crews).set({ roles: [...crew.roles, ...roles], limit }).where(eq(crews.leadId, leadId)).run();
      else tx.insert(crews).values({ leadId, templateName: savedAs, roles, limit, createdAt: this.now() }).run();
    });
    this.userActed(leadId);
    const now = this.crew(leadId);
    this.write({
      leadId, from: leadId, to: leadId,
      part: {
        sessionId: leadId, role: ORBITAL, kind: 'answer', title: answer.approve ? 'Crew approved' : 'Crew refused',
        text: answer.approve
          ? `The user approved it. ${rolesText(now?.roles ?? roles)}\nAt most ${limit} members, on all levels together. Hand out the first assignments with crew_assign.`
          : crew ? 'The user refused. The crew stays as it is.' : 'The user refused. Do the work alone.',
      },
    });
  }

  /** What a session that already runs is told when the user makes it a lead. */
  startFor(leadId: string, template: CrewTemplateBody | null): void {
    this.requireOn();
    const row = this.row(leadId);
    if (!row || !this.deps.supports(row.provider)) throw new CrewRefusal('This session cannot lead a crew.', 'unsupported');
    if (this.leadOf(leadId)) throw new CrewRefusal('It is a member of a crew.', 'crew_member');
    if (this.crew(leadId)) throw new CrewRefusal('It leads a crew already.', 'has_crew');
    if (template) this.create(leadId, template);
    this.write({
      leadId, from: leadId, to: leadId,
      part: {
        sessionId: leadId, role: ORBITAL, kind: 'note', title: 'Make it a crew',
        text: template
          ? `The user made you the lead of a crew.\n${this.leadBriefing(leadId)}`
          : PROPOSE_FIRST,
      },
    });
  }

  /** What the agent of a lead is told with every start, or null. */
  appendixOf(sessionId: string): string | null {
    if (!this.isEnabled() || this.leadOf(sessionId) !== null) return null;
    if (this.proposing.has(sessionId)) return PROPOSE_FIRST;
    if (!this.crew(sessionId)) return null;
    return `You lead a crew.\n${this.leadBriefing(sessionId)}`;
  }

  private leadBriefing(leadId: string): string {
    const crew = this.crew(leadId)!;
    return [
      `${rolesText(crew.roles)}\nAt most ${crew.limit} members, on all levels together.`,
      'Split the work into assignments and hand them out with crew_assign. It returns at once; the reports come to you as messages once your turn is over, so end your turn when you have nothing else to do and do not poll. Members see the board but neither each other\'s conversations nor yours: an assignment must say everything it needs. The user talks to you only.',
      crew.leadInstructions,
    ].filter(Boolean).join('\n\n');
  }

  // ---- Handing out work -------------------------------------------------

  private requireOn(): void {
    if (!this.isEnabled()) throw new CrewRefusal('Crew is switched off in Orbital\'s Settings.', 'crew_off');
  }

  private requireCrew(caller: string): { leadId: string; crew: CrewRow; member: MemberRow | null } {
    this.requireOn();
    const member = this.member(caller);
    const leadId = member?.leadId ?? caller;
    const crew = this.crew(leadId);
    if (!crew) throw new CrewRefusal('There is no crew yet. Propose one with crew_propose.', 'no_crew');
    if (member && !member.role.startsMembers) throw new CrewRefusal('Your role does not start members.');
    if (crew.paused) throw new CrewRefusal('The crew is paused; the user lets it continue. End your turn.', 'crew_paused');
    return { leadId, crew, member };
  }

  /** The caller's own member of that name, or the reason there is none. */
  private childNamed(caller: string, name: string): MemberRow {
    const own = this.members(this.rootLead(caller)).filter((m) => m.parentId === caller);
    const wanted = name.trim();
    const found = own.find((m) => sameName(m.label, wanted) || m.sessionId === wanted)
      ?? (/^#?\d+$/.test(wanted) ? own.find((m) => m.sessionId === this.assignmentOf(caller, Number(wanted.replace('#', '')))?.memberId) : undefined);
    if (!found) throw new CrewRefusal(`You have no member called ${wanted}. ${own.length ? `Yours are: ${own.map((m) => m.label).join(', ')}.` : 'You have started none.'}`);
    return found;
  }

  private assignmentOf(caller: string, id: number): AssignmentRow | null {
    return this.deps.db.select().from(crewAssignments).where(and(eq(crewAssignments.id, id), eq(crewAssignments.parentId, caller))).get() ?? null;
  }

  async assign(caller: string, input: AssignInput): Promise<{ assignment: CrewAssignment; member: string | null }> {
    const { leadId, crew } = this.requireCrew(caller);
    const planned = input.assignment === undefined ? null : this.assignmentOf(caller, input.assignment);
    if (input.assignment !== undefined && planned?.state !== 'planned') throw new CrewRefusal(`#${input.assignment} is not a planned assignment of yours.`);
    const existing = input.member ? this.childNamed(caller, input.member) : null;
    const wanted = input.role ?? planned?.role;
    const role = existing?.role ?? crew.roles.find((r) => wanted !== undefined && sameName(r.name, wanted));
    if (!role) throw new CrewRefusal(`Name one of the crew's roles: ${crew.roles.map((r) => r.name).join(', ')}.`);
    const title = (input.title || planned?.title || '').trim();
    const text = (input.text || planned?.text || '').trim();
    if (!title || !text) throw new CrewRefusal('An assignment needs a title and its text.');
    const place = existing?.place ?? input.place ?? planned?.place ?? role.place;
    const territory = this.territoryFor(role, place, input.territory ?? (planned?.territory.length ? planned.territory : role.territory));
    const after = input.after ?? planned?.after ?? [];
    const values = { leadId, parentId: caller, role: role.name, title, text, place, territory, after };
    const { db } = this.deps;

    if (input.planned) {
      const saved = db.insert(crewAssignments).values({ ...values, state: 'planned', createdAt: this.now() }).returning().get();
      this.touch(leadId);
      return { assignment: toAssignment(saved), member: null };
    }

    const parentRow = this.row(caller)!;
    const modes = this.deps.modesOf(parentRow.provider);
    const parentMode = parentRow.permission_mode ?? modes?.default ?? '';
    if (modes && !mayStartMembers(modes, this.row(leadId)?.permission_mode ?? '')) {
      throw new CrewRefusal('You are in plan mode: propose and plan, but nobody starts until the user switches your mode.');
    }
    const unfinished = after.filter((id) => this.assignments(leadId).find((a) => a.id === id)?.state !== 'done');
    if (unfinished.length > 0) throw new CrewRefusal(`It waits for ${unfinished.map((id) => `#${id}`).join(', ')}. Keep it planned until then.`);
    if (existing) {
      const busy = this.held(existing.sessionId);
      if (busy) throw new CrewRefusal(`${existing.label} still has #${busy.id} (${busy.title}). Wait for its report, or stop it first.`);
    }
    const memberId = existing?.sessionId ?? randomUUID();
    this.requireFree(leadId, { memberId, parentId: caller, place }, role, territory);
    if (!existing) this.requireRoom(leadId, crew, role);

    const label = existing?.label ?? this.freeLabel(leadId, role.name);
    const at = this.now();
    const open = { ...values, memberId, state: 'open' as const, openedAt: at, closedAt: null, report: null, unreported: 0 as const };
    const saved = db.transaction((tx) => {
      if (!existing) tx.insert(crewMembers).values({ sessionId: memberId, leadId, parentId: caller, role, label, place, createdAt: at }).run();
      else tx.update(crewMembers).set({ held: 0 }).where(eq(crewMembers.sessionId, memberId)).run();
      return planned
        ? tx.update(crewAssignments).set(open).where(eq(crewAssignments.id, planned.id)).returning().get()
        : tx.insert(crewAssignments).values({ ...open, createdAt: at }).returning().get();
    });
    this.leads = null;
    const part: CrewMessagePart = { sessionId: caller, role: this.labelOf(caller), kind: 'assignment', title, text };
    if (existing) {
      this.write({ leadId, from: caller, to: memberId, assignmentId: saved.id, part: { ...part, text: this.assignmentText(saved, false) } });
      this.touch(leadId);
      return { assignment: toAssignment(saved), member: label };
    }
    try {
      const cwd = this.deps.workingDirOf(parentRow);
      const from = this.deps.describe(caller);
      if (!from || !this.host) throw new Error('Orbital is not ready to start sessions');
      const model = role.model ?? parentRow.model ?? undefined;
      await this.host.launch({
        id: memberId, leadId, cwd, title: label, provider: parentRow.provider, claudeDirId: parentRow.claude_dir_id,
        prompt: this.assignmentText(saved, true),
        permissionMode: modes ? memberMode(modes, role, parentMode) : parentMode,
        ...(model ? { model } : {}),
        from: { ...from, crew: [part] },
        ...(place === 'own' ? { worktree: { base: this.branchOf(cwd), branch: `crew/${slug(label)}-${memberId.slice(0, 6)}` } } : {}),
      });
    } catch (err) {
      // Nothing started: the place in the crew and the paths are free again.
      db.transaction((tx) => {
        tx.delete(crewMembers).where(eq(crewMembers.sessionId, memberId)).run();
        if (planned) tx.update(crewAssignments).set({ state: 'planned', memberId: null, openedAt: null }).where(eq(crewAssignments.id, saved.id)).run();
        else tx.delete(crewAssignments).where(eq(crewAssignments.id, saved.id)).run();
      });
      this.leads = null;
      this.touch(leadId);
      throw new CrewRefusal(`${label} could not be started: ${err instanceof Error ? err.message : String(err)}`);
    }
    this.touch(leadId);
    return { assignment: toAssignment(saved), member: label };
  }

  private territoryFor(role: CrewRole, place: 'shared' | 'own', raw: string[]): string[] {
    if (role.access === 'read' || place === 'own') return [];
    const checked = normalTerritory(raw);
    if (!checked.ok) throw new CrewRefusal(`${checked.pattern} is not a path inside the worktree, relative to its root.`);
    if (checked.territory.length === 0) throw new CrewRefusal(`${role.name} writes in the shared worktree: say where, in territory, or give it its own worktree with place "own".`);
    return checked.territory;
  }

  /** The tree a session of the crew works in: the lead's, or that of the member above it that has its own. */
  private treeOf(leadId: string, of: { memberId: string; parentId: string; place: 'shared' | 'own' }): string {
    if (of.place === 'own') return of.memberId;
    const parent = this.member(of.parentId);
    return parent ? this.treeOf(leadId, { memberId: parent.sessionId, parentId: parent.parentId, place: parent.place }) : leadId;
  }

  private above(id: string): string[] {
    const parent = this.member(id)?.parentId;
    return parent ? [parent, ...this.above(parent)] : [];
  }

  /** Refuses a territory somebody else holds, or one that is not a part of the parent's. */
  private requireFree(leadId: string, of: { memberId: string; parentId: string; place: 'shared' | 'own' }, role: CrewRole, territory: string[]): void {
    if (role.access === 'read' || of.place === 'own') return;
    const parent = this.member(of.parentId);
    if (parent && parent.place !== 'own') {
      const allowed = this.held(parent.sessionId)?.territory ?? [];
      const outside = outsideOf(territory, allowed);
      if (outside !== null) throw new CrewRefusal(`${outside} is not in your own territory (${allowed.join(', ') || 'you have none'}).`);
    }
    const tree = this.treeOf(leadId, of);
    const line = [of.parentId, ...this.above(of.parentId)];
    for (const { member, assignment } of this.writers(leadId, tree)) {
      if (member.sessionId === of.memberId || line.includes(member.sessionId)) continue;
      const pair = overlapOf(territory, assignment.territory);
      if (pair) throw new CrewRefusal(`${pair[0]} may meet ${pair[1]}, which ${member.label} is working in (#${assignment.id}). Wait for it, narrow the paths, or use place "own".`);
    }
  }

  /** The members that hold paths in a tree, with what gives them those. */
  private writers(leadId: string, tree: string): { member: MemberRow; assignment: AssignmentRow }[] {
    return this.members(leadId).flatMap((member) => {
      if (member.place === 'own' || member.role.access === 'read' || this.treeOf(leadId, { memberId: member.sessionId, ...member }) !== tree) return [];
      const assignment = this.held(member.sessionId);
      return assignment ? [{ member, assignment }] : [];
    });
  }

  private requireRoom(leadId: string, crew: CrewRow, role: CrewRole): void {
    const standing = this.members(leadId).filter((m) => {
      const row = this.row(m.sessionId);
      return row !== null && this.deps.statusOf(row) !== 'ended';
    }).length;
    if (standing < crew.limit) return;
    throw new CrewRefusal(`All ${crew.limit} members the user approved are started. Give the work to one you have (member), or, as the lead, ask for more with crew_propose (for_role "${role.name}").`, 'crew_full');
  }

  private freeLabel(leadId: string, name: string): string {
    const taken = this.members(leadId).map((m) => m.label.toLowerCase());
    if (!taken.includes(name.toLowerCase())) return name;
    let n = 2;
    while (taken.includes(`${name} ${n}`.toLowerCase())) n += 1;
    return `${name} ${n}`;
  }

  private branchOf(cwd: string): string {
    const ref = this.deps.refOf(cwd);
    if (ref === null) throw new Error('a worktree of its own needs a git repository');
    return ref;
  }

  private assignmentText(a: AssignmentRow, first: boolean): string {
    const member = this.member(a.memberId!)!;
    const parent = this.labelOf(a.parentId);
    const { role } = member;
    const where = role.access === 'read'
      ? 'You only read: Orbital refuses your edits. Do not change files with commands either.'
      : a.place === 'own'
        ? 'You work in a worktree of your own, on your own branch. Commit there; your report should name the branch.'
        : `You share the worktree with others. You may write only here: ${a.territory.join(', ')}. Orbital refuses edits elsewhere; keep to it with commands too. Do not commit, switch branches or touch the index: ${a.parentId === a.leadId ? 'the lead' : parent} does that.`;
    return [
      first ? `You are ${member.label} in a crew: a group of sessions working on one task. ${parent === LEAD ? 'The lead' : parent} started you and is the only one you answer to; the user reads along but does not write to you.` : '',
      first && role.instructions ? `Your role:\n${role.instructions}` : '',
      `Assignment #${a.id}: ${a.title}\n\n${a.text}`,
      where,
      first
        ? `When you are finished, call crew_report with kind "done": what came of it in a few sentences, naming files instead of repeating them. When you need something decided, report a "question" and end your turn; the answer comes as a message. When you cannot go on, report "blocked". crew_status shows the board.${role.startsMembers ? ' You may split the work and hand parts to members of your own with crew_assign.' : ''}`
        : 'Report with crew_report as before.',
    ].filter(Boolean).join('\n\n');
  }

  // ---- What they tell each other ----------------------------------------

  /** An answer or a correction from the parent. */
  /** `answers`: the member had asked, or could not go on. */
  send(caller: string, to: string, text: string): { label: string; answers: boolean } {
    const { leadId } = this.requireCrew(caller);
    const child = this.childNamed(caller, to);
    const assignment = this.latest(child.sessionId);
    if (!assignment) throw new CrewRefusal(`${child.label} has no assignment. Give it one with crew_assign.`);
    if (!text.trim()) throw new CrewRefusal('Say something.');
    const answers = assignment.state === 'question' || assignment.state === 'blocked';
    if (!HELD_ASSIGNMENT.includes(assignment.state)) this.requireFree(leadId, { memberId: child.sessionId, ...child }, child.role, assignment.territory);
    this.deps.db.update(crewAssignments).set({ state: 'open', closedAt: null, unreported: 0 }).where(eq(crewAssignments.id, assignment.id)).run();
    this.setHeld(child.sessionId, false);
    this.write({
      leadId, from: caller, to: child.sessionId, assignmentId: assignment.id,
      part: { sessionId: caller, role: this.labelOf(caller), kind: answers ? 'answer' : 'note', title: assignment.title, text: text.trim() },
    });
    return { label: child.label, answers };
  }

  report(caller: string, kind: 'done' | 'question' | 'blocked', text: string): void {
    this.requireOn();
    const member = this.member(caller);
    if (!member) throw new CrewRefusal('You are not a member of a crew.');
    const assignment = this.held(caller);
    if (!assignment) throw new CrewRefusal('You have no open assignment.');
    if (kind === 'done') {
      const open = this.openUnder(caller);
      if (open.length > 0) throw new CrewRefusal(`Your own members are not finished: ${open.map((a) => `#${a.id} ${a.title}`).join(', ')}. End your turn; their reports come to you.`);
    }
    this.closeReport(member, assignment, kind, text.trim(), false);
  }

  private openUnder(id: string): AssignmentRow[] {
    return this.deps.db.select().from(crewAssignments).where(and(eq(crewAssignments.parentId, id), inArray(crewAssignments.state, [...HELD_ASSIGNMENT]))).all();
  }

  private closeReport(member: MemberRow, assignment: AssignmentRow, kind: 'done' | 'question' | 'blocked', said: string, unreported: boolean): void {
    // The parent finds the work by where it is, which the member may not have said.
    const own = member.place === 'own' && kind === 'done' ? this.placeText(member.sessionId) : '';
    const report = [said, own].filter(Boolean).join('\n\n');
    this.deps.db.update(crewAssignments)
      .set({ state: kind, report, unreported: unreported ? 1 : 0, closedAt: kind === 'done' ? this.now() : null })
      .where(eq(crewAssignments.id, assignment.id)).run();
    this.write({
      leadId: member.leadId, from: member.sessionId, to: member.parentId, assignmentId: assignment.id,
      part: {
        sessionId: member.sessionId, role: member.label, kind: kind === 'done' ? 'result' : kind, title: assignment.title, text: report,
        ...(unreported ? { unreported: true } : {}),
      },
    });
  }

  private placeText(memberId: string): string {
    const row = this.row(memberId);
    if (!row) return '';
    const branch = resolveGitDirs(row.cwd);
    return branch ? `Its worktree: ${branch.root}` : '';
  }

  private write(message: { leadId: string; from: string; to: string; assignmentId?: number; quiet?: boolean; part: CrewMessagePart }): void {
    const { leadId, from, to, part, assignmentId, quiet } = message;
    this.deps.db.insert(crewMessages).values({ leadId, fromId: from, toId: to, part, assignmentId: assignmentId ?? null, quiet: quiet ? 1 : 0, at: this.now() }).run();
    this.touch(leadId);
    this.settle(to);
  }

  private waitingFor(id: string): (typeof crewMessages.$inferSelect)[] {
    return this.deps.db.select().from(crewMessages).where(and(eq(crewMessages.toId, id), isNull(crewMessages.deliveredAt))).orderBy(asc(crewMessages.id)).all();
  }

  // ---- Turns ------------------------------------------------------------

  /** What a session said last: a member's stands in for a report it did not make, a lead's is shown with its crew. */
  feed(sessionId: string, messages: ChatMessage[]): void {
    const said = messages.filter((m) => m.role === 'assistant' && m.text?.trim()).at(-1)?.text?.trim();
    if (said === undefined) return;
    if (this.leadOf(sessionId) !== null) this.lastText.set(sessionId, said);
    else if (this.crew(sessionId)) this.leadSaid.set(sessionId, said.split('\n')[0].slice(0, SAID_CHARS));
  }

  /** Something a session was busy with is over: a turn, a decision, a limit, a setup. */
  settled(sessionId: string, turnEnded = false): void {
    if (turnEnded && this.leadOf(sessionId) !== null) this.turned.add(sessionId);
    if (!this.isEnabled() || (this.leadOf(sessionId) === null && this.waitingFor(sessionId).length === 0)) return;
    this.settle(sessionId);
  }

  private settle(sessionId: string): void {
    clearTimeout(this.settling.get(sessionId));
    const timer = setTimeout(() => {
      this.settling.delete(sessionId);
      void this.next(sessionId).catch((err: unknown) => this.deps.failed(sessionId, 'handing a crew\'s messages on', err));
    }, SETTLE_MS);
    timer.unref?.();
    this.settling.set(sessionId, timer);
  }

  /** The session's turn may be over: what it did not report is taken for it, and what waits for it is delivered. */
  async next(sessionId: string): Promise<void> {
    if (!this.isEnabled() || !this.host || this.delivering.has(sessionId)) return;
    const row = this.row(sessionId);
    if (!row || this.deps.statusOf(row) === 'ended') return;
    if (this.deps.runner.pendingDecision(sessionId) || this.deps.setupOf(sessionId) !== null || this.deps.isLimitWaiting(sessionId)) return;
    const leadId = this.rootLead(sessionId);
    const crew = this.crew(leadId);
    const working = this.deps.statusOf(row) === 'working';
    const member = this.member(sessionId);
    if (member && !working && !crew?.paused) this.reportFor(member);
    if (crew?.paused) return;
    const waiting = this.waitingFor(sessionId);
    if (waiting.every((m) => m.quiet === 1)) return;
    if (member ? member.held === 1 : crew?.held === 1) return;
    // Words from above go into a running turn, as the user's do; reports wait for its end.
    const fromBelow = waiting.some((m) => m.fromId !== m.toId && m.fromId !== member?.parentId);
    if (working && (fromBelow || !member)) return;
    if (crew && !member && fromBelow) {
      if (crew.rounds >= CREW_ROUNDS_CAP) {
        await this.pause(leadId, 'rounds');
        return;
      }
      this.deps.db.update(crews).set({ rounds: crew.rounds + 1 }).where(eq(crews.leadId, leadId)).run();
    }
    await this.deliver(sessionId, waiting);
  }

  private async deliver(sessionId: string, waiting: (typeof crewMessages.$inferSelect)[]): Promise<void> {
    const ids = waiting.map((m) => m.id);
    const mark = (at: number | null) => this.deps.db.update(crewMessages).set({ deliveredAt: at }).where(inArray(crewMessages.id, ids)).run();
    const sender = this.deps.describe(waiting[0].fromId);
    if (!sender) return;
    this.delivering.add(sessionId);
    // Marked first: a message that arrives twice is worse than one the board still shows.
    mark(this.now());
    let sent = false;
    try {
      sent = await this.host!.deliver(sessionId, waiting.map((m) => messageText(m.part, m.assignmentId)).join('\n\n---\n\n'), { ...sender, crew: waiting.map((m) => m.part) });
    } finally {
      this.delivering.delete(sessionId);
      if (!sent) mark(null);
      this.touch(this.rootLead(sessionId));
    }
  }

  /** The end of what a member said, where its turn ended and it reported nothing. */
  private reportFor(member: MemberRow): void {
    const assignment = this.held(member.sessionId);
    if (assignment?.state !== 'open' || member.held === 1) return;
    if (this.waitingFor(member.sessionId).length > 0 || this.openUnder(member.sessionId).length > 0) return;
    if (this.deps.hasBackgroundWork(member.sessionId)) return;
    if (!this.turned.delete(member.sessionId)) return;
    const said = this.lastText.get(member.sessionId) ?? 'It said nothing.';
    this.lastText.delete(member.sessionId);
    this.closeReport(member, assignment, 'done', said.length > UNREPORTED_CHARS ? `…${said.slice(-UNREPORTED_CHARS)}` : said, true);
  }

  // ---- The user's hand on it --------------------------------------------

  /** The user wrote to the lead, or answered it: the count of rounds starts over. */
  userActed(leadId: string): void {
    const crew = this.crew(leadId);
    if (!crew) return;
    if (crew.endedWith) this.reopenMembers(crew);
    const resumed = crew.paused === 'rounds';
    this.deps.db.update(crews).set({ rounds: 0, held: 0, ...(resumed ? { paused: null, pausedWorking: [] } : {}) }).where(eq(crews.leadId, leadId)).run();
    if (resumed) this.goOn(crew);
    else this.settle(leadId);
    this.touch(leadId);
  }

  /** The user stopped the lead's turn: what the members send waits for them. */
  leadStopped(leadId: string): void {
    this.setHeld(leadId, true);
  }

  private setHeld(id: string, held: boolean): void {
    const value = held ? 1 : 0;
    this.deps.db.update(crews).set({ held: value }).where(eq(crews.leadId, id)).run();
    this.deps.db.update(crewMembers).set({ held: value }).where(eq(crewMembers.sessionId, id)).run();
  }

  /** The members under a session that are at work: whom its Stop asks about. */
  workingUnder(id: string): MemberRow[] {
    const all = this.members(this.rootLead(id)).map((m) => ({ ...m, session: { id: m.sessionId } }));
    return membersUnder(all, id).filter((m) => {
      const row = this.row(m.sessionId);
      return row !== null && (this.deps.statusOf(row) === 'working' || this.deps.setupOf(m.sessionId) === 'running');
    });
  }

  /** Stops every member at work under a session, by the user. */
  async stopUnder(id: string): Promise<void> {
    for (const m of this.workingUnder(id)) await this.stopMember(m, { tell: false });
    this.touch(this.rootLead(id));
  }

  /** The user's Stop on one member. Answers which members under it still work. */
  async userStopped(leadId: string, memberId: string): Promise<string[]> {
    const member = this.memberIn(leadId, memberId);
    await this.stopMember(member, { tell: true });
    return this.workingUnder(memberId).map((m) => m.label);
  }

  private memberIn(leadId: string, memberId: string): MemberRow {
    this.requireOn();
    const member = this.member(memberId);
    if (member?.leadId !== leadId) throw new CrewRefusal('There is no such member.', 'not_found');
    return member;
  }

  private async stopMember(member: MemberRow, { tell }: { tell: boolean }): Promise<void> {
    const assignment = this.held(member.sessionId);
    // Before the interrupt: the end of the turn it causes is no report.
    this.setHeld(member.sessionId, true);
    this.lastText.delete(member.sessionId);
    if (assignment) {
      this.deps.db.update(crewAssignments).set({ state: 'stopped', closedAt: this.now() }).where(eq(crewAssignments.id, assignment.id)).run();
    }
    if (!this.host?.discard(member.sessionId)) await this.deps.runner.interrupt(member.sessionId);
    else {
      this.deps.db.delete(crewMembers).where(eq(crewMembers.sessionId, member.sessionId)).run();
      this.leads = null;
    }
    if (assignment) {
      this.write({
        leadId: member.leadId, from: member.sessionId, to: member.parentId, assignmentId: assignment.id, quiet: !tell,
        part: { sessionId: member.sessionId, role: member.label, kind: 'stopped', title: assignment.title, text: `The user stopped ${member.label}. Do not hand the work out again unless they ask for it.` },
      });
    }
    this.touch(member.leadId);
  }

  /** The parent stops one of its own. */
  async stopChild(caller: string, name: string): Promise<string> {
    this.requireCrew(caller);
    const child = this.childNamed(caller, name);
    for (const m of [child, ...this.workingUnder(child.sessionId)]) {
      const assignment = this.held(m.sessionId);
      this.setHeld(m.sessionId, true);
      this.lastText.delete(m.sessionId);
      if (assignment) this.deps.db.update(crewAssignments).set({ state: 'stopped', closedAt: this.now() }).where(eq(crewAssignments.id, assignment.id)).run();
      if (this.host?.discard(m.sessionId)) {
        this.deps.db.delete(crewMembers).where(eq(crewMembers.sessionId, m.sessionId)).run();
        this.leads = null;
      } else await this.deps.runner.interrupt(m.sessionId);
    }
    this.touch(child.leadId);
    return child.label;
  }

  /** The worktree of a member could not be made: it never started, and its parent decides what now. */
  setupFailed(sessionId: string, message: string | null): void {
    const member = this.isEnabled() ? this.member(sessionId) : null;
    const assignment = member && this.held(sessionId);
    if (!member || assignment?.state !== 'open') return;
    this.closeReport(member, assignment, 'blocked', `Its worktree could not be made: ${message ?? 'git refused'}. ${member.label} never started. Take it back with crew_stop.`, false);
  }

  /** The user lets a stopped member go on with what it had. */
  continueMember(leadId: string, memberId: string): void {
    const member = this.memberIn(leadId, memberId);
    const assignment = this.latest(memberId);
    if (!assignment) throw new CrewRefusal('It has no assignment.', 'no_assignment');
    if (!HELD_ASSIGNMENT.includes(assignment.state)) {
      this.requireFree(leadId, { memberId, ...member }, member.role, assignment.territory);
      this.deps.db.update(crewAssignments).set({ state: 'open', closedAt: null, unreported: 0 }).where(eq(crewAssignments.id, assignment.id)).run();
    }
    this.setHeld(memberId, false);
    this.write({ leadId, from: member.parentId, to: memberId, assignmentId: assignment.id, part: goOnPart(member.parentId, assignment.title) });
    this.write({
      leadId, from: memberId, to: member.parentId, assignmentId: assignment.id, quiet: true,
      part: { sessionId: memberId, role: member.label, kind: 'note', title: assignment.title, text: `The user let ${member.label} go on.` },
    });
  }

  /** Stops everybody at work and hands nothing on until Continue. */
  async pause(leadId: string, why: CrewPause): Promise<void> {
    this.requireOn();
    const crew = this.crew(leadId);
    if (!crew || crew.paused) return;
    const lead = this.row(leadId);
    const working = [
      ...(lead && this.deps.statusOf(lead) === 'working' ? [leadId] : []), ...this.workingUnder(leadId).map((m) => m.sessionId),
    ];
    this.deps.db.update(crews).set({ paused: why, pausedWorking: working }).where(eq(crews.leadId, leadId)).run();
    this.touch(leadId);
    // What is still being set up starts later and is let finish: it was handed out before.
    await Promise.all(working.filter((id) => this.deps.setupOf(id) === null).map((id) => this.deps.runner.interrupt(id)));
  }

  resume(leadId: string): void {
    this.requireOn();
    const crew = this.crew(leadId);
    if (!crew?.paused) return;
    this.deps.db.update(crews).set({ paused: null, pausedWorking: [], rounds: 0, held: 0 }).where(eq(crews.leadId, leadId)).run();
    this.goOn(crew);
    this.touch(leadId);
  }

  private goOn(crew: CrewRow): void {
    const { leadId } = crew;
    for (const id of crew.pausedWorking) {
      const from = this.member(id)?.parentId ?? leadId;
      this.write({ leadId, from, to: id, part: goOnPart(from, this.latest(id)?.title ?? '') });
    }
    for (const id of [leadId, ...this.members(leadId).map((m) => m.sessionId)]) this.settle(id);
  }

  /** The lead's mode changed: nobody under it may do more, and those it held back may do what their role says. */
  async modeChanged(id: string): Promise<void> {
    if (!this.isEnabled()) return;
    const parent = this.row(id);
    const modes = parent && this.deps.modesOf(parent.provider);
    if (!parent || !modes) return;
    for (const child of this.members(this.rootLead(id)).filter((m) => m.parentId === id)) {
      const row = this.row(child.sessionId);
      const mode = memberMode(modes, child.role, parent.permission_mode ?? modes.default);
      if (!row || row.permission_mode === mode) continue;
      this.deps.db.update(sessions).set({ permissionMode: mode }).where(eq(sessions.id, child.sessionId)).run();
      if (this.deps.runner.status(child.sessionId)) await this.deps.runner.setPermissionMode(child.sessionId, mode);
      await this.modeChanged(child.sessionId);
    }
  }

  // ---- The end and the start --------------------------------------------

  /** The lead ended, and with it everybody. */
  async leadEnded(leadId: string): Promise<void> {
    const crew = this.isEnabled() ? this.crew(leadId) : null;
    if (!crew || !this.host) return;
    const standing = this.members(leadId).flatMap((m) => {
      const row = this.row(m.sessionId);
      const status = row && this.deps.statusOf(row);
      return status && status !== 'ended' ? [{ id: m.sessionId, cutOff: status === 'working' }] : [];
    });
    this.deps.db.update(crews).set({ endedWith: standing }).where(eq(crews.leadId, leadId)).run();
    await Promise.all(standing.map(({ id }) => this.host!.end(id).catch((err: unknown) => this.deps.failed(id, 'ending a crew', err))));
    this.leads = null;
  }

  leadReopened(leadId: string): void {
    const crew = this.isEnabled() ? this.crew(leadId) : null;
    if (crew?.endedWith) this.reopenMembers(crew);
  }

  private reopenMembers(crew: CrewRow): void {
    this.deps.db.update(crews).set({ endedWith: null }).where(eq(crews.leadId, crew.leadId)).run();
    for (const { id, cutOff } of crew.endedWith ?? []) if (this.row(id)) this.host?.reopen(id, cutOff);
    this.touch(crew.leadId);
  }

  /** At boot: the parents of members a restart cut off learn of it with their next message. */
  recover(cutOffAt: number): void {
    for (const member of this.deps.db.select().from(crewMembers).all()) {
      const row = this.row(member.sessionId);
      const assignment = row?.interrupted_at === cutOffAt ? this.held(member.sessionId) : null;
      if (!assignment) continue;
      this.deps.db.insert(crewMessages).values({
        leadId: member.leadId, fromId: member.sessionId, toId: member.parentId, assignmentId: assignment.id, quiet: 1, at: this.now(),
        part: {
          sessionId: member.sessionId, role: member.label, kind: 'note', title: assignment.title,
          text: `A restart of Orbital cut ${member.label} off in the middle of its turn. Send it on with crew_send.`,
        },
      }).run();
    }
  }

  // ---- What it may write ------------------------------------------------

  /** Refuses an edit of a file, or null. Asked for a member and for a lead whose members hold paths. */
  refuseEdit(sessionId: string, file: string): string | null {
    if (!this.isEnabled()) return null;
    const member = this.member(sessionId);
    const leadId = member?.leadId ?? sessionId;
    if (!member && !this.crew(leadId)) return null;
    const row = this.row(sessionId);
    if (!row) return null;
    const cwd = this.deps.workingDirOf(row);
    const root = resolveGitDirs(cwd)?.root ?? cwd;
    if (member) {
      if (member.role.access === 'read') return mayWrite(file, cwd, root, []) ? null : 'Your role only reads. Report what should change instead of changing it.';
      const territory = member.place === 'own' ? null : this.held(sessionId)?.territory ?? [];
      if (!mayWrite(file, cwd, root, territory)) {
        return territory === null
          ? `You may write only in your own worktree, ${root}.`
          : `${file} is outside your territory (${territory.join(', ') || 'you have no open assignment'}). Ask for it with crew_report if you need it.`;
      }
    }
    const tree = member ? this.treeOf(leadId, { memberId: sessionId, ...member }) : leadId;
    const line = this.above(sessionId);
    const holder = this.writers(leadId, tree).find(({ member: m, assignment }) =>
      m.sessionId !== sessionId && !line.includes(m.sessionId) && assignment.territory.length > 0 && isIn(file, cwd, root, assignment.territory));
    return holder ? `${holder.member.label} is working there (#${holder.assignment.id} ${holder.assignment.title}). Wait for its report, or stop it first.` : null;
  }

  /** The session's agent starts, with the crew's tools or without them. */
  startedWithTools(sessionId: string, has: boolean): void {
    if (has) this.equipped.add(sessionId);
    else this.equipped.delete(sessionId);
  }

  isEquipped(sessionId: string): boolean {
    return this.equipped.has(sessionId);
  }

  /** The board and the crew in words, as every session of it may read them. */
  status(caller: string): string {
    this.requireOn();
    const leadId = this.rootLead(caller);
    const crew = this.crew(leadId);
    const proposal = this.pendingProposals(leadId).length > 0 ? 'A proposal waits for the user\'s answer.' : '';
    if (!crew) return proposal || 'There is no crew. Propose one with crew_propose.';
    const view = this.view(leadId, (row) => ({ id: row.id }));
    return [
      `${rolesText(crew.roles)}\n${view.members.filter((m) => m.state !== 'ended').length} of at most ${crew.limit} members started.${crew.paused ? ' The crew is paused.' : ''}`,
      proposal,
      view.members.length === 0 ? 'Nobody has been started.' : `Members:\n${view.members.map((m) =>
        `- ${m.path.join(' › ')}: ${m.state}${m.assignmentId === null ? '' : `, #${m.assignmentId}`}${m.parentId === caller ? ', yours' : ''}${m.session.id === caller ? ', you' : ''}`).join('\n')}`,
      view.assignments.length === 0 ? '' : `Board:\n${view.assignments.map((a) => {
        const who = view.members.find((m) => m.session.id === a.memberId)?.label ?? a.role;
        const where = a.place === 'own' ? 'its own worktree' : a.territory.join(', ');
        return `- #${a.id} ${a.state} · ${who} · ${a.title}${where ? ` · ${where}` : ''}${a.after.length ? ` · after ${a.after.map((n) => `#${n}`).join(', ')}` : ''}${a.report ? `\n  ${oneLine(a.report, 200)}` : ''}`;
      }).join('\n')}`,
    ].filter(Boolean).join('\n\n');
  }
}

function costOfRow(stats: typeof sessionStats.$inferSelect, model: string | null, provider: string): number {
  const { main, subagents } = sessionCost(stats, model ?? '', provider, stats.takenCost);
  return main.total + subagents;
}

const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
const slug = (name: string): string => name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'member';
const oneLine = (text: string, max: number): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/** Whether the file is one of the tree's that a territory covers; one outside the tree is nobody's. */
function isIn(file: string, cwd: string, root: string, territory: string[]): boolean {
  return mayWrite(file, cwd, root, territory) && !mayWrite(file, cwd, root, []);
}

const goOnPart = (from: string, title: string): CrewMessagePart =>
  ({ sessionId: from, role: ORBITAL, kind: 'note', title, text: 'The user lets you go on. Continue where you stopped.' });

function rolesText(roles: CrewRole[]): string {
  return `Roles:\n${roles.map((r) => {
    const where = r.access === 'read' ? 'only reads' : r.place === 'own' ? 'writes in its own worktree' : `writes in ${r.territory.join(', ') || 'the paths you name'}`;
    return `- ${r.name} (${where}${r.startsMembers ? ', may start its own members' : ''})${r.instructions ? `: ${oneLine(r.instructions, 160)}` : ''}`;
  }).join('\n')}`;
}

/** A message as the agent reads it. */
function messageText(part: CrewMessagePart, assignmentId: number | null): string {
  const about = assignmentId === null ? part.title : `#${assignmentId} ${part.title}`;
  const head: Record<CrewMessagePart['kind'], string> = {
    assignment: `New assignment from ${part.role}`, answer: `${part.role}: ${about}`, note: `${part.role}: ${about}`,
    question: `${part.role} asks about ${about}`, result: `${part.role} finished ${about}`,
    blocked: `${part.role} cannot go on with ${about}`, stopped: `${part.role} was stopped: ${about}`,
  };
  return `[Crew] ${head[part.kind]}${part.unreported ? ' and sent no report. The end of its last message:' : ''}\n\n${part.text}`;
}

function toAssignment(row: AssignmentRow): CrewAssignment {
  const { leadId: _lead, unreported, ...rest } = row;
  return { ...rest, unreported: unreported === 1 };
}

function toProposal(row: ProposalRow): CrewProposal {
  const { leadId: _lead, ...rest } = row;
  return rest;
}

