import { afterEach, describe, expect, it, vi } from 'vitest'
import { GALAXIES_ENABLED_KEY } from '../lib/galaxies'
import { CREW_ENABLED_KEY, type Crew, type Member } from '../lib/crew'
import type { ApiSession, PendingDecision } from '../lib/types'
import { crewListLine, crewReason, landsOn, listedMembers, shownCrew } from '../mobile/crew/model'
import { foldGroups } from '../mobile/groupRows'
import { withoutLeaving } from '../mobile/menu/sessionMenu'
import { takeMacCrewSetting, takeMacGalaxiesSetting } from '../mobile/questionSetting'
import { groupSessions } from '../mobile/sessionList'
import { back, initialMobileState, push, useMobile } from '../mobile/state'
import { TRANSCRIPT_PAGE_SIZE } from '../mobile/constants'
import { withMemberPage } from '../mobile/transport/memberPage'
import { MAC_FEATURES } from '../mobile/version'
import { useOrbital } from '../store/store'

function session(id: string, patch: Partial<ApiSession> = {}): ApiSession {
  return {
    id, cwd: `/w/${id}`, title: id, firstAt: 1, lastAt: 1, messageCount: 1, source: 'web', permissionMode: null,
    model: null, resolvedModel: null, tagIds: [], status: 'idle', subagents: [], ...patch,
  }
}
const question: PendingDecision = { id: 'q', kind: 'question', createdAt: 1, input: { questions: [] } }
const summary = (patch: Partial<NonNullable<ApiSession['crew']>> = {}): NonNullable<ApiSession['crew']> =>
  ({ members: 10, working: 0, waiting: 0, paused: null, leadStatus: 'idle', rev: 1, ...patch })

describe('foldGroups', () => {
  const galaxy = { id: 'g', name: 'Launch' }
  const on = { [GALAXIES_ENABLED_KEY]: 'true' }
  const asks = session('asks', { galaxy, status: 'needs_input', pendingDecision: question })
  const works = session('works', { galaxy, status: 'working', tagIds: [1] })
  const alone = session('alone', { status: 'working', lastAt: 9 })
  const fold = (sessions: ApiSession[], settings: Record<string, string> = on, tagIds: number[] = []) =>
    foldGroups(groupSessions(sessions, tagIds), sessions, settings)
      .map(({ key, rows }) => [key, ...rows.map((r) => (r.kind === 'group' ? `${r.name}: ${r.sessions.map((s) => s.id).join()}` : r.session.id))])

  it('stands a group in the most urgent section one of it is in, and takes the others there', () => {
    expect(fold([works, alone, asks])).toEqual([['input', 'Launch: asks,works'], ['working', 'alone']])
  })

  it('drops the section a group left empty', () => {
    expect(fold([works, asks])).toEqual([['input', 'Launch: asks,works']])
  })

  it('is one row under a tag filter that leaves a single session of it', () => {
    expect(fold([works, asks], on, [1])).toEqual([['working', 'Launch: works']])
  })

  it('leaves the list alone with groups off, one session left, or an ended one', () => {
    expect(fold([works, asks], {})).toEqual([['input', 'asks'], ['working', 'works']])
    const ended = { ...asks, status: 'ended' as const, pendingDecision: null }
    expect(fold([works, ended])).toEqual([['working', 'works'], ['ended', 'asks']])
  })
})

describe('listedMembers', () => {
  const member = (id: string, parentId: string, state: Member['state']) => ({ session: session(id), parentId, state }) as Member
  const order = (members: Member[]) => listedMembers({ leadId: 'lead', members } as Crew).map((m) => m.session.id)

  it('lifts who waits to the top with the whole branch it belongs to', () => {
    expect(order([
      member('designer', 'lead', 'working'),
      member('developer', 'lead', 'working'),
      member('tester', 'developer', 'waiting'),
      member('reviewer', 'lead', 'waiting'),
    ])).toEqual(['developer', 'tester', 'reviewer', 'designer'])
  })
})

