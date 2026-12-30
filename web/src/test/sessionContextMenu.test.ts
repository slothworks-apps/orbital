import { describe, expect, it } from 'vitest'
import { contextMenuGroups, type ContextRow } from '../lib/sessionContextMenu'
import type { ApiSession } from '../lib/types'

type Shape = Pick<ApiSession, 'source' | 'status' | 'firstAt' | 'capabilities'>
const session = (patch: Partial<Shape> = {}): Shape => ({ source: 'web', status: 'idle', firstAt: 1, ...patch })

const actions = (groups: ContextRow[][]) => groups.map((group) => group.map((row) => row.action))
const online = { offline: false, detachable: true }

describe('contextMenuGroups', () => {
  it('gives an Orbital session every group, the openings first and the deliberate ones last', () => {
    expect(actions(contextMenuGroups(session(), online))).toEqual([
      ['open', 'detach'],
      ['rename', 'regenerate', 'tag', 'pin', 'copy-id', 'copy-path'],
      ['clear', 'end'],
    ])
  })

  it('puts Fork with the labels and Hand off with the deliberate ones, with Labs on', () => {
    expect(actions(contextMenuGroups(session(), { ...online, forks: true }))).toEqual([
      ['open', 'detach'],
      ['rename', 'regenerate', 'tag', 'pin', 'fork', 'copy-id', 'copy-path'],
      ['handoff', 'clear', 'end'],
    ])
  })

  it('drops what the session\'s provider lacks, each on its own', () => {
    const all = actions(contextMenuGroups(session(), { ...online, forks: true })).flat()
    const without = (capabilities: Shape['capabilities']) => {
      const left = actions(contextMenuGroups(session({ capabilities }), { ...online, forks: true })).flat()
      return all.filter((action) => !left.includes(action))
    }
    expect(without({ fork: false })).toEqual(['fork'])
    expect(without({ helperQueries: false })).toEqual(['regenerate', 'handoff'])
    expect(without({ fork: true, helperQueries: true })).toEqual([])
  })

  it('drops End once the session has ended, and keeps Clear', () => {
    expect(actions(contextMenuGroups(session({ status: 'ended' }), online))[2]).toEqual(['clear'])
  })

  it('never gives a terminal session Clear or End; a live one with a conversation gets Take over', () => {
    expect(actions(contextMenuGroups(session({ source: 'terminal', status: 'working' }), online))).toEqual([
      ['open', 'detach'],
      ['rename', 'regenerate', 'tag', 'pin', 'copy-id', 'copy-path'],
      ['takeover'],
    ])
  })

  it('offers no Take over where the header offers none, and leaves the empty group out', () => {
    for (const patch of [{ firstAt: null }, { status: 'ended' as const }]) {
      const groups = actions(contextMenuGroups(session({ source: 'terminal', ...patch }), online))
      expect(groups).toHaveLength(2)
      expect(groups.flat()).not.toContain('takeover')
    }
  })

  it('puts Hide, pressable, in the place of Clear and End', () => {
    const groups = contextMenuGroups(session(), { ...online, offline: true, hides: true })
    expect(groups[2]).toEqual([{ action: 'hide', disabled: false }])
  })

  it('leaves Open in new window out where it is not on offer', () => {
    expect(actions(contextMenuGroups(session(), { offline: false, detachable: false }))[0]).toEqual(['open'])
  })

  it('keeps the whole menu for an offline machine, with only Open and Copy path active', () => {
    const groups = contextMenuGroups(session(), { offline: true, detachable: true })
    expect(actions(groups).flat()).toEqual(actions(contextMenuGroups(session(), online)).flat())
    const active = groups.flat().filter((row) => !row.disabled).map((row) => row.action)
    expect(active).toEqual(['open', 'copy-id', 'copy-path'])
  })

  it('closes the deliberate group with Remove worktree for a worktree session, a terminal one included', () => {
    expect(actions(contextMenuGroups(session(), { ...online, worktree: true })).at(-1)?.at(-1)).toBe('remove-worktree')
    const terminal = actions(contextMenuGroups(session({ source: 'terminal', status: 'ended' }), { ...online, worktree: true }))
    expect(terminal.at(-1)).toEqual(['remove-worktree'])
  })

  it('offers Move to the main checkout to an Orbital session in a worktree, never to a terminal one', () => {
    expect(actions(contextMenuGroups(session(), { ...online, worktree: true })).slice(1))
      .toEqual([['rename', 'regenerate', 'tag', 'pin', 'copy-id', 'copy-path', 'move-to-repo'], ['clear', 'end', 'remove-worktree']])
    expect(actions(contextMenuGroups(session(), online)).flat()).not.toContain('move-to-repo')
    const terminal = actions(contextMenuGroups(session({ source: 'terminal', status: 'working' }), { ...online, worktree: true }))
    expect(terminal.flat()).not.toContain('move-to-repo')
  })

  it('makes nothing inert while the machine is online', () => {
    expect(contextMenuGroups(session(), online).flat().every((row) => !row.disabled)).toBe(true)
  })
})
