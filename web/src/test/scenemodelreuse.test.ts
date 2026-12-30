import { describe, expect, it } from 'vitest'
import type { ApiSession } from '../lib/types'
import { reuseContextFills, type ContextFill, type SceneGroup, type SceneModel, type ScenePlanet } from '../map/sceneModel'
import { groupState } from '../lib/galaxies'

function planet(id: string, contextFill: ContextFill | null): ScenePlanet {
  return {
    session: { id } as ApiSession,
    x: 0,
    y: 0,
    scale: 1,
    selected: false,
    hue: 0,
    tagId: 1,
    subagents: [],
    footprint: 1,
    leaving: false,
    modelFamily: null,
    providerMark: null,
    deviceName: null,
    dated: false,
    secondLine: null,
    outlineLine: null,
    loginPill: null,
    progressFigure: null,
    offline: false,
    deviceOff: false,
    muted: false,
    contextFill,
    compactingSince: null,
  }
}

function model(planets: ScenePlanet[]): SceneModel {
  return {
    planets,
    groups: [],
    moons: [],
    labels: [],
    counts: { working: 0, idle: 0, needs_input: 0, ended: 0 },
    anchors: [],
    hole: { x: 0, y: 0, count: 0 },
  }
}

// `Planet` is memoised on shallow props: a fill that says the same thing must
// be the same object, or every gauged planet re-renders on every event.
describe('reuseContextFills', () => {
  it('keeps the previous fill object where it says the same thing, and takes the new one where it changed', () => {
    const same = { fraction: 0.4, level: 'ok' } as ContextFill
    const old = { fraction: 0.4, level: 'ok' } as ContextFill
    const previous = model([planet('a', same), planet('b', old)])
    const moved = { fraction: 0.9, level: 'critical' } as ContextFill
    const next = reuseContextFills(
      model([planet('a', { ...same }), planet('b', moved), planet('c', { fraction: 0.1, level: 'ok' })]),
      previous,
    )

    expect(next.planets[0].contextFill).toBe(same)
    expect(next.planets[1].contextFill).toBe(moved)
    expect(next.planets[2].contextFill).toEqual({ fraction: 0.1, level: 'ok' })
  })

  it('keeps an unchanged group, and takes the new one when a session in it changed', () => {
    const a = { id: 'a' } as ApiSession
    const b = { id: 'b' } as ApiSession
    const group = (sessions: ApiSession[]): SceneGroup => ({
      bodyId: 'g', crew: null, grows: false, group: { id: 'g', name: 'g', sessions }, state: groupState([]), x: 0, y: 0, hue: 0, tagId: 1,
      members: sessions.map((session) => ({ session, muted: false })), muted: false, leaving: false, deviceOff: false,
    })
    const previous = { ...model([]), groups: [group([a, b])] }
    expect(reuseContextFills({ ...model([]), groups: [group([a, b])] }, previous).groups[0]).toBe(previous.groups[0])
    expect(reuseContextFills({ ...model([]), groups: [group([a, { ...b }])] }, previous).groups[0]).not.toBe(previous.groups[0])
  })

  it('leaves a gauge that went away as null', () => {
    const previous = model([planet('a', { fraction: 0.4, level: 'ok' })])
    expect(reuseContextFills(model([planet('a', null)]), previous).planets[0].contextFill).toBeNull()
  })
})
