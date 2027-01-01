/**
 * A crew as its lead's panel and the map read it (spec
 * 2026-12-29-crew-design, canvas `Feature - Crew`). Pure: what a member is
 * called, what it says it does, and what of it waits for the user.
 */

import {
  CREW_ENABLED_KEY,
  crewTree,
  membersUnder,
  type CrewSetup,
  type CrewAssignment,
  type CrewMember,
  type CrewProposal,
  type CrewRole,
  type CrewView,
} from '@orbital/shared/crew'
import { DEFAULT_PROVIDER, isKnownProvider, providerNameOf, type ApiProvider } from '@orbital/shared/providers'
import { actionOf, shellCommandOf, type ToolAction } from '@orbital/shared/toolActions'
import { inputSummary, planText } from './decisionCard'
import { providerCatalog } from './providers'
import { laidIn } from './harnessSession'
import { capital, groupState, numberWord, type GroupState } from './galaxies'
import { type ApiSession, type ChatMessage, type CrewLine, type OrbitalModel, type PendingDecision, type SessionStateKey, type SessionStatus } from './types'

export { CREW_ENABLED_KEY }

export type Crew = CrewView<ApiSession>
export type Member = CrewMember<ApiSession>

export const crewEnabled = (settings: Record<string, string>): boolean => settings[CREW_ENABLED_KEY] === 'true'

/**
 * Whether the session's agent can lead a crew. The field is asked for by
 * name: an Orbital from before crews leaves it out, and has no route for one.
 */
export const canLeadCrew = (session: Pick<ApiSession, 'capabilities' | 'crewLeadId'>): boolean =>
  session.capabilities?.crew === true && session.crewLeadId === undefined

/**
 * Whether there may be a crew to read: one the session leads or proposes,
 * whatever its agent, and for an agent that can lead one also a proposal that
 * was refused, which the session does not carry.
 */
export const readsCrew = (session: Pick<ApiSession, 'capabilities' | 'crewLeadId' | 'crew'>): boolean =>
  session.crewLeadId === undefined && (session.crew != null || canLeadCrew(session))

/** Whether the crew is paused and let go on from here: an agent this Orbital does not know is asked nothing. */
export const canPauseCrew = (session: Pick<ApiSession, 'capabilities' | 'crewLeadId' | 'crew' | 'provider' | 'status'>): boolean =>
  leadsCrew(session) && canLeadCrew(session) && isKnownProvider(session.provider) && session.status !== 'ended'

/** Whether the session leads a crew. One that only proposes to is a session like any other. */
export const leadsCrew = (session: Pick<ApiSession, 'crew'> | undefined): boolean =>
  session?.crew !== undefined && session.crew !== null && session.crew.proposed !== true

/** Whether *Make it a crew…* is offered: this device's own live session, that leads none and waits for no answer about one. */
export const canBecomeCrew = (session: ApiSession): boolean =>
  canLeadCrew(session) && !session.crew && session.source === 'web' && session.status !== 'ended' && !session.machine
  && (!session.setup || session.setup.phase === 'ready')

/** What the session itself is doing. A lead's `status` is its whole crew's. */
export const ownStatus = (session: Pick<ApiSession, 'status' | 'crew'>): SessionStatus => session.crew?.leadStatus ?? session.status

/**
 * The state in the lead's header. Resting while its members work, it waits for
 * them; one whose proposal lies there waits for the user.
 */
export function leadBadge(own: SessionStateKey, crew: ApiSession['crew']): SessionStateKey {
  if (!crew || (own !== 'idle' && own !== 'done')) return own
  if (crew.proposed) return crew.waiting > 0 ? 'needs_input' : own
  return crew.paused === null && crew.working + crew.waiting > 0 ? 'waiting' : own
}

/** The lead without its crew: its own panel says what it does itself, and the crew's chip the rest. */
export const withoutCrew = (session: ApiSession): ApiSession =>
  session.crew ? { ...session, status: session.crew.leadStatus, crew: undefined } : session

/**
 * What a crew's body says (86a): a group's state, read off the lead whose
 * status is the whole crew's. Its members can work while something waits,
 * and one the user paused says so instead of what it had last.
 */
