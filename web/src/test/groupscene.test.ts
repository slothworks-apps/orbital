import { describe, expect, it } from 'vitest'
import type { ApiSession, Tag } from '../lib/types'
import { buildSceneModel, groupBodyId, type GroupView } from '../map/sceneModel'
import { useOrbital } from '../store/store'

const NOW = 1_000_000
const galaxy = { id: 'g', name: 'checkout' }
const session = (id: string, over: Partial<ApiSession> = {}): ApiSession =>
  ({ id, title: id, cwd: '/p', source: 'web', status: 'idle', tagIds: [1], subagents: [], messageCount: 1, firstAt: 1, lastAt: 1, galaxy, ...over }) as ApiSession
const tags = [
  { id: 1, name: 'work', hue: 210, is_default: 1 },
  { id: 2, name: 'home', hue: 60, is_default: 0 },
] as Tag[]

function scene(list: ApiSession[], view: GroupView, over: { settings?: Record<string, string>; leavingSince?: Record<string, number>; search?: string } = {}) {
  const base = useOrbital.getState()
  return buildSceneModel(
    {
      ...base,
      sessions: Object.fromEntries(list.map((s) => [s.id, s])),
      order: list.map((s) => s.id),
      tags,
      sessionsTotal: list.length + 5,
      settings: over.settings ?? { galaxies_enabled: 'true' },
      leavingSince: over.leavingSince ?? {},
      ui: { ...base.ui, search: over.search ?? '' },
    },
    NOW,
    [],
    null,
    [],
    view,
  )
}

describe('groups in the scene', () => {
  const list = [session('a'), session('b', { tagIds: [2] }), session('c', { tagIds: [2] }), session('d', { galaxy: null })]

  it('folds a group into one body in its majority tag, and changes no count', () => {
    const flat = scene(list, 'none')
    const folded = scene(list, 'map')
    expect(folded.planets.map((p) => p.session.id)).toEqual(['d'])
    expect(folded.groups).toMatchObject([{ bodyId: groupBodyId('g'), tagId: 2, leaving: false }])
    expect(folded.labels.find((l) => l.tagId === 2)?.text).toBe('HOME · 3')
    expect(folded.counts).toEqual(flat.counts)
    expect(folded.hole.count).toBe(flat.hole.count)
  })

  it('draws them apart while the feature is off, and down to one session', () => {
    expect(scene(list, 'map', { settings: {} }).planets).toHaveLength(4)
    expect(scene([session('a'), session('b', { status: 'ended' })], 'map').groups).toEqual([])
  })

  it('shows only its sessions inside, in their own hues and with no tag label', () => {
    const inside = scene(list, { inside: 'g' })
    expect(inside.planets.map((p) => [p.session.id, p.hue]).sort()).toEqual([['a', 210], ['b', 60], ['c', 60]])
    expect(inside.labels).toEqual([])
  })

  it('lets a group ended as a whole fade out as one body', () => {
    const ended = [session('a', { status: 'ended' }), session('b', { status: 'ended' })]
    const model = scene(ended, 'map', { leavingSince: { a: NOW - 10, b: NOW - 10 } })
    expect(model.groups).toMatchObject([{ leaving: true }])
    expect(model.planets).toEqual([])
  })

  it('mutes the body only when the search finds nobody in it', () => {
    expect(scene(list, 'map', { search: 'a' }).groups[0].muted).toBe(false)
    expect(scene(list, 'map', { search: 'zzz' }).groups[0].muted).toBe(true)
  })
})

describe('a crew on the map', () => {
  const crew = { members: 2, working: 1, waiting: 0, paused: null, leadStatus: 'idle' as const, rev: 1 }
  const on = { settings: { crew_enabled: 'true', galaxies_enabled: 'false' } }

  it('is one body under its lead\'s own id', () => {
    const model = scene([session('lead', { galaxy: undefined, crew }), session('other', { galaxy: undefined })], 'map', on)
    expect(model.groups.map((g) => [g.bodyId, g.crew?.id, g.state.running])).toEqual([['lead', 'lead', true]])
    expect(model.planets.map((p) => p.session.id)).toEqual(['other'])
  })

  it('stays a planet while it only proposes one, and with crews off', () => {
    const proposing = session('lead', { galaxy: undefined, crew: { ...crew, proposed: true, members: 0 } })
    expect(scene([proposing], 'map', on).groups).toEqual([])
    expect(scene([session('lead', { galaxy: undefined, crew })], 'map', { settings: { galaxies_enabled: 'false' } }).groups).toEqual([])
  })

  it('from the inside shows the lead and its members that have not ended', () => {
    const member = (id: string, state: string) => ({ session: session(id, { galaxy: undefined, crewLeadId: 'lead' }), label: `Role ${id}`, parentId: 'lead', state })
    const read = { leadId: 'lead', members: [member('a', 'working'), member('b', 'ended')], assignments: [], proposals: [] }
    const model = scene([session('lead', { galaxy: undefined, crew })], { leadId: 'lead', crew: read as never, memberId: null }, on)
    expect(model.planets.map((p) => p.session.title)).toEqual(['lead', 'Role a'])
    expect(model.groups).toEqual([])
  })
})
