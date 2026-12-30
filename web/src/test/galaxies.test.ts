import { describe, expect, it } from 'vitest'
import { endGroupQuestion, groupHoverLine, groupState, groupedRows, groupsOf, majorityTag } from '../lib/galaxies'
import type { ApiSession } from '../lib/types'

const session = (id: string, over: Partial<ApiSession> = {}): ApiSession =>
  ({ id, title: id, cwd: '/p', source: 'web', status: 'idle', tagIds: [], subagents: [], galaxy: { id: 'g', name: 'checkout' }, ...over }) as ApiSession
const working = (id: string) => session(id, { status: 'working' })
const done = (id: string) => session(id, { status: 'needs_input' })
const asking = (id: string) => session(id, { status: 'needs_input', pendingDecision: { kind: 'question' } } as unknown as Partial<ApiSession>)
const byId = (...list: ApiSession[]) => Object.fromEntries(list.map((s) => [s.id, s]))
const on = { galaxies_enabled: 'true' }

describe('groupsOf', () => {
  it('counts only this device’s sessions that have not ended, and shows no group of one', () => {
    const a = session('a')
    const b = session('b')
    expect(groupsOf(byId(a, b), {}).size).toBe(0)
    expect(groupsOf(byId(b, a), on).get('g')?.sessions).toEqual([a, b])
    expect(groupsOf(byId(a, { ...b, status: 'ended' }), on).size).toBe(0)
    expect(groupsOf(byId(a, { ...b, machine: { id: 'm', name: 'box' } } as ApiSession), on).size).toBe(0)
  })
})

describe('groupState', () => {
  it('says who waits beside what runs, and a result only when none waits', () => {
    expect(groupState([asking('a'), working('b'), done('c')])).toMatchObject({ word: 'needs_input', pill: 'needs_input', running: true })
    expect(groupState([working('b'), done('c')])).toMatchObject({ word: 'working', pill: 'done', running: true })
    expect(groupState([session('a'), done('c')])).toMatchObject({ word: 'done', pill: 'done', running: false })
    expect(groupState([session('a')])).toMatchObject({ word: 'idle', pill: null, running: false })
  })
  it('reads out on hover', () => {
    expect(groupHoverLine([asking('a'), working('b'), working('c'), done('d')])).toBe('4 sessions · 1 needs input · 2 working')
    expect(groupHoverLine([done('a'), done('b')])).toBe('2 sessions · done')
    expect(groupHoverLine([done('a'), session('b')])).toBe('2 sessions · 1 done')
  })
})

it('endGroupQuestion has a word for all of them', () => {
  expect(endGroupQuestion([working('a'), working('b')])).toMatch(/^Both of its sessions are working\. Undo brings both back/)
  expect(endGroupQuestion([asking('a'), asking('b'), asking('c')])).toMatch(/^All three of its sessions wait for you\./)
})

it('endGroupQuestion says what is cut off and what is left alone', () => {
  expect(endGroupQuestion([working('a'), working('b'), asking('c'), done('d'), session('e')])).toBe(
    'Two of its five sessions are working and one waits for you. Undo brings all five back, but not the step that was cut off.',
  )
  expect(endGroupQuestion([session('a'), session('b')])).toBe('None of its two sessions is working. Undo brings both back.')
  expect(endGroupQuestion([working('a'), session('b', { source: 'terminal' })])).toBe(
    'Its one session is working. Undo brings it back, but not the step that was cut off. One more runs in a terminal and is left alone.',
  )
})

it('majorityTag takes the most common, the first on a tie', () => {
  const tag = (s: ApiSession) => s.tagIds[0] ?? null
  expect(majorityTag([session('a', { tagIds: [2] }), session('b', { tagIds: [1] }), session('c', { tagIds: [1] })], tag)).toBe(1)
  expect(majorityTag([session('a', { tagIds: [2] }), session('b', { tagIds: [1] })], tag)).toBe(2)
  expect(majorityTag([session('a')], tag)).toBeNull()
})

it('groupedRows puts a group where its first session stood', () => {
  const a = session('a')
  const lone = session('x', { galaxy: null })
  const b = session('b')
  const rows = groupedRows([a, lone, b], groupsOf(byId(a, b, lone), on))
  expect(rows.map((r) => (r.kind === 'group' ? r.sessions.map((s) => s.id) : r.session.id))).toEqual([['a', 'b'], 'x'])
})
