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

import { memberCap } from '@orbital/shared/autoCompact';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import {
  CREW_ENABLED_KEY, CREW_ORBITAL, CREW_ROUNDS_CAP, CREW_TEXT_MAX, HELD_ASSIGNMENT, crewMemberState, crewStatus, membersUnder,
  type CrewAssignment, type CrewMessagePart, type CrewPause, type CrewProposal, type CrewRole, type CrewSetup, type CrewSummary, type CrewTemplateBody, type CrewUsage, type CrewView,
} from '@orbital/shared/crew';
import type { SenderSession } from '@orbital/shared/sessionMessages';
import { startedTurn, type DeliveryOutcome } from '../api/delivery.js';
import type { OrbitalDb } from '../db/database.js';
import {
  crewAssignments, crewMembers, crewMessages, crewProposals, crews, sessionColumns, sessions, sessionStats,
} from '../db/schema.js';
import { resolveGitDirs } from '../git/gitState.js';
import { cut } from '../harness/drafter.js';
import type { ApiSession } from '../api/shape.js';
import type { DriverModes } from '../providers/modes.js';
import { sessionCost, type SessionCost } from '../stats/pricing.js';
import type { ChatMessage, SessionRow, SessionStatus } from '../types.js';
import { mayStartMembers, memberMode, memberModeAcross } from './rights.js';
import { checkLimit, checkMemberWindow, checkRoles, type CrewTemplates } from './templates.js';
import { fenceOf, mayWrite, normalTerritory, outsideOf, overlapOf } from './territory.js';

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
  /** The profile of the one that starts it; on another provider, that one's own is found from it. */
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
  deliver(sessionId: string, text: string, from: SenderSession): Promise<DeliveryOutcome>;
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
    /** Ends the session's process, if it has one. Its next turn starts another. */
    stop(id: string): Promise<void>;
    setPermissionMode(id: string, mode: string): Promise<void>;
  };
  statusOf: (row: SessionRow) => SessionStatus;
  /** Whether it asks the user for something itself: a decision, a gate, a lost login. */
  asks: (row: SessionRow) => boolean;
  describe: (sessionId: string) => SenderSession | null;
  workingDirOf: (row: SessionRow) => string;
  modesOf: (provider: string) => DriverModes | null;
  supports: (provider: string) => boolean;
  /** The agents a member can run on, as far as is known without asking them. */
  agents: () => { id: string; name: string }[];
  /** Why no member can run on a provider, in words; null when one can, as far as is known without asking it. */
  cannotJoin: (provider: string) => string | null;
  nameOf: (provider: string) => string;
  /** Whether what a member may write holds from the start of its process to its end (`ProviderDriver.fencesAtStart`). */
  fencesAtStart: (provider: string) => boolean;
  /** Whether Orbital sends it on by itself, once a limit is reset or its login is back. */
  waitsToGoOn: (sessionId: string) => boolean;
  /** Takes that back. */
  dropWait: (sessionId: string) => void;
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

interface OutgoingMessage {
  leadId: string;
  from: string;
  to: string;
  assignmentId?: number;
  /** Goes out only with another. */
  quiet?: boolean;
  part: CrewMessagePart;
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
const MINOR_PUBLISH_MS = 2000;
/** How much of a member's last words stands in for a report. */
const UNREPORTED_CHARS = 1500;

const PROPOSE_FIRST = 'The user wants this work done by a crew that you lead. Look at the task first, then propose the crew with crew_propose: the roles it needs and the most members it may have. Nobody starts before the user approves it.';

const LEAD = 'Lead';
/** Who Orbital's own words to a session come from. */
const ORBITAL = CREW_ORBITAL;

/** What the user changed of a crew, in a line: `+ Tester · at most 5`. */
function changeBrief(was: CrewSetup, next: CrewSetup): string {
  const had = new Map(was.roles.map((r) => [r.id, r]));
  const stay = new Set(next.roles.map((r) => r.id));
  return [
    ...next.roles.filter((r) => !had.has(r.id)).map((r) => `+ ${r.name}`),
    ...was.roles.filter((r) => !stay.has(r.id)).map((r) => `− ${r.name}`),
    ...next.roles.filter((r) => had.has(r.id) && !isDeepStrictEqual(r, had.get(r.id))).map((r) => `${r.name} changed`),
    next.limit === was.limit ? '' : `at most ${next.limit}`,
    next.leadInstructions === was.leadInstructions ? '' : 'new instructions for the lead',
  ].filter(Boolean).join(' · ');
}

/** What a card shows of what the lead said. */
const SAID_CHARS = 200;

export class CrewService {
  private host: CrewHost | null = null;
  private readonly lastText = new Map<string, string>();
  private readonly leadSaid = new Map<string, string>();
  /** Members whose turn ended since they were last looked at. */
  private readonly turned = new Set<string>();
  /** Members whose process ended with their assignment open. */
  private readonly died = new Set<string>();
  /** Members whose process can still write where their last assignment let it, and where: nobody else gets those paths before it is gone. */
  private readonly closing = new Map<string, string[]>();
  /** Those whose process Orbital ends by itself now. */
  private readonly stopping = new Set<string>();
  /** Members the user let go, and with them whoever they were just starting. */
  private readonly leaving = new Set<string>();
  /** Sessions whose agent was started with other tools than it should have now, and works. */
  private readonly outfitted = new Set<string>();
  private readonly settling = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly publishing = new Map<string, { timer: ReturnType<typeof setTimeout>; due: number }>();
  private readonly delivering = new Set<string>();
  private readonly revs = new Map<string, number>();
  /** What the clients last heard of a member, but for what it is busy with. */
  private readonly told = new Map<string, string>();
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
    for (const timer of [...this.settling.values(), ...[...this.publishing.values()].map((p) => p.timer)]) clearTimeout(timer);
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

