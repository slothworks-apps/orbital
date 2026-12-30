import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  OFFLINE_HIDES_KEY, hidesByDevice, isHiddenOffline, offersHide, offlineHides, withDeviceShown, withHidden, withHideUndone,
} from '../lib/offlineHides'
import type { ApiSession, GroupMember } from '../lib/types'
import { buildSceneModel } from '../map/sceneModel'
import { MAP_LEAVE_GRACE_MS, mapSessions, useOrbital, visibleSessions } from '../store/store'
import { askToHide, hideDeviceOf, hideSession, showDevice } from '../store/offlineHides'
import { api } from '../lib/api'

const machine = (over: Partial<NonNullable<ApiSession['machine']>> = {}) => ({
  id: 'air', name: 'Air', kind: 'desktop', os: 'macOS', online: false, asOf: 1_000, ...over,
})

function session(id: string, over: Partial<ApiSession> = {}): ApiSession {
  return {
    id, cwd: '/p', title: id, firstAt: 1, lastAt: 100, messageCount: 1, source: 'web', permissionMode: null,
    model: null, resolvedModel: null, tagIds: [1], status: 'idle', subagents: [], machine: machine(), ...over,
  }
}

const byId = (...list: ApiSession[]) => Object.fromEntries(list.map((s) => [s.id, s]))
const stored = (value: string) => ({ [OFFLINE_HIDES_KEY]: value })
const member = { id: 'air', name: 'Air', kind: 'desktop', os: 'macOS', self: false, state: 'offline', tooOld: false } as GroupMember

describe('a hide', () => {
  const all = byId(session('a'), session('b'))
  const hides = offlineHides(stored(withHidden({}, all, { session: 'a' }, 5_000)))

  it('holds while the device stays away, for that session only', () => {
    expect(isHiddenOffline(all.a, hides)).toBe(true)
    expect(isHiddenOffline(all.b, hides)).toBe(false)
  })

  it('is over once the device is back, and stays over when it leaves again', () => {
    expect(isHiddenOffline(session('a', { machine: machine({ online: true, asOf: null }) }), hides)).toBe(false)
    expect(isHiddenOffline(session('a', { machine: machine({ asOf: 9_000 }) }), hides)).toBe(false)
  })

  it('holds although the clock reads earlier than the device was last heard from', () => {
    const late = byId(session('a', { machine: machine({ asOf: 9_000 }) }))
    expect(isHiddenOffline(late.a, offlineHides(stored(withHidden({}, late, { session: 'a' }, 5_000))))).toBe(true)
  })

  it('reads a broken setting as nothing hidden', () => {
    for (const raw of ['', 'nope', 'null', '[]', '{"sessions":{"a":"x"},"devices":3}']) {
      expect(isHiddenOffline(all.a, offlineHides(stored(raw)))).toBe(false)
    }
  })

  it('undone for the device leaves what was hidden on its own; shown from the chip leaves nothing', () => {
    const one = stored(withHidden({}, all, { session: 'a' }, 5_000))
    const both = stored(withHidden(one, all, { device: 'air' }, 6_000))
    expect(hidesByDevice(all, offlineHides(both))).toEqual({ air: { count: 2, all: true } })
    expect(hidesByDevice(all, offlineHides(stored(withHideUndone(both, all, { device: 'air' }))))).toEqual({ air: { count: 1, all: false } })
    expect(hidesByDevice(all, offlineHides(stored(withDeviceShown(both, all, 'air'))))).toEqual({})
  })

  it('counts as the whole device once nothing live is left, ended sessions apart', () => {
    const some = byId(session('a'), session('b'), session('old', { status: 'ended' }))
    const one = stored(withHidden({}, some, { session: 'a' }, 5_000))
    const two = stored(withHidden(one, some, { session: 'b' }, 5_000))
    expect(hidesByDevice(some, offlineHides(two))).toEqual({ air: { count: 2, all: true } })
    expect(hidesByDevice(some, offlineHides(stored(withHidden({}, some, { device: 'air' }, 5_000))))).toEqual({ air: { count: 2, all: true } })
  })

  it('that is over is dropped at the next write; one whose session is not here stays for a while', () => {
    const old = stored(JSON.stringify({ sessions: { a: 500, gone: 500 }, devices: { other: 500 } }))
    expect(JSON.parse(withHidden(old, all, { session: 'b' }, 5_000)))
      .toEqual({ sessions: { b: 5_000, gone: 500 }, devices: { other: 500 } })
    const later = 365 * 24 * 60 * 60 * 1000
    expect(JSON.parse(withHidden(old, all, { session: 'b' }, later))).toEqual({ sessions: { b: later }, devices: {} })
  })
})