export function crewState(lead: ApiSession): GroupState & { paused: boolean } {
  const state = groupState([lead])
  const crew = lead.crew
  if (!crew) return { ...state, paused: false }
  const paused = crew.paused !== null && state.pill !== 'needs_input'
  return {
    ...state,
    running: state.running || crew.working > 0 || crew.leadStatus === 'working',
    paused,
    pill: paused ? null : state.pill,
  }
}

/** `lead + 10 members · needs your OK`: what hovering a crew says. */
export const crewHoverLine = (crew: NonNullable<ApiSession['crew']>, waitsSaid = false): string =>
  `lead + ${crewChip(waitsSaid ? { ...crew, waiting: 0, paused: null } : crew)}`

const equal = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/**
 * The crew just read, with what did not change since the last read as the
 * same objects, and the whole crew when nothing did: a planet or a card is
 * memoised on its member, and a crew is read again for a change in any.
 */
export function keepUnchanged(held: Crew | undefined, read: Crew): Crew {
  if (!held) return read
  const before = new Map(held.members.map((m) => [m.session.id, m]))
  const members = read.members.map((m) => {
    const was = before.get(m.session.id)
    return was && equal(was, m) ? was : m
  })
  const unchanged = members.length === held.members.length && members.every((m, i) => m === held.members[i])
  return unchanged && equal({ ...held, members: null }, { ...read, members: null }) ? held : { ...read, members }
}

const drawnMembers = new WeakMap<Member, ApiSession>()
const drawnLeads = new WeakMap<ApiSession, ApiSession>()

/**
 * A member as the map and the desk draw one: named by its role, and in the
 * state its assignment gives it. The same object for the same member, so what
 * is memoised on a session is not drawn again.
 */
export function memberSession(member: Member): ApiSession {
  const held = drawnMembers.get(member)
  if (held) return held
  const { session, state } = member
  const still = state !== 'waiting' && state !== 'working'
  const drawn: ApiSession = {
    ...session,
    title: member.label,
    // A turn that ended is DONE only with the assignment.
    ...(still ? { status: state === 'done' ? 'needs_input' as const : 'idle' as const, pendingDecision: null, interruptedAt: null } : {}),
  }
  drawnMembers.set(member, drawn)
  return drawn
}

/** `withoutCrew`, the same object for the same lead. */
export function leadSession(lead: ApiSession): ApiSession {
  const held = drawnLeads.get(lead)
  if (held) return held
  const drawn = withoutCrew(lead)
  drawnLeads.set(lead, drawn)
  return drawn
}

/**
 * Which lead a member answers through. A member is not in the store, and the
 * cards that ask about one know only its id.
 */
const leads = new Map<string, string>()
export const leadOfMember = (memberId: string): string | undefined => leads.get(memberId)
export function rememberMembers(crew: Crew): void {
  for (const m of crew.members) leads.set(m.session.id, crew.leadId)
}
export function forgetMembers(crew: Crew): void {
  for (const m of crew.members) leads.delete(m.session.id)
}

export const assignmentOf = (crew: Crew, member: Pick<Member, 'assignmentId'>): CrewAssignment | undefined =>
  crew.assignments.find((a) => a.id === member.assignmentId)

/** How a member's state reads, and the token it is written in (86b). */
export interface StateWord {
  word: string
  /** `quiet`: nobody has to do anything about it. */
  tone: 'need' | 'live' | 'done' | 'quiet'
}

export function memberWord(member: Pick<Member, 'state'>, assignment?: Pick<CrewAssignment, 'state'>): StateWord {
  switch (member.state) {
    case 'waiting':
      return { word: 'NEEDS YOUR OK', tone: 'need' }
    case 'working':
      return { word: 'WORKING', tone: 'live' }
    case 'paused':
      return { word: 'PAUSED', tone: 'quiet' }
    case 'ended':
      return { word: 'ENDED', tone: 'quiet' }
    case 'done':
      return { word: 'DONE', tone: 'done' }
    default:
      if (assignment?.state === 'stopped') return { word: 'STOPPED', tone: 'quiet' }
      if (assignment?.state === 'blocked') return { word: 'BLOCKED', tone: 'quiet' }
      // Asked the one it works for, and waits for the answer.
      if (assignment?.state === 'question') return { word: 'WAITING', tone: 'quiet' }
      return { word: 'IDLE', tone: 'quiet' }
  }
}