  /** What a `status` frame says of a session: a lead's own state rides along with its crew's. */
  statusFrame(row: SessionRow | undefined, own: SessionStatus): { status: SessionStatus; leadStatus?: SessionStatus } {
    const summary = row && this.summaryOf(row);
    return summary ? { status: crewStatus(own, this.deps.asks(row), summary), leadStatus: own } : { status: own };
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
        ...addedCost(sum, sessionCost(stats, model ?? '', provider, stats.takenCost)),
      }), { ms: 0, cost: 0 });
  }

  private rev(leadId: string): number {
    const known = this.revs.get(leadId);
    if (known !== undefined) return known;
    // From the clock, so that a restart does not start below what a client has seen.
    this.revs.set(leadId, this.now());
    return this.revs.get(leadId)!;
  }

  /**
   * Something about the crew changed: its lead is told of again, soon.
   * `minor`: only what a member is busy with, which every client pays for
   * with a read of the whole crew, so it is told of less often.
   */
  touch(leadId: string, minor = false): void {
    const due = this.now() + (minor ? MINOR_PUBLISH_MS : PUBLISH_MS);
    const waiting = this.publishing.get(leadId);
    if (waiting && waiting.due <= due) return;
    clearTimeout(waiting?.timer);
    const timer = setTimeout(() => {
      this.publishing.delete(leadId);
      this.revs.set(leadId, this.rev(leadId) + 1);
      this.deps.publish(leadId);
    }, due - this.now());
    timer.unref?.();
    this.publishing.set(leadId, { timer, due });
  }

  /** A frame about a member went out. One that says nothing new but what it is busy with is `minor`. */
  memberTold(leadId: string, memberId: string, payload: Record<string, unknown>): void {
    const session = payload.session as Partial<ApiSession> | undefined;
    if (!session) {
      this.touch(leadId);
      return;
    }
    const { status, title, permissionMode, model, resolvedModel, pendingDecision, interruptedAt, setup, subagents, limitWait, loginWait } = session;
    const told = JSON.stringify([
      status, title, permissionMode, model, resolvedModel, pendingDecision?.id, interruptedAt, setup?.phase, limitWait, loginWait, subagents?.map((s) => [s.id, s.state]),
    ]);
    this.touch(leadId, this.told.get(memberId) === told);
    this.told.set(memberId, told);
  }

  /** Sessions were deleted, and members may be among them. */
  forgetDeleted(): void {
    this.leads = null;
  }

  /** The switch was turned: members come out of their crews, or go back into them. */
  switched(): { members: string[]; leads: string[] } {
    this.leads = null;
    return { members: this.memberIds(), leads: this.leadIds() };
  }

  private leadIds(): string[] {
    return this.deps.db.select({ id: crews.leadId }).from(crews).all().map((c) => c.id);
  }

  /**
   * After the switch was turned, either way: members stop, since what they
   * may do is no longer what they were started with, and every agent starts
   * anew with its next turn. Back on, parents learn who was cut off.
   */
  async refit(): Promise<void> {
    await Promise.all(this.memberIds().filter((id) => this.row(id) && this.deps.setupOf(id) === null).map(async (id) => {
      await this.halt(id);
      this.outfitted.add(id);
      await this.stopOutfitted(id);
      this.turned.delete(id);
    }));
    for (const id of this.leadIds()) {
      this.outfitted.add(id);
      await this.stopOutfitted(id);
    }
    if (this.isEnabled()) this.tellOfCutOff();
  }

  /** Ends the process of a session that was started with the wrong tools, unless that would cut a turn off. */
  private async stopOutfitted(id: string): Promise<void> {
    if (this.deps.runner.status(id) === 'working' || this.deps.runner.pendingDecision(id)) return;
    this.stopping.add(id);
    try {
      if (this.deps.runner.status(id) !== undefined) await this.deps.runner.stop(id);
      // Not where it failed: the process may live, and what it was started with.
      this.outfitted.delete(id);
      this.closing.delete(id);
    } finally {
      this.stopping.delete(id);
    }
  }

  // ---- Making one -------------------------------------------------------

  /** The crew a template makes. Picking it was the approval. */
  create(leadId: string, template: CrewTemplateBody): void {
    const from = { templateName: template.name, leadInstructions: template.leadInstructions, roles: template.roles, limit: template.limit, ...(template.memberWindow ? { memberWindow: template.memberWindow } : {}) };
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
    for (const { provider } of roles.value) {
      const refusal = provider && this.deps.cannotJoin(provider);
      if (refusal) throw new CrewRefusal(refusal);
    }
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
    if (answer.approve) this.requireAble(leadId);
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
        const saved = this.deps.templates.create({ ...(answer.saveAs), leadInstructions: crew?.leadInstructions ?? '', limit, roles: all, ...(crew ? { memberWindow: crew.memberWindow } : {}) });
        if (!saved.ok) throw new CrewRefusal(saved.error, 'invalid_template');
        savedAs = saved.value.name;
      }
    }
    const { db } = this.deps;
    db.transaction((tx) => {
      tx.update(crewProposals).set({ state: answer.approve ? 'approved' : 'refused', roles, limit, savedAs, answeredAt: this.now() }).where(eq(crewProposals.id, proposalId)).run();
      if (!answer.approve) return;
      // The user may have changed the crew since it was proposed: what they have by now is neither doubled nor taken back.
      if (crew) tx.update(crews).set({ roles: [...crew.roles, ...roles.filter((r) => !crew.roles.some((had) => sameName(had.name, r.name)))], limit: answer.limit === undefined ? Math.max(limit, crew.limit) : limit }).where(eq(crews.leadId, leadId)).run();
      else tx.insert(crews).values({ leadId, templateName: savedAs, roles, limit, createdAt: this.now() }).run();
    });
    this.userActed(leadId);
    const now = this.crew(leadId);
    this.write({
      leadId, from: leadId, to: leadId,
      part: {
        sessionId: leadId, role: ORBITAL, kind: 'answer', title: answer.approve ? 'Crew approved' : 'Crew refused',
        text: answer.approve
          ? `The user approved it. ${this.rolesText(leadId, now?.roles ?? roles)}\nAt most ${limit} members, on all levels together. Hand out the first assignments with crew_assign.`
          : crew ? 'The user refused. The crew stays as it is.' : 'The user refused. Do the work alone.',
      },
    });
  }

  /** What the user may change of a crew that runs. Null for a session without one. */
  setup(leadId: string): CrewSetup | null {
    this.requireOn();
    const crew = this.crew(leadId);
    if (!crew) return null;
    const { roles, limit, leadInstructions, memberWindow } = crew;
    return { roles, limit, leadInstructions, memberWindow, version: createHash('sha256').update(JSON.stringify([roles, limit, leadInstructions, memberWindow])).digest('hex').slice(0, 16) };
  }

  /**
   * The user changes a crew that runs. A role that keeps its id reaches its
   * members too: what they may do at once, what they are told with their next
   * message. Where they work and on which model stays as they were started.
   * A role taken out starts nobody any more; its members keep it.
   */
  async change(leadId: string, raw: { roles?: unknown; limit?: unknown; leadInstructions?: unknown; memberWindow?: unknown; version?: unknown }): Promise<void> {
    this.requireOn();
    this.requireAble(leadId);
    const crew = this.crew(leadId);
    if (!crew) throw new CrewRefusal('This session leads no crew.', 'not_found');
    const was = this.setup(leadId)!;
    if (raw.version !== undefined && raw.version !== was.version) throw new CrewRefusal('The crew was changed meanwhile. Open it again to see how it is now.', 'crew_changed');
    const roles = checkRoles(raw.roles ?? crew.roles);
    if (!roles.ok) throw new CrewRefusal(roles.error, 'invalid_roles');
    if (new Set(roles.value.map((r) => r.id)).size < roles.value.length) throw new CrewRefusal('two roles have the same id', 'invalid_roles');
    const limit = checkLimit(raw.limit ?? crew.limit);
    if (!limit.ok) throw new CrewRefusal(limit.error, 'invalid_limit');
    const leadInstructions = raw.leadInstructions ?? crew.leadInstructions;
    if (typeof leadInstructions !== 'string' || leadInstructions.length > CREW_TEXT_MAX) throw new CrewRefusal('the lead\'s instructions are not valid', 'invalid_roles');
    const window = checkMemberWindow(raw.memberWindow);
    if (!window.ok) throw new CrewRefusal(window.error, 'invalid_limit');
    const memberWindow = window.value ?? crew.memberWindow;
    const next = { roles: roles.value, limit: limit.value, leadInstructions: leadInstructions.trim(), memberWindow };
    const { version: _version, ...before } = was;
    if (isDeepStrictEqual(next, before)) return;
    // Only when they sum up: nothing the lead has to know, and no turn of its is worth it.
    // What each compacts against is told anew at its next start; until then the gauge has no old value to go by.
    const ids = this.members(leadId).map((m) => m.sessionId);
    if (memberWindow !== crew.memberWindow && ids.length > 0) this.deps.db.update(sessions).set({ compactWindow: null }).where(inArray(sessions.id, ids)).run();
    if (isDeepStrictEqual({ ...next, memberWindow: '' }, { ...before, memberWindow: '' })) {
      this.deps.db.update(crews).set({ memberWindow }).where(eq(crews.leadId, leadId)).run();
      this.touch(leadId);
      return;
    }

    const { db } = this.deps;
    const changed = this.members(leadId).flatMap((member) => {
      const given = next.roles.find((r) => r.id === member.role.id);
      // Moved to another agent, the role's model and mode are words this member's own does not know.
      const moved = given && (given.provider ?? null) !== (member.role.provider ?? null);
      const role = moved ? { ...given, provider: member.role.provider ?? null, model: member.role.model, mode: member.role.mode } : given;
      return role && !isDeepStrictEqual(role, member.role) ? [{ member, role }] : [];
    });
    for (const { member, role } of changed) {
      const held = role.access === 'write' && member.role.access === 'read' ? this.held(member.sessionId) : null;
      if (held) this.requireFree(leadId, { memberId: member.sessionId, ...member }, role, held.territory);
    }
    db.transaction((tx) => {
      tx.update(crews).set(next).where(eq(crews.leadId, leadId)).run();
      for (const { member, role } of changed) tx.update(crewMembers).set({ role }).where(eq(crewMembers.sessionId, member.sessionId)).run();
    });
    // The crew is changed from here on: what fails for one member is said, and keeps nobody else from it.
    const attempt = (id: string, run: () => Promise<void>) => run().catch((err: unknown) => this.deps.failed(id, 'changing a crew', err));
    for (const parentId of new Set(changed.map(({ member }) => member.parentId))) await attempt(parentId, () => this.modeChanged(parentId));
    for (const { member, role } of changed) {
      // Its agent has the tools its old role gave it, and maybe its rights.
      if (role.startsMembers !== member.role.startsMembers || (role.access !== member.role.access && this.isFenced(member.sessionId))) {
        // Its role said "writes" until now, and its process goes by that until it ends.
        if (role.access === 'read') this.takeFence(member);
        this.outfitted.add(member.sessionId);
        await attempt(member.sessionId, () => this.stopOutfitted(member.sessionId));
      }
      const told = [
        role.instructions === member.role.instructions ? '' : `Your role now:\n${role.instructions || 'No instructions of its own.'}`,
        role.access === member.role.access ? '' : role.access === 'read' ? 'You only read from now on: Orbital refuses your edits.' : 'You may write from now on, in the paths of your assignment.',
      ].filter(Boolean).join('\n\n');
      if (told) this.write({ leadId, from: member.parentId, to: member.sessionId, quiet: true, part: { sessionId: leadId, role: ORBITAL, kind: 'note', title: 'Your role changed', text: told } });
    }
    this.write({
      leadId, from: leadId, to: leadId,
      part: {
        sessionId: leadId, role: ORBITAL, kind: 'note', title: 'The user changed the crew', brief: changeBrief(was, next),
        text: `${this.leadBriefing(leadId)}\n\nWhat is handed out already goes on. Start nobody because of this message alone.`,
      },
    });
  }

  /** The user lets a member go, and those under it: they stop and end, and their places are free. */
  async removeMember(leadId: string, memberId: string): Promise<void> {
    const member = this.memberIn(leadId, memberId);
    // Whoever gave it work may have ended its turn to wait for the result, and has to be woken.
    const awaited = this.held(memberId) !== null;
    // One being started meanwhile is ended by `assign`, once it is there.
    for (const m of [member, ...this.under(memberId)]) {
      this.leaving.add(m.sessionId);
      await this.stopMember(m, 'never');
      const row = this.row(m.sessionId);
      if (this.member(m.sessionId) && row && this.deps.statusOf(row) !== 'ended') await this.host?.end(m.sessionId);
    }
    this.write({
      leadId, from: leadId, to: member.parentId, quiet: !awaited,
      part: { sessionId: memberId, role: ORBITAL, kind: 'note', title: `${member.label} left the crew`, text: `The user let ${member.label} go, with what it was working on. Its place is free; do not hand the same work out again unless they ask for it.` },
    });
  }

  /** What a session that already runs is told when the user makes it a lead. */
  startFor(leadId: string, template: CrewTemplateBody | null): void {
    this.requireOn();
    this.requireAble(leadId);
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

  /** The most a member's conversation may grow to before it compacts; null for a session that is none, or while crews are off. */
  compactAtMost(sessionId: string): number | null {
    const leadId = this.isEnabled() ? this.leadOf(sessionId) : null;
    return leadId === null ? null : memberCap(this.crew(leadId)?.memberWindow);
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
      `${this.rolesText(leadId, crew.roles)}\nAt most ${crew.limit} members, on all levels together.`,
      'Split the work into assignments and hand them out with crew_assign. It returns at once; the reports come to you as messages once your turn is over, so end your turn when you have nothing else to do and do not poll. Members see the board but neither each other\'s conversations nor yours: an assignment must say everything it needs. Give a member more work only when it goes on from what that member did; for anything else start a new one while there is room, because a member reads its whole conversation again with every step. The user talks to you only.',
      crew.leadInstructions,
    ].filter(Boolean).join('\n\n');
  }

  // ---- Handing out work -------------------------------------------------

  private requireOn(): void {
    if (!this.isEnabled()) throw new CrewRefusal('Crew is switched off in Orbital\'s Settings.', 'crew_off');
  }

  /** A crew can be on a provider this Orbital does not know, after a newer one was here: it is read, and nobody is sent on. */
  private requireAble(leadId: string): void {
    const row = this.row(leadId);
    if (!row || !this.deps.supports(row.provider)) throw new CrewRefusal('This session cannot lead a crew here.', 'unsupported');
  }

  private requireCrew(caller: string): { leadId: string; crew: CrewRow; member: MemberRow | null } {
    this.requireOn();
    const member = this.member(caller);
    const leadId = member?.leadId ?? caller;
    const crew = this.crew(leadId);
    if (!crew) throw new CrewRefusal('There is no crew yet. Propose one with crew_propose.', 'no_crew');
    if (this.leaving.has(caller)) throw new CrewRefusal('The user let you go. End your turn.');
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
    const row = found && this.row(found.sessionId);
    if (row && this.deps.statusOf(row) === 'ended') throw new CrewRefusal(`The user let ${found.label} go. Start a new member with crew_assign (role) if the work still needs one.`);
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
    const leadRow = this.row(leadId);
    const leadModes = leadRow && this.deps.modesOf(leadRow.provider);
    if (leadModes && !mayStartMembers(leadModes, leadRow.permission_mode ?? '')) {
      throw new CrewRefusal('You are in plan mode: propose and plan, but nobody starts until the user switches your mode.');
    }
    const unfinished = after.filter((id) => this.assignments(leadId).find((a) => a.id === id)?.state !== 'done');
    if (unfinished.length > 0) throw new CrewRefusal(`It waits for ${unfinished.map((id) => `#${id}`).join(', ')}. Keep it planned until then.`);
    if (existing) {
      const busy = this.held(existing.sessionId);
      if (busy) throw new CrewRefusal(`${existing.label} still has #${busy.id} (${busy.title}). Wait for its report, or stop it first.`);
    }
    const provider = (existing ? this.row(existing.sessionId)?.provider : role.provider) ?? leadRow?.provider ?? parentRow.provider;
    this.requireAgent(parentRow, provider, existing === null, role, place, territory);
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
      // Its account and its model are those of the nearest one above it on the same agent.
      const kin = [caller, ...this.above(caller)].map((id) => this.row(id)).find((row) => row?.provider === provider);
      const model = role.model ?? kin?.model ?? undefined;
      await this.host.launch({
        id: memberId, leadId, cwd, title: label, provider, claudeDirId: (kin ?? parentRow).claude_dir_id,
        prompt: this.assignmentText(saved, true),
        permissionMode: this.modeUnder(parentRow, provider, role),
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
    const lead = this.row(leadId);
    if (!lead || this.deps.statusOf(lead) === 'ended') {
      await this.host.end(memberId);
      throw new CrewRefusal('The user ended the crew.');
    }
    if ([memberId, ...this.above(memberId)].some((id) => this.leaving.has(id))) {
      const row = this.row(memberId);
      const started = this.member(memberId);
      if (started) await this.stopMember(started, 'never');
      if (row && this.deps.statusOf(row) !== 'ended') await this.host.end(memberId);
      throw new CrewRefusal('The user let you go, and whom you were starting with you.');
    }
    return { assignment: toAssignment(saved), member: label };
  }

  /** The mode a member on `provider` gets from its role and from the one that started it. */
  private modeUnder(parent: SessionRow, provider: string, role: CrewRole): string {
    const [from, own] = [this.deps.modesOf(parent.provider), this.deps.modesOf(provider)];
    const parentMode = parent.permission_mode ?? from?.default ?? '';
    if (!own) return parentMode;
    return provider === parent.provider ? memberMode(own, role, parentMode) : memberModeAcross(from, parentMode, own, role);
  }

  /** Refuses an agent that cannot be a member, or cannot be kept to what the assignment gives it. */
  private requireAgent(parent: SessionRow, provider: string, starts: boolean, role: CrewRole, place: 'shared' | 'own', territory: string[]): void {
    const refusal = starts ? this.deps.cannotJoin(provider) : null;
    if (refusal) throw new CrewRefusal(refusal);
    if (role.access === 'read' || place === 'own') return;
    const name = this.deps.nameOf(provider);
    if (this.deps.fencesAtStart(parent.provider)) {
      throw new CrewRefusal(`A part of your own paths cannot be taken from you while you work on ${this.deps.nameOf(parent.provider)}. Give the member a worktree of its own with place "own", or do it yourself.`);
    }
    if (!this.deps.fencesAtStart(provider)) return;
    const fence = fenceOf(this.treeRoot(this.deps.workingDirOf(parent)), territory);
    if (!fence.ok) throw new CrewRefusal(`${name} can be kept to whole folders and files only, not to ${fence.pattern}. Name the folder above it, or use place "own".`);
  }

  /** Whether a member's rights hold from the start of its process, so that others need another one. */
  private isFenced(memberId: string): boolean {
    const row = this.row(memberId);
    return row !== null && this.deps.fencesAtStart(row.provider);
  }

  /** Its assignment is over, and its process could still write where it was allowed to: the next one starts anew. */
  private takeFence(member: MemberRow): void {
    if (member.place === 'own' || member.role.access === 'read' || !this.isFenced(member.sessionId)) return;
    this.outfitted.add(member.sessionId);
    const open = this.latest(member.sessionId)?.territory;
    if (open && this.deps.runner.status(member.sessionId) !== undefined) this.closing.set(member.sessionId, open);
    this.settle(member.sessionId);
  }

  private treeRoot(cwd: string): string {
    return resolveGitDirs(cwd)?.root ?? cwd;
  }

  /** The files and folders a member may write to, for an agent that is told when it starts; undefined for another. */
  writesOnly(memberId: string): string[] | undefined {
    const member = this.member(memberId);
    const parent = member && this.row(member.parentId);
    if (!member || !parent) return undefined;
    // One that shares a tree has no row yet when its agent first starts.
    const row = this.row(memberId);
    if (!this.deps.fencesAtStart(row?.provider ?? member.role.provider ?? this.row(member.leadId)?.provider ?? parent.provider)) return undefined;
    if (member.role.access === 'read') return [];
    const root = this.treeRoot(row?.cwd ?? this.deps.workingDirOf(parent));
    const fence = fenceOf(root, member.place === 'own' ? ['.'] : this.held(memberId)?.territory ?? []);
    return fence.ok ? fence.paths : [];
  }

  agents(): { id: string; name: string }[] {
    return this.deps.agents();
  }

  private rolesText(leadId: string, roles: CrewRole[]): string {
    const lead = this.row(leadId)?.provider;
    return rolesText(roles, (provider) => (provider === lead ? null : this.deps.nameOf(provider)));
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

  /** The members that hold paths in a tree, or in any but their own, with what gives them those. */
  private writers(leadId: string, tree?: string): { member: MemberRow; assignment: AssignmentRow }[] {
    return this.members(leadId).flatMap((member) => {
      const closing = this.closing.get(member.sessionId);
      if (member.place === 'own' || (member.role.access === 'read' && !closing)) return [];
      if (tree !== undefined && this.treeOf(leadId, { memberId: member.sessionId, ...member }) !== tree) return [];
      const assignment = this.held(member.sessionId) ?? (closing ? this.latest(member.sessionId) : null);
      // What it may still write beside its next assignment, until it starts anew.
      return assignment ? [{ member, assignment: closing ? { ...assignment, territory: [...new Set([...assignment.territory, ...closing])] } : assignment }] : [];
    });
  }

  private requireRoom(leadId: string, crew: CrewRow, role: CrewRole): void {
    const standing = this.members(leadId).filter((m) => {
      const row = this.row(m.sessionId);
      // Without a row it is just being started.
      return row === null || this.deps.statusOf(row) !== 'ended';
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

  /** An answer or a correction from the parent. `answers`: the member had asked, or could not go on. */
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
    for (const marks of [this.turned, this.died]) marks.delete(member.sessionId);
    this.lastText.delete(member.sessionId);
    // The parent finds the work by where it is, which the member may not have said.
    const own = member.place === 'own' && kind === 'done' ? this.placeText(member.sessionId) : '';
    const report = [said, own].filter(Boolean).join('\n\n');
    this.deps.db.update(crewAssignments)
      .set({ state: kind, report, unreported: unreported ? 1 : 0, closedAt: kind === 'done' ? this.now() : null })
      .where(eq(crewAssignments.id, assignment.id)).run();
    if (kind === 'done') this.takeFence(member);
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

  private write(message: OutgoingMessage): void {
    this.keep(message);
    this.touch(message.leadId);
    this.settle(message.to);
  }

  /** Puts a message where it waits, without looking whether it can go out. */
  private keep({ leadId, from, to, part, assignmentId, quiet }: OutgoingMessage): void {
    this.deps.db.insert(crewMessages).values({ leadId, fromId: from, toId: to, part, assignmentId: assignmentId ?? null, quiet: quiet ? 1 : 0, at: this.now() }).run();
  }

  private waitingFor(id: string): (typeof crewMessages.$inferSelect)[] {
    return this.deps.db.select().from(crewMessages).where(and(eq(crewMessages.toId, id), isNull(crewMessages.deliveredAt))).orderBy(asc(crewMessages.id)).all();
  }

  /** Whether something waits for a session that starts a turn of it. A quiet message goes with another and starts none. */
  private hasWord(id: string): boolean {
    return this.waitingFor(id).some((m) => m.quiet === 0);
  }

  // ---- Turns ------------------------------------------------------------

  /** What a session said last: a member's stands in for a report it did not make, a lead's is shown with its crew. */
  feed(sessionId: string, messages: ChatMessage[]): void {
    const said = messages.filter((m) => m.role === 'assistant' && m.text?.trim()).at(-1)?.text?.trim();
    if (said === undefined) return;
    if (this.leadOf(sessionId) !== null) this.lastText.set(sessionId, said.length > UNREPORTED_CHARS ? `…${said.slice(-UNREPORTED_CHARS)}` : said);
    else if (this.crew(sessionId)) this.leadSaid.set(sessionId, said.split('\n')[0].slice(0, SAID_CHARS));
  }

  /** Something a session was busy with is over: a turn, a decision, a limit, a setup. */
  settled(sessionId: string, turnEnded = false): void {
    if (turnEnded && this.leadOf(sessionId) !== null) this.turned.add(sessionId);
    if (this.outfitted.has(sessionId)) this.settle(sessionId);
    if (!this.isEnabled() || (this.leadOf(sessionId) === null && this.waitingFor(sessionId).length === 0)) return;
    this.settle(sessionId);
  }

  turnStarted(sessionId: string): void {
    this.turned.delete(sessionId);
    this.died.delete(sessionId);
  }

  /** The session's process is gone. A member that had not reported by then will not. */
  exited(sessionId: string): void {
    this.closing.delete(sessionId);
    const cut = this.isEnabled() && !this.stopping.has(sessionId) && this.held(sessionId)?.state === 'open'
      && this.crew(this.rootLead(sessionId))?.paused === null && this.openUnder(sessionId).length === 0;
    if (cut) this.died.add(sessionId);
    this.settled(sessionId);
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
    if (this.outfitted.has(sessionId)) await this.stopOutfitted(sessionId);
    if (!this.isEnabled() || !this.host || this.delivering.has(sessionId)) return;
    const row = this.row(sessionId);
    if (!row || this.deps.statusOf(row) === 'ended') return;
    if (this.deps.runner.pendingDecision(sessionId) || this.deps.setupOf(sessionId) !== null || this.deps.waitsToGoOn(sessionId)) return;
    const leadId = this.rootLead(sessionId);
    const crew = this.crew(leadId);
    const working = this.deps.statusOf(row) === 'working';
    const member = this.member(sessionId);
    if (member && !working && !crew?.paused) this.reportFor(member);
    if (crew?.paused) return;
    const waiting = this.waitingFor(sessionId);
    if (waiting.every((m) => m.quiet === 1)) return;
    if (member ? member.held === 1 : crew?.held === 1) return;
    // Its agent has to start anew first, with what the next assignment gives it.
    if (member && this.outfitted.has(sessionId)) return;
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
    const leadId = this.rootLead(sessionId);
    // One that never started is gone with its session; what it left to say goes out as the crew's.
    const sender = this.deps.describe(waiting[0].fromId) ?? this.deps.describe(leadId);
    if (!sender) return;
    this.delivering.add(sessionId);
    // Marked first: a message that arrives twice is worse than one the board still shows.
    mark(this.now());
    let outcome: DeliveryOutcome | null = null;
    try {
      outcome = await this.host!.deliver(sessionId, waiting.map((m) => messageText(m.part, m.assignmentId)).join('\n\n---\n\n'), { ...sender, crew: waiting.map((m) => m.part) });
    } finally {
      this.delivering.delete(sessionId);
      if (outcome === null || !startedTurn(outcome)) {
        mark(null);
        this.unreached(sessionId, outcome);
      }
      this.touch(leadId);
    }
  }

  /** Nobody would learn that a message did not arrive: a member's parent is told, and for a lead the error log. */
  private unreached(sessionId: string, outcome: DeliveryOutcome | null): void {
    if (outcome === 'in_setup') return;
    const why = outcome === 'folder_missing' ? 'its folder no longer exists' : outcome === 'terminal' ? 'it is open in a terminal' : 'it could not be started';
    const member = this.member(sessionId);
    const assignment = member && this.held(sessionId);
    if (member && assignment?.state === 'open') this.closeReport(member, assignment, 'blocked', `${member.label} did not get what was sent to it: ${why}. crew_send tries again.`, false);
    else if (!member && outcome !== null) this.deps.failed(sessionId, 'handing a crew\'s messages on', new Error(`The crew's messages were not delivered to its lead: ${why}.`));
  }

  /** Where a member stopped without a report: the end of what it said, or that its process is gone. */
  private reportFor(member: MemberRow): void {
    const assignment = this.held(member.sessionId);
    if (assignment?.state !== 'open' || member.held === 1) return;
    if (this.hasWord(member.sessionId) || this.openUnder(member.sessionId).length > 0) return;
    if (this.deps.hasBackgroundWork(member.sessionId)) return;
    if (this.turned.has(member.sessionId)) this.closeReport(member, assignment, 'done', this.lastText.get(member.sessionId) ?? 'It said nothing.', true);
    else if (this.died.has(member.sessionId)) {
      this.closeReport(member, assignment, 'blocked', `The process of ${member.label} ended in the middle of its turn. Send it on with crew_send, or stop it.`, false);
    }
  }

  // ---- The user's hand on it --------------------------------------------

  /** The user wrote to the lead, or answered it: the count of rounds starts over. */
  userActed(leadId: string): void {
    const crew = this.crew(leadId);
    if (!crew) return;
    if (crew.endedWith) this.reopenMembers(crew);
    const resumed = crew.paused !== null;
    this.deps.db.update(crews).set({ rounds: 0, held: 0, ...(resumed ? { paused: null, pausedWorking: [] } : {}) }).where(eq(crews.leadId, leadId)).run();
    if (resumed) this.goOn(crew);
    else this.settleAll(leadId);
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

  /** Whether a session has a turn, or will go on with one by itself. */
  private isBusy(id: string): boolean {
    const row = this.row(id);
    if (!row) return false;
    const status = this.deps.statusOf(row);
    return status !== 'ended' && (status === 'working' || this.deps.runner.pendingDecision(id) !== null || this.deps.setupOf(id) === 'running' || this.deps.waitsToGoOn(id));
  }

  /** Stops what a session is doing or was going to go on with. */
  private async halt(id: string): Promise<void> {
    const row = this.row(id);
    const turns = this.deps.runner.pendingDecision(id) !== null || (row !== null && this.deps.statusOf(row) === 'working');
    this.deps.dropWait(id);
    if (turns) await this.deps.runner.interrupt(id);
  }

  private under(id: string): MemberRow[] {
    return membersUnder(this.members(this.rootLead(id)).map((m) => ({ ...m, session: { id: m.sessionId } })), id);
  }

  /** The members under a session that are at work: whom its Stop asks about. */
  workingUnder(id: string): MemberRow[] {
    return this.under(id).filter((m) => this.isBusy(m.sessionId));
  }

  /** Stops every member at work under a session, by the user. */
  async stopUnder(id: string): Promise<void> {
    for (const m of this.workingUnder(id)) await this.stopMember(m, 'later');
    this.touch(this.rootLead(id));
  }

  /** The user's Stop on one member. Answers which members under it still work. */
  async userStopped(leadId: string, memberId: string): Promise<string[]> {
    const member = this.memberIn(leadId, memberId);
    await this.stopMember(member, 'now');
    return this.workingUnder(memberId).map((m) => m.label);
  }

  private memberIn(leadId: string, memberId: string): MemberRow {
    this.requireOn();
    const member = this.member(memberId);
    if (member?.leadId !== leadId) throw new CrewRefusal('There is no such member.', 'not_found');
    return member;
  }

  /** `tell`: when the parent learns of it, `later` being with the next thing it is told. A parent that stopped it itself knows. */
  private async stopMember(member: MemberRow, tell: 'now' | 'later' | 'never'): Promise<void> {
    const assignment = this.held(member.sessionId);
    // Before the interrupt: the end of the turn it causes is no report.
    this.setHeld(member.sessionId, true);
    this.lastText.delete(member.sessionId);
    if (assignment) {
      this.deps.db.update(crewAssignments).set({ state: 'stopped', closedAt: this.now() }).where(eq(crewAssignments.id, assignment.id)).run();
    }
    if (!this.host?.discard(member.sessionId)) {
      await this.halt(member.sessionId);
      this.takeFence(member);
    } else {
      this.deps.db.delete(crewMembers).where(eq(crewMembers.sessionId, member.sessionId)).run();
      this.leads = null;
    }
    if (assignment && tell !== 'never') {
      this.write({
        leadId: member.leadId, from: member.sessionId, to: member.parentId, assignmentId: assignment.id, quiet: tell === 'later',
        part: { sessionId: member.sessionId, role: member.label, kind: 'stopped', title: assignment.title, text: `The user stopped ${member.label}. Do not hand the work out again unless they ask for it.` },
      });
    }
    this.touch(member.leadId);
  }

  /** The parent stops one of its own. */
  async stopChild(caller: string, name: string): Promise<string> {
    this.requireCrew(caller);
    const child = this.childNamed(caller, name);
    for (const m of [child, ...this.workingUnder(child.sessionId)]) await this.stopMember(m, 'never');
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
    this.requireAble(leadId);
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
    const working = [...(this.isBusy(leadId) ? [leadId] : []), ...this.workingUnder(leadId).map((m) => m.sessionId)];
    this.deps.db.update(crews).set({ paused: why, pausedWorking: working }).where(eq(crews.leadId, leadId)).run();
    this.touch(leadId);
    // What is still being set up starts later and is let finish: it was handed out before.
    await Promise.all(working.filter((id) => this.deps.setupOf(id) === null).map((id) => this.halt(id)));
  }

  resume(leadId: string): void {
    this.requireOn();
    this.requireAble(leadId);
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
    this.settleAll(leadId);
  }

  private settleAll(leadId: string): void {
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
      const own = row && this.deps.modesOf(row.provider);
      if (!own) continue;
      const mode = this.modeUnder(parent, row.provider, child.role);
      if (row.permission_mode === mode) continue;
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
    const members = this.members(leadId);
    // One that has not started is thrown away, and its assignment with it.
    for (const id of members.map((m) => m.sessionId).filter((one) => this.deps.setupOf(one) !== null)) {
      const assignment = this.held(id);
      if (assignment) this.deps.db.update(crewAssignments).set({ state: 'stopped', closedAt: this.now() }).where(eq(crewAssignments.id, assignment.id)).run();
    }
    const standing = members.flatMap((m) => {
      const row = this.row(m.sessionId);
      const status = row && this.deps.statusOf(row);
      return status && status !== 'ended' ? [{ id: m.sessionId, cutOff: status === 'working' }] : [];
    });
    this.deps.db.update(crews).set({ endedWith: [...(crew.endedWith ?? []), ...standing] }).where(eq(crews.leadId, leadId)).run();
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
    this.tellOfCutOff(crew.leadId);
    this.touch(crew.leadId);
  }

  /**
   * After a restart, an Undo of End, or Crew switched back on: a member
   * whose assignment is open and that has no turn was cut off, by itself it
   * does not go on, and its parent waits. The note waits for the parent's
   * next turn, for nothing in a crew starts without the user then.
   */
  tellOfCutOff(leadId?: string): void {
    for (const id of leadId === undefined ? this.leadIds() : [leadId]) {
      if (this.crew(id)?.paused !== null) continue;
      for (const member of this.members(id)) {
        const { sessionId, parentId, label } = member;
        const row = this.row(sessionId);
        const assignment = this.held(sessionId);
        if (!row || this.deps.statusOf(row) === 'ended' || member.held === 1 || assignment?.state !== 'open') continue;
        if (this.isBusy(sessionId) || this.deps.setupOf(sessionId) !== null) continue;
        if (this.openUnder(sessionId).length > 0 || this.hasWord(sessionId)) continue;
        if (this.waitingFor(parentId).some((m) => m.fromId === sessionId)) continue;
        this.keep({
          leadId: id, from: sessionId, to: parentId, assignmentId: assignment.id,
          part: { sessionId, role: label, kind: 'note', title: assignment.title, text: `${label} was cut off in the middle of its turn. Send it on with crew_send.` },
        });
      }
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
    if (member) {
      const root = this.rootOf(sessionId);
      if (member.role.access === 'read') return mayWrite(file, cwd, root, []) ? null : 'Your role only reads. Report what should change instead of changing it.';
      const territory = member.place === 'own' ? null : this.held(sessionId)?.territory ?? [];
      if (!mayWrite(file, cwd, root, territory)) {
        return territory === null
          ? `You may write only in your own worktree, ${root}.`
          : `${file} is outside your territory (${territory.join(', ') || 'you have no open assignment'}). Ask for it with crew_report if you need it.`;
      }
    }
    const line = this.above(sessionId);
    const holder = this.writers(leadId).find(({ member: m, assignment }) =>
      m.sessionId !== sessionId && !line.includes(m.sessionId) && assignment.territory.length > 0 && isIn(file, cwd, this.rootOf(m.sessionId), assignment.territory));
    return holder ? `${holder.member.label} is working there (#${holder.assignment.id} ${holder.assignment.title}). Wait for its report, or stop it first.` : null;
  }

  /** The tree a member was given. Not where it has gone since: its rights do not go with it. */
  private rootOf(memberId: string): string {
    return this.treeRoot(this.row(memberId)!.cwd);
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
      `${this.rolesText(leadId, crew.roles)}\n${view.members.filter((m) => m.state !== 'ended').length} of at most ${crew.limit} members started.${crew.paused ? ' The crew is paused.' : ''}`,
      proposal,
      view.members.length === 0 ? 'Nobody has been started.' : `Members:\n${view.members.map((m) =>
        `- ${m.path.join(' › ')}: ${m.state}${m.assignmentId === null ? '' : `, #${m.assignmentId}`}${m.parentId === caller ? ', yours' : ''}${m.session.id === caller ? ', you' : ''}`).join('\n')}`,
      view.assignments.length === 0 ? '' : `Board:\n${view.assignments.map((a) => {
        const who = view.members.find((m) => m.session.id === a.memberId)?.label ?? a.role;
        const where = a.place === 'own' ? 'its own worktree' : a.territory.join(', ');
        return `- #${a.id} ${a.state} · ${who} · ${a.title}${where ? ` · ${where}` : ''}${a.after.length ? ` · after ${a.after.map((n) => `#${n}`).join(', ')}` : ''}${a.report ? `\n  ${cut(a.report, 200)}` : ''}`;
      }).join('\n')}`,
    ].filter(Boolean).join('\n\n');
  }
}

function addedCost(sum: CrewUsage, { known, partial, main, subagents }: SessionCost): Pick<CrewUsage, 'cost' | 'partial'> {
  return { cost: sum.cost + main.total + subagents, ...(sum.partial || partial || !known ? { partial: true } : {}) };
}

const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
const slug = (name: string): string => name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'member';

/** Whether the file is one of the tree's that a territory covers; one outside the tree is nobody's. */
function isIn(file: string, cwd: string, root: string, territory: string[]): boolean {
  return mayWrite(file, cwd, root, territory) && !mayWrite(file, cwd, root, []);
}

const goOnPart = (from: string, title: string): CrewMessagePart =>
  ({ sessionId: from, role: ORBITAL, kind: 'note', title, text: 'The user lets you go on. Continue where you stopped.' });

/** `agentOf`: what to call an agent that is not the lead's, null for the lead's. */
function rolesText(roles: CrewRole[], agentOf: (provider: string) => string | null): string {
  return `Roles:\n${roles.map((r) => {
    const where = r.access === 'read' ? 'only reads' : r.place === 'own' ? 'writes in its own worktree' : `writes in ${r.territory.join(', ') || 'the paths you name'}`;
    const agent = r.provider ? agentOf(r.provider) : null;
    return `- ${r.name} (${agent ? `on ${agent}, ` : ''}${where}${r.startsMembers ? ', may start its own members' : ''})${r.instructions ? `: ${cut(r.instructions, 160)}` : ''}`;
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