describe('a crew in the list', () => {
  const git = { ref: 'feat/upgrade', detached: false, worktree: false, defaultBranch: false }

  it('says what waits before it says where it works', () => {
    expect(crewListLine(session('a', { status: 'needs_input', git, crew: summary({ waiting: 1 }) }))).toBe('crew · 10 members · needs your OK')
    expect(crewListLine(session('a', { status: 'working', git, crew: summary({ working: 1 }) }))).toBe('crew · 10 members · feat/upgrade')
    expect(crewListLine(session('a', { status: 'idle', git, crew: summary({ paused: 'user' }) }))).toBe('crew · 10 members · paused')
    expect(crewListLine(session('a'))).toBeNull()
  })

  it('keeps a session that only proposes a crew an ordinary row with a reason', () => {
    const proposes = session('a', { status: 'needs_input', crew: summary({ members: 0, waiting: 1 }) })
    expect(crewListLine(proposes)).toBeNull()
    expect(crewReason(proposes)).toBe('Proposes a crew · needs your OK')
    expect(crewReason({ ...proposes, pendingDecision: question })).toBeNull()
  })
})

describe('shownCrew', () => {
  const read = (crew: unknown) => ({ leadId: 'a', crew, members: [], proposals: [] }) as unknown as Crew

  it('forgets a crew its Mac no longer names, and keeps a refused proposal', () => {
    expect(shownCrew({ crew: summary() }, read({}))).toBeDefined()
    expect(shownCrew({}, read({}))).toBeUndefined()
    expect(shownCrew({}, read(null))).toBeDefined()
  })
})

describe('getting to a crew', () => {
  it('opens a member at its lead', () => {
    expect(landsOn(session('m', { crewLeadId: 'lead' }))).toBe('lead')
    expect(landsOn(session('s'))).toBe('s')
  })

  it('goes back from a member to the members, and from them to the lead', () => {
    const lead = { ...initialMobileState, screen: 'session' as const, sessionId: 'lead' }
    const list = { ...lead, ...push(lead, { kind: 'crew', sessionId: 'lead' }) }
    const member = { ...list, ...push(list, { kind: 'member', sessionId: 'lead', memberId: 'm' }) }
    const once = { ...member, ...(back(member) as object) }
    expect(once.screen).toBe('crew')
    expect(back(once)).toMatchObject({ screen: 'session', pushed: [] })
  })
})

describe('what the phone asks a Mac about crews', () => {
  afterEach(() => {
    takeMacCrewSetting(false)
    takeMacGalaxiesSetting(false)
    useMobile.setState({ macVersion: null })
  })

  it('takes the Crew switch only from a Mac that serves crews', () => {
    useMobile.setState({ macVersion: '0.57.0' })
    takeMacCrewSetting(true)
    takeMacGalaxiesSetting(true)
    expect(useOrbital.getState().settings).not.toHaveProperty(CREW_ENABLED_KEY)
    expect(useOrbital.getState().settings[GALAXIES_ENABLED_KEY]).toBe('true')
    useMobile.setState({ macVersion: MAC_FEATURES.crew })
    takeMacCrewSetting(true)
    expect(useOrbital.getState().settings[CREW_ENABLED_KEY]).toBe('true')
  })

  it("bounds a member's conversation and nothing else", async () => {
    const fetch = vi.fn(async (_input: string) => new Response())
    const paged = withMemberPage(fetch)
    await paged('/api/sessions/a/crew/members/m/messages')
    await paged('/api/sessions/a/crew')
    await paged('/api/sessions/a/messages')
    expect(fetch.mock.calls.map(([input]) => input)).toEqual([
      `/api/sessions/a/crew/members/m/messages?limit=${TRANSCRIPT_PAGE_SIZE}`, '/api/sessions/a/crew', '/api/sessions/a/messages',
    ])
  })

  it('offers a lead nothing that would leave its members alone', () => {
    expect(withoutLeaving(['rename', 'fork', 'handoff', 'move-to-repo', 'clear', 'end'])).toEqual(['rename', 'fork', 'end'])
  })
})