export const TONE_INK: Record<StateWord['tone'], string> = {
  need: 'text-warning',
  live: 'text-accent',
  done: 'text-success',
  quiet: 'text-ink-900/75',
}

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/** `2 subagents`: how many of a member's own work now; null for none. */
export function helpersLine(member: Pick<Member, 'session'>): string | null {
  const agents = member.session.subagents.filter((a) => a.state === 'working').length
  return agents > 0 ? count(agents, 'subagent') : null
}

/** `own worktree · 2 subagents`, `shared folder · only reads`: where a member works and what else it runs. */
export function memberPlace(member: Member): string {
  return [
    member.place === 'own' ? 'own worktree' : 'shared folder',
    member.role.access === 'read' ? 'only reads' : null,
    helpersLine(member),
  ].filter(Boolean).join(' · ')
}

/** `own worktree · apps/web/**`: where an assignment may write. */
export function assignmentPlace(assignment: CrewAssignment, reads: boolean): string {
  const place = assignment.place === 'own' ? 'own worktree' : 'shared'
  return [place, reads ? 'only reads' : assignment.territory.join(', ')].filter(Boolean).join(' · ')
}

/** `acceptEdits · own worktree · apps/**` on a role's row (86d). A role that only reads has no mode to say. */
export function roleLine(role: CrewRole, leadMode: string): string {
  const place = role.place === 'own' ? 'own worktree' : 'shared'
  const agent = role.provider ? providerNameOf(role.provider) : null
  if (role.access === 'read') return [agent, place].filter(Boolean).join(' · ')
  return [agent, role.mode ?? (agent ? null : leadMode), place, role.territory.length > 0 ? role.territory.join(', ') : role.place === 'own' ? 'anywhere' : 'path from the lead']
    .filter(Boolean).join(' · ')
}

/** A role moved to another agent. What it said in the words of the one before, a model and a mode, goes back to the lead's. */
export const withProvider = (role: CrewRole, provider: string | null): CrewRole =>
  ((role.provider ?? null) === provider ? role : { ...role, provider, model: null, mode: null })

/** The agents a role can be given: those that are ready and can be a member. */
export const memberProviders = (providers: readonly ApiProvider[]): ApiProvider[] =>
  providers.filter((p) => p.status === 'ready' && p.capabilities.crewMember === true)

/** What a role's form offers: its agents, the one it has among them whatever became of it, and that one's own models. */
export function roleAgent(role: Pick<CrewRole, 'provider'>, providers: readonly ApiProvider[], claudeModels: OrbitalModel[]): {
  agents: { id: string; name: string }[]
  agent: ApiProvider | undefined
  models: OrbitalModel[]
  /** A mode of its own changes nothing for an agent that cannot lead: it follows the lead's. */
  takesMode: boolean
} {
  const id = role.provider ?? null
  const ready = memberProviders(providers)
  const agent = id === null ? undefined : providers.find((p) => p.id === id)
  const claudes = id === null || id === DEFAULT_PROVIDER
  return {
    agents: id === null || ready.some((p) => p.id === id) ? ready : [...ready, { id, name: providerNameOf(id, agent?.name) }],
    agent,
    models: providerCatalog(agent) ?? (claudes ? claudeModels : []),
    takesMode: claudes || agent?.capabilities.crew === true,
  }
}

/** The mode a role's row marks with a dot, or null where it has none of its own to say. */
export const markedMode = (role: CrewRole, leadMode: string): string | null =>
  (role.access === 'read' ? null : role.mode ?? (role.provider ? null : leadMode))

/** What an agent that is held by its sandbox can be kept to, and what it cannot hand on. */
export const WHOLE_PATHS = 'Whole folders and files only: src/api, not src/*.ts.'
export const ITS_OWN_MEMBERS = 'Its members only read, or have a tree of their own.'

/** Whether the crew can be changed from here. An Orbital from before that names no `crewMember`. */
export const canEditCrew = (session: Pick<ApiSession, 'capabilities' | 'crewLeadId' | 'crew' | 'provider' | 'status'>): boolean =>
  canPauseCrew(session) && session.capabilities?.crewMember === true

