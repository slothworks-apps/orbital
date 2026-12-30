import { NO_CAPABILITIES } from '@orbital/shared/providers'
import { describe, expect, it } from 'vitest'
import { forkTargets } from '../panels/ForkDialog'
import type { GroupMember } from '../lib/types'

// Spec 2026-11-29-fork-and-handoff-design § On another device.
const member = (patch: Partial<GroupMember>): GroupMember =>
  ({ id: 'x', name: 'x', kind: 'desktop', os: 'macos', self: false, state: 'online', tooOld: false, forkIn: true, ...patch }) as GroupMember

const members = [
  member({ id: 'me', name: 'laptop', self: true }),
  member({ id: 'studio', name: 'studio' }),
  member({ id: 'box', name: 'box', kind: 'headless', forkIn: false }),
]

const ids = (targets: ReturnType<typeof forkTargets>) => targets.map((t) => [t.id, t.to, t.inert])

describe('forkTargets', () => {
  it('a session of this device may go to any member; a fork only to one that takes a transcript', () => {
    expect(ids(forkTargets('handoff', {}, members, 0))).toEqual([['self', 'me', false], ['studio', 'studio', false], ['box', 'box', false]])
    expect(ids(forkTargets('fork', {}, members, 0))).toEqual([['self', 'me', false], ['studio', 'studio', false], ['box', 'box', true]])
  })

  it('a fork that cannot leave its device goes to no other, from a member back here neither', () => {
    const session = { capabilities: { ...NO_CAPABILITIES, fork: true, helperQueries: true } }
    const [, studio] = forkTargets('fork', session, members, 0)
    expect([studio.inert, studio.sub]).toEqual([true, 'A fork stays on its device. Hand off instead'])
    expect(forkTargets('fork', { ...session, source: 'terminal' }, members, 0)[1].sub).toBe('A fork stays on its device')
    expect(ids(forkTargets('handoff', session, members, 0)).every(([, , inert]) => !inert)).toBe(true)
    const machine = { id: 'studio', name: 'studio', kind: 'desktop' as const, os: 'macos', online: true, asOf: null }
    expect(ids(forkTargets('fork', { ...session, machine }, members, 0))).toEqual([['self', 'me', true], ['studio', 'studio', false]])
  })

  it("a member's session goes only to its own device or here", () => {
    const session = { machine: { id: 'box', name: 'box', kind: 'headless', os: 'linux', online: true, asOf: null } }
    expect(ids(forkTargets('fork', session, members, 0))).toEqual([['self', 'me', false], ['box', 'box', false]])
  })

  it('never goes where the session\'s provider cannot run, and says why; its own device answers for itself', () => {
    const why = (id: string) => (id === 'studio' ? 'Codex: not signed in' : null)
    const [, studio, box] = forkTargets('handoff', {}, members, 0, why)
    expect([studio.inert, studio.sub, box.inert]).toEqual([true, 'Codex: not signed in', false])
    expect(forkTargets('handoff', {}, members, 0, () => 'no')[0].inert).toBe(false)
  })
})
