import { describe, expect, it } from 'vitest'
import { crewBoard, crewRequests, crewState, endCrewQuestion, keepUnchanged, leadBadge, type Crew } from '../lib/crew'
import { isListable } from '../lib/harnessSession'
import { contextMenuGroups } from '../lib/sessionContextMenu'
import type { ApiSession } from '../lib/types'

type Summary = NonNullable<ApiSession['crew']>
const summary = (over: Partial<Summary> = {}): Summary =>
  ({ members: 3, working: 0, waiting: 0, paused: null, leadStatus: 'idle', rev: 1, ...over })
const lead = (crew: Partial<Summary> = {}, over: Partial<ApiSession> = {}): ApiSession =>
  ({ id: 'lead', title: 'Checkout', source: 'web', provider: 'claude', status: 'idle', subagents: [], crew: summary(crew), ...over }) as ApiSession

describe('crewState', () => {
  it('runs while a member works, also with something waiting', () => {
    expect(crewState(lead({ working: 1, waiting: 1 }, { status: 'needs_input' }))).toMatchObject({ running: true, pill: 'needs_input' })
  })
  it('says a pause instead of what was there last, but never over a request', () => {
    expect(crewState(lead({ paused: 'user' as Summary['paused'] }))).toMatchObject({ paused: true, pill: null })
    expect(crewState(lead({ paused: 'user' as Summary['paused'], waiting: 1 }, { status: 'needs_input' })).paused).toBe(false)
  })
})

describe('leadBadge', () => {
  it('waits for its members only while it rests and they are busy', () => {
    expect(leadBadge('done', summary({ working: 2 }))).toBe('waiting')
    expect(leadBadge('working', summary({ working: 2 }))).toBe('working')
    expect(leadBadge('done', summary())).toBe('done')
    expect(leadBadge('done', summary({ working: 2, paused: 'user' as Summary['paused'] }))).toBe('done')
  })
  it('waits for the user under its first proposal', () => {
    expect(leadBadge('done', summary({ proposed: true, members: 0, waiting: 1 }))).toBe('needs_input')
  })
})

describe('endCrewQuestion', () => {
  it('counts who works, and says so when nobody does', () => {
    expect(endCrewQuestion(summary({ members: 10, working: 5, leadStatus: 'working' })))
      .toBe('The lead and five of its ten members are working. Undo brings all eleven sessions back, but not the step that was cut off.')
    expect(endCrewQuestion(summary({ members: 2 })))
      .toBe('None of its two members is working, and neither is the lead. Undo brings all three sessions back.')
    expect(endCrewQuestion(summary({ members: 1, working: 1 })))
      .toBe('Its one member is working. Undo brings both sessions back, but not the step that was cut off.')
  })
})

const role = { access: 'write' } as Crew['members'][number]['role']
const member = (id: string, parentId: string, over: object = {}) =>
  ({ session: { id, subagents: [], pendingDecision: null }, parentId, role, label: id, path: [id], state: 'working', place: 'shared', assignmentId: null, ...over }) as unknown as Crew['members'][number]
const crewOf = (members: Crew['members'], assignments: object[] = []) =>
  ({ leadId: 'lead', members, assignments, proposals: [] }) as unknown as Crew

describe('crewRequests', () => {
  it('queues by when each asked, and leaves out an ended member', () => {
    const asks = (id: string, createdAt: number, state = 'waiting') =>
      member(id, 'lead', { state, session: { id, subagents: [], pendingDecision: { id: `d-${id}`, createdAt } } })
    expect(crewRequests(crewOf([asks('late', 9), asks('gone', 1, 'ended'), asks('early', 3)])).map((r) => r.member.session.id)).toEqual(['early', 'late'])
  })
})

describe('keepUnchanged', () => {
  const read = (state = 'working') => crewOf([member('a', 'lead'), member('b', 'lead', { state })])
  it('keeps each member that says the same, and the crew when all do', () => {
    const held = read()
    expect(keepUnchanged(held, read())).toBe(held)
    const next = keepUnchanged(held, read('done'))
    expect(next.members[0]).toBe(held.members[0])
    expect(next.members[1]).toMatchObject({ state: 'done' })
  })
  it('sees a member go, and a change outside the members', () => {
    const held = read()
    expect(keepUnchanged(held, crewOf([member('a', 'lead')])).members).toHaveLength(1)
    expect(keepUnchanged(held, { ...read(), assignments: [{ id: 1 }] } as unknown as Crew).assignments).toHaveLength(1)
  })
})

describe('crewBoard', () => {
  it('parts what runs, what is planned and what is done', () => {
    const a = (id: number, state: string, memberId: string | null) => ({ id, state, memberId, parentId: 'lead', title: `#${id}`, after: [], openedAt: id, closedAt: null })
    const board = crewBoard(crewOf([member('dev', 'lead', { assignmentId: 1 })], [a(1, 'open', 'dev'), a(2, 'planned', null), a(3, 'done', 'dev')]))
    const ids = (rows: { assignment: { id: number } }[]) => rows.map((r) => r.assignment.id)
    expect([ids(board.now), ids(board.next), ids(board.done)]).toEqual([[1], [2], [3]])
  })
})

describe('the session menu of a lead', () => {
  const actions = (crew: 'leads' | 'can' | null, crewOnMap = false, provider = 'claude') =>
    contextMenuGroups(lead({}, { provider, capabilities: { crew: true } }), { offline: false, detachable: false, worktree: true, forks: true, crew, crewOnMap }).flat().map((r) => r.action)
  it('keeps what would take the crew its lead or its folder out of it', () => {
    const shown = actions('leads', true)
    for (const gone of ['clear', 'handoff', 'move-to-repo', 'remove-worktree', 'make-crew']) expect(shown).not.toContain(gone)
    expect(shown).toEqual(expect.arrayContaining(['show-crew', 'pause-crew', 'fork', 'end']))
  })
  it('asks no crew of an unknown agent to pause', () => {
    expect(actions('leads', false, 'grok')).not.toContain('pause-crew')
  })
  it('offers to make a crew only of a session that can lead one', () => {
    expect(actions('can')).toContain('make-crew')
    expect(actions(null)).not.toContain('make-crew')
  })
})

describe('isListable', () => {
  it('lists a member once it answers to no lead', () => {
    expect(isListable({ purpose: 'crew_member', crewLeadId: 'lead' })).toBe(false)
    expect(isListable({ purpose: 'crew_member' })).toBe(true)
    expect(isListable({ purpose: 'harness_draft' })).toBe(false)
  })
})