/** What keeps a crew as the user left it from being saved, or null. */
export function setupProblem({ roles }: Pick<CrewSetup, 'roles'>): string | null {
  const names = roles.map((r) => r.name.trim().toLowerCase())
  if (names.length === 0) return 'needs a role'
  if (names.includes('')) return 'a role needs a name'
  return new Set(names).size < names.length ? 'two roles have the same name' : null
}

/** What removing a member does, before it is done. */
export function removeQuestion(crew: Pick<Crew, 'members'>, member: Member): string {
  const under = membersUnder(crew.members, member.session.id).filter((m) => m.state !== 'ended')
  const who = under.length === 0 ? member.label : `${member.label} and ${count(under.length, 'member')} under it`
  return `${who} ${under.length === 0 ? 'stops' : 'stop'} and ${under.length === 0 ? 'ends' : 'end'}. What ${under.length === 0 ? 'it' : 'they'} wrote stays in the files and can still be read here. The place in the crew is free again.`
}

/** `10 members · needs your OK`: the lead's chip, and what the body on the map says on hover. */
export function crewChip(crew: { members: number; waiting: number; paused: unknown }, noun = 'member'): string {
  const said = crew.waiting > 0 ? 'needs your OK' : crew.paused ? 'paused' : null
  return [count(crew.members, noun), said].filter(Boolean).join(' · ')
}

/** Something of a crew that waits for the user, other than a proposal. */
export interface CrewRequest {
  member: Member
  decision: PendingDecision
  /** `Developer › Test writer`; one the lead started is just its label. */
  who: string
  /** `For: Tests for the payment step, given by Developer.` */
  forWhat: string | null
}

/** Whose OK is waited for, in the order they asked: one that comes joins at the end (86c). */
export function crewRequests(crew: Crew): CrewRequest[] {
  return crew.members
    .flatMap((member) => {
      const decision = member.session.pendingDecision
      if (!decision || member.state === 'ended') return []
      const assignment = assignmentOf(crew, member)
      const by = member.path.at(-2)
      return [{
        member,
        decision,
        who: member.path.join(' › '),
        forWhat: assignment ? `For: ${assignment.title}${by ? `, given by ${by}` : ''}.` : null,
      }]
    })
    .sort((a, b) => a.decision.createdAt - b.decision.createdAt)
}

/** What a request is about, in one line: the command, the file, or the tool. */
export function requestShort(decision: PendingDecision): string {
  if (decision.kind === 'question') return decision.input.questions[0]?.question ?? 'A question'
  if (decision.kind === 'view') return decision.title.trim() || 'A view'
  const { input, toolName } = decision
  const said = decision.kind === 'plan' ? planText(input) : targetOf(actionOf({ ...decision, toolInput: input }), input)
  return said?.trim().split('\n')[0] || toolName || 'A request'
}

/** What the call would act on, by what it does; an input of no known shape by the field that tells most. */
function targetOf(action: ToolAction, input: Record<string, unknown>): string | null | undefined {
  switch (action.kind) {
    case 'shell':
      return shellCommandOf(input)
    case 'read':
    case 'edit':
      return action.path ?? inputSummary(input)
    case 'search':
      return action.pattern
    case 'web':
      return action.target
    case 'subagent':
      return action.description
    default:
      return inputSummary(input)
  }
}

export const pendingProposals = (crew: Crew | undefined): CrewProposal[] =>
  crew?.proposals.filter((p) => p.state === 'pending') ?? []

/** `Crew approved · 5 roles · at most 10` (86d AFTERWARDS). */
export function proposalLine(proposal: CrewProposal): { glyph: string; title: string; rest: string } {
  const more = proposal.kind === 'more'
  if (proposal.state === 'refused') {
    return { glyph: '✕', title: more ? 'More members refused' : 'Crew refused', rest: more ? 'the crew stays as it is' : 'the lead works alone' }
  }
  const roles = proposal.roles.length > 0 ? count(proposal.roles.length, more ? 'new role' : 'role') : null
  return { glyph: '✓', title: more ? 'More members approved' : 'Crew approved', rest: [roles, `at most ${proposal.limit}`].filter(Boolean).join(' · ') }
}

/** What was answered here for a member, kept as a line until the page is loaded again. */
export interface CrewAnswer {
  id: string
  at: number
  allowed: boolean
  asked: boolean
  who: string
  what: string
}