describe('offersHide', () => {
  it('is for a live session on an offline device that has a chip', () => {
    expect(offersHide(session('a'), [member])).toBe(true)
    expect(offersHide(session('a', { status: 'ended' }), [member])).toBe(false)
    expect(offersHide(session('a', { machine: machine({ online: true }) }), [member])).toBe(false)
    expect(offersHide(session('a', { machine: undefined }), [member])).toBe(false)
    expect(offersHide(session('a'), [])).toBe(false)
  })
})

describe('hiding from the map and the sidebar', () => {
  const initial = useOrbital.getState()
  beforeEach(() => {
    vi.spyOn(api, 'getSettings').mockResolvedValue({})
    vi.spyOn(api, 'patchSettings').mockReset().mockResolvedValue({ ok: true })
    useOrbital.setState({
      ...initial,
      sessions: byId(session('a'), session('b'), session('old', { status: 'ended' }), session('mine', { machine: undefined })),
      remote: { group: { members: [member] } } as unknown as typeof initial.remote,
      tags: [{ id: 1, name: 'Work', hue: 200, builtin: false }] as unknown as typeof initial.tags,
      ui: { ...initial.ui, selectedId: 'a' },
    }, true)
  })
  const listed = () => visibleSessions(useOrbital.getState()).map((s) => s.id).sort()
  const later = () => Date.now() + MAP_LEAVE_GRACE_MS + 1

  it('asks which when the device has more than one, and hides its only one at once', () => {
    askToHide('a')
    expect(useOrbital.getState().ui.dialog).toBe('hide')
    expect(listed()).toContain('a')
    useOrbital.getState().setDialog(null)
    hideSession('b')
    askToHide('a')
    expect(useOrbital.getState().ui.dialog).toBeNull()
    expect(listed()).toEqual(['mine', 'old'])
  })

  it('fades a hidden session out in place, then gives its place up', () => {
    hideSession('a')
    const state = useOrbital.getState()
    expect(state.ui.selectedId).toBeNull()
    expect(buildSceneModel(state, Date.now()).planets.find((p) => p.session.id === 'a')?.leaving).toBe(true)
    expect(mapSessions(state, later()).map((s) => s.id).sort()).toEqual(['b', 'mine'])
  })

  it('fades only what stood on the map, not what was already off it', () => {
    hideSession('b')
    useOrbital.setState({ leavingSince: {} })
    hideDeviceOf('a')
    expect(Object.keys(useOrbital.getState().leavingSince)).toEqual(['a'])
  })

  it('hides a whole device with its history, and its chip or its return brings it back', () => {
    hideDeviceOf('a')
    expect(listed()).toEqual(['mine'])
    showDevice('air')
    expect(listed()).toEqual(['a', 'b', 'mine', 'old'])
    hideDeviceOf('a')
    useOrbital.getState().applySessionsEvent({ event: 'machine', machine: machine({ online: true, asOf: null }) })
    expect(listed()).toEqual(['a', 'b', 'mine', 'old'])
  })

  it('Undo brings back what the step hid and the panel it closed, unless another is open', () => {
    hideSession('a')
    useOrbital.getState().toast?.action?.run()
    expect(listed()).toContain('a')
    expect(useOrbital.getState().ui.selectedId).toBe('a')
    hideSession('a')
    useOrbital.setState((s) => ({ ui: { ...s.ui, selectedId: 'mine' } }))
    useOrbital.getState().toast?.action?.run()
    expect(useOrbital.getState().ui.selectedId).toBe('mine')
  })

  it('saves onto what another window hid meanwhile, and shows that too', async () => {
    vi.mocked(api.getSettings).mockResolvedValue(stored(withHidden({}, useOrbital.getState().sessions, { session: 'b' }, 5_000)))
    hideSession('a')
    await vi.waitFor(() => expect(listed()).toEqual(['mine', 'old']))
    const saved = vi.mocked(api.patchSettings).mock.calls[0][0][OFFLINE_HIDES_KEY]
    expect(Object.keys(JSON.parse(saved).sessions).sort()).toEqual(['a', 'b'])
  })

  it('shows it again when the save fails', async () => {
    vi.mocked(api.patchSettings).mockRejectedValueOnce(new Error('down'))
    hideSession('a')
    await vi.waitFor(() => expect(listed()).toContain('a'))
  })
})
