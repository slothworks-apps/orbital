import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, configureApi, defaultApiFetch } from '../lib/api'
import type { Crew } from '../lib/crew'
import * as socket from '../lib/socket'
import type { ApiSession, ChatMessage, PendingDecision } from '../lib/types'
import { followMember, loadOlderOfMember, readCrew, seat, useCrewStore } from '../store/crew'
import { useOrbital } from '../store/store'

const crewOf = (over: object = {}) =>
  ({ leadId: 'lead', crew: {}, members: [], assignments: [], proposals: [], ...over }) as unknown as Crew
const row = (id: string): ChatMessage => ({ id, role: 'assistant', text: id })
const lead = (over: Partial<ApiSession> = {}) =>
  ({ id: 'lead', status: 'idle', subagents: [], tagIds: [], crew: { members: 1, rev: 1 }, ...over }) as unknown as ApiSession
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

let tell: (frame: unknown) => void
let released = 0

beforeEach(() => {
  released = 0
  vi.spyOn(socket, 'getSocket').mockReturnValue({
    subscribe: (_topic: string, fn: (frame: unknown) => void) => {
      tell = fn
      return () => void released++
    },
  } as unknown as ReturnType<typeof socket.getSocket>)
  useOrbital.setState({ sessions: { lead: lead() }, pendingDecisions: {} })
})
afterEach(() => {
  useOrbital.setState({ sessions: {}, pendingDecisions: {} })
  useCrewStore.setState({ views: {}, messages: {}, answers: {}, openRequest: {} })
  vi.restoreAllMocks()
})

describe('readCrew', () => {
  it('reads once for a rev however many views ask, and again for a newer one', async () => {
    const read = vi.spyOn(api, 'crew').mockResolvedValue(crewOf())
    await Promise.all([readCrew('lead', 11), readCrew('lead', 11)])
    await readCrew('lead', 11)
    expect(read).toHaveBeenCalledTimes(1)
    await readCrew('lead', 12)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('asks again for the same rev after a read that failed', async () => {
    const read = vi.spyOn(api, 'crew').mockRejectedValueOnce(new Error('down')).mockResolvedValue(crewOf())
    await readCrew('lead', 21)
    await readCrew('lead', 21)
    expect(read).toHaveBeenCalledTimes(2)
  })
})

describe('a crew that is over', () => {
  const decision = { id: 'd', kind: 'question', createdAt: 1, input: {} } as unknown as PendingDecision
  const held = () => seat(crewOf({ members: [{ session: { id: 'm', subagents: [], pendingDecision: decision }, state: 'waiting' }] }))

  it('goes with its lead, and its members’ requests with it', () => {
    held()
    useCrewStore.setState({ openRequest: { lead: 'd' } })
    expect(useOrbital.getState().pendingDecisions.m).toBe(decision)
    useOrbital.setState({ sessions: { lead: lead({ status: 'ended' }) } })
    expect(useCrewStore.getState()).toMatchObject({ views: {}, openRequest: {} })
    expect(useOrbital.getState().pendingDecisions).toEqual({})
  })

  it('leaves a request to a member that became a session of its own', () => {
    held()
    useOrbital.setState({ sessions: { lead: lead({ crew: undefined }), m: { ...lead({ crew: undefined }), id: 'm' } } })
    expect(useCrewStore.getState().views).toEqual({})
    expect(useOrbital.getState().pendingDecisions.m).toBe(decision)
  })
})

describe('followMember', () => {
  const texts = () => useCrewStore.getState().messages.m?.rows.map((m) => m.text)

  it('puts what came during the first read after it, once, and appends the rest without reading', async () => {
    const read = vi.spyOn(api, 'crewMemberMessages').mockResolvedValue([row('1'), row('2')])
    const member = followMember('lead', 'm')
    const first = member.read()
    tell({ event: 'message', message: row('2') })
    tell({ event: 'message', message: row('3') })
    await first
    await settle()
    expect(texts()).toEqual(['1', '2', '3'])
    read.mockClear()
    tell({ event: 'message', message: row('4') })
    tell({ event: 'message', message: row('4') })
    expect(texts()).toEqual(['1', '2', '3', '4'])
    expect(read).not.toHaveBeenCalled()
    // A reread whose page was taken before a message keeps the message.
    read.mockResolvedValue([row('3'), row('4')])
    const second = member.read()
    tell({ event: 'message', message: row('5') })
    await second
    expect(texts()).toEqual(['1', '2', '3', '4', '5'])
    member.close()
    expect(released).toBe(1)
    expect(useCrewStore.getState().messages).toEqual({})
  })

  it('reads again once a member with nothing yet says something', async () => {
    const read = vi.spyOn(api, 'crewMemberMessages').mockResolvedValueOnce([]).mockResolvedValue([row('prompt'), row('1')])
    const member = followMember('lead', 'm')
    await member.read()
    tell({ event: 'message', message: row('1') })
    await settle()
    expect(read).toHaveBeenCalledTimes(2)
    expect(texts()).toEqual(['prompt', '1'])
    member.close()
  })

  it('puts an older page above what is held', async () => {
    const read = vi.spyOn(api, 'crewMemberMessages').mockResolvedValueOnce([row('3')]).mockResolvedValueOnce([row('1'), row('2')]).mockResolvedValue([])
    const member = followMember('lead', 'm')
    await member.read()
    expect(await loadOlderOfMember('lead', 'm')).toBe(2)
    expect(read).toHaveBeenLastCalledWith('lead', 'm', '3')
    expect(texts()).toEqual(['1', '2', '3'])
    expect(await loadOlderOfMember('lead', 'm')).toBe(0)
    member.close()
  })
})

describe('what the phone asks for', () => {
  afterEach(() => configureApi({ fetch: defaultApiFetch, crewBrief: false, crewMemberPageSize: null }))

  it('takes a crew in brief and a member by the page', async () => {
    const fetch = vi.fn(async (_url: string) => new Response('{"messages":[]}'))
    configureApi({ fetch: fetch, crewBrief: true, crewMemberPageSize: 40 })
    await api.crew('lead')
    await api.crewMemberMessages('lead', 'm', 'x')
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      '/api/sessions/lead/crew?brief=1', '/api/sessions/lead/crew/members/m/messages?limit=40&before=x',
    ])
  })
})