/** The crew's own lines in the lead's transcript: answered proposals, a template saved, and what was allowed. */
export function withCrewRows(
  messages: ChatMessage[],
  proposals: readonly CrewProposal[],
  answers: readonly CrewAnswer[],
  since: number | null,
): ChatMessage[] {
  const line = (id: string, at: number, crewLine: CrewLine): { at: number; row: ChatMessage } =>
    ({ at, row: { id: `crew:${id}`, role: 'harness', timestamp: new Date(at).toISOString(), crewLine } })
  const rows = [
    ...proposals.flatMap((p) => {
      if (p.answeredAt === null) return []
      return [
        line(`proposal:${p.id}`, p.answeredAt, { kind: 'proposal', proposalId: p.id }),
        ...(p.savedAs === null ? [] : [line(`saved:${p.id}`, p.answeredAt, { kind: 'saved', name: p.savedAs })]),
      ]
    }),
    ...answers.map((a) => line(`answer:${a.id}`, a.at, { kind: 'answered', allowed: a.allowed, asked: a.asked, who: a.who, what: a.what })),
  ]
    .filter(({ at }) => since === null || at >= since)
    .sort((a, b) => a.at - b.at)
    .map(({ row }) => row)
  return laidIn(messages, rows)
}

/** One row of the board: an assignment with those its member handed out under it. */
export interface BoardRow {
  assignment: CrewAssignment
  member: Member | undefined
  depth: number
}

/**
 * The board (86b): what is being done, what the lead only plans, and what is
 * over. An assignment stands under the one of whoever gave it, where that
 * one is in the same part.
 */
export function crewBoard(crew: Crew): { now: BoardRow[]; next: BoardRow[]; done: BoardRow[] } {
  const depth = new Map(crewTree(crew.members, crew.leadId).map((m, i) => [m.session.id, { i, depth: m.depth }]))
  const member = (id: string | null) => crew.members.find((m) => m.session.id === id)
  const part = (states: readonly CrewAssignment['state'][], newestFirst = false): BoardRow[] => {
    const mine = crew.assignments.filter((a) => states.includes(a.state))
    const byId = (a: CrewAssignment, b: CrewAssignment) => (newestFirst ? b.id - a.id : a.id - b.id)
    const givers = new Set(mine.map((a) => a.memberId).filter((id) => id !== null))
    const under = (parentId: string, level: number): BoardRow[] =>
      mine.filter((a) => a.parentId === parentId).sort(byId).flatMap((a, i, all) => [
        { assignment: a, member: member(a.memberId), depth: level },
        // What a member gave out stands under its newest assignment here, once.
        ...(a.memberId !== null && all.findIndex((x) => x.memberId === a.memberId) === i && level < 6 ? under(a.memberId, level + 1) : []),
      ])
    const roots = mine.filter((a) => !givers.has(a.parentId)).map((a) => a.parentId)
    return [...new Set(roots)].sort((a, b) => (depth.get(a)?.i ?? -1) - (depth.get(b)?.i ?? -1)).flatMap((id) => under(id, 1))
  }
  return {
    now: part(['open', 'question', 'blocked']),
    next: part(['planned']),
    done: part(['done', 'stopped'], true),
  }
}

/** `after Payment step in the web app`: what a planned assignment waits for. */
export function afterLine(crew: Crew, assignment: CrewAssignment): string | null {
  const waits = assignment.after.map((id) => crew.assignments.find((a) => a.id === id)).filter((a) => a !== undefined)
  return waits.length === 0 ? null : `after ${waits.map((a) => a.title).join(', ')}`
}

/**
 * What End asks about a crew (86h): who is at work, and what Undo gives back.
 * Always asked, whoever works.
 */
export function endCrewQuestion(crew: { members: number; working: number; leadStatus: SessionStatus }): string {
  const { members, working } = crew
  const lead = crew.leadStatus === 'working'
  if (members === 0) return `${lead ? 'The lead is working' : 'Nobody is working'}. Undo brings it back${lead ? ', but not the step that was cut off' : ''}.`
  const its = members === 1 ? 'its one member' : `its ${numberWord(members)} members`
  const some = working === members ? its : `${numberWord(working)} of ${its}`
  const now = lead && working > 0
    ? `The lead and ${some} are working.`
    : lead
      ? 'The lead is working.'
      : working > 0
        ? `${capital(some)} ${working === 1 ? 'is' : 'are'} working.`
        : `None of ${its} is working, and neither is the lead.`
  const all = members === 1 ? 'both sessions' : `all ${numberWord(members + 1)} sessions`
  return `${now} Undo brings ${all} back${lead || working > 0 ? ', but not the step that was cut off' : ''}.`
}

/** `Codemod author and Test writer are working.` */
export function workingLine(labels: readonly string[]): string {
  const list = labels.length < 3 ? labels.join(' and ') : `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`
  return `${list} ${labels.length === 1 ? 'is' : 'are'} working.`
}

/** `3h 48m`, `12m`, `40s`. */
export function workedFor(ms: number): string {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return `${Math.floor(ms / 1000)}s`
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

/** A call of one of the crew's own tools, as the transcript draws it (86b, 86j). */
export type CrewCall =
  /** `→ Assignment sent · Designer · Empty and error states` */
  | { kind: 'assigned'; to: string; title: string; text: string; planned: boolean }
  /** The block turned around: `to Developer answer`. `to` is null for the one above. */
  | { kind: 'said'; to: string | null; what: string; text: string }

const CREW_CALL = /^mcp__orbital__crew_(assign|send|report)$/

/** What the call says once it went through; null for any other call, and for one that was refused. */
export function crewCallOf(toolUse: ChatMessage, toolResult: ChatMessage | undefined): CrewCall | null {
  const name = CREW_CALL.exec(toolUse.toolName ?? '')?.[1]
  if (!name || !toolResult || toolResult.isError) return null
  const input = (toolUse.toolInput ?? {}) as Record<string, unknown>
  const words = (key: string): string => (typeof input[key] === 'string' ? input[key].trim() : '')
  const said = toolResult.text ?? ''
  if (name === 'assign') {
    const to = /^#\d+ went to (.+)\.$/.exec(said)?.[1]
    return { kind: 'assigned', to: to ?? words('role'), title: words('title'), text: words('text'), planned: to === undefined }
  }
  if (name === 'send') {
    const [, verb, to] = /^(Answered|Sent to) (.+)\.$/.exec(said) ?? []
    return { kind: 'said', to: to ?? words('member'), what: verb === 'Answered' ? 'answer' : 'message', text: words('text') }
  }
  const kind = words('kind')
  return { kind: 'said', to: null, what: kind === 'done' ? 'result' : kind, text: words('text') }
}

/**
 * The crew's one row about a plan limit (86j), for a lead that does not wait
 * itself: its own notice speaks for all of them otherwise.
 */
export function limitWaiters(crew: Crew, lead: Pick<ApiSession, 'limitWait'>): { resetsAt: string; line: string } | null {
  const waiting = crew.members.flatMap((m) => (m.session.limitWait ? [m.session.limitWait] : []))
  if (lead.limitWait || waiting.length === 0) return null
  const all = waiting.length === crew.members.length
  return {
    resetsAt: waiting.map((w) => w.resetsAt).sort().at(-1)!,
    line: all && waiting.length > 1 ? 'every member waits' : `${numberWord(waiting.length)} ${waiting.length === 1 ? 'member waits' : 'members wait'}`,
  }
}

/** What stands under a member read (86b, 86h MEMBER): a sentence, and what can be done. */
export interface MemberFoot {
  line: string
  /** Its request, to open at the lead. */
  opens: PendingDecision | null
  stops: boolean
  continues: boolean
}

/** `asleep`: the device the crew runs on is out of reach, by its name, and nothing is asked of it. */
export function memberFoot(member: Member, assignment: Pick<CrewAssignment, 'state'> | undefined, asleep: string | null = null): MemberFoot {
  if (asleep !== null) return { line: `${asleep} is asleep. Read only.`, opens: null, stops: false, continues: false }
  const { state, path, session } = member
  const working = state === 'working' || state === 'waiting'
  const through = path.slice(0, -1)
  return {
    line: state === 'waiting'
      ? 'Its request is above the lead’s composer.'
      : `You write to the lead, who passes it on${through.length > 0 ? ` through ${through.join(' and ')}` : ''}.`,
    opens: state === 'waiting' ? (session.pendingDecision ?? null) : null,
    stops: working,
    continues: !working && state !== 'ended' && assignment?.state === 'stopped',
  }
}
