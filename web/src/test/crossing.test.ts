import { describe, expect, it } from 'vitest'
import type { Crossing } from '@orbital/shared/crossing'
import { askedFiles, askedFor, askedForInBrief, asksToLeaveSandbox, crossingFacts, crossingHeadline } from '../lib/crossing'
import type { PendingVerdictDecision } from '../lib/types'

const FOLDER = '/Users/me/work/web'

function ask(crossing: Partial<Crossing> | null, rest: Partial<PendingVerdictDecision> = {}): PendingVerdictDecision {
  return {
    id: 'q', kind: 'permission', createdAt: 0, toolName: 'exec_command', action: { kind: 'shell' }, input: { command: 'curl acme.com' },
    ...(crossing ? { crossing: { kind: 'other', folder: FOLDER, reason: null, ...crossing } } : {}), ...rest,
  }
}

const file = (path: string, outside: boolean) => ({ path, outside, added: 1, removed: 0 })

describe('asksToLeaveSandbox', () => {
  it('holds for a request that says what it crosses or offers the session, and never for a plan', () => {
    expect(asksToLeaveSandbox(ask({}))).toBe(true)
    expect(asksToLeaveSandbox(ask(null, { offersSession: true }))).toBe(true)
    expect(asksToLeaveSandbox(ask(null))).toBe(false)
    expect(asksToLeaveSandbox(ask({}, { kind: 'plan' }))).toBe(false)
  })
})

describe('crossingHeadline', () => {
  it('asks about the command where the card shows it, and about the network where it does not', () => {
    expect(crossingHeadline(ask({ kind: 'network' }))).toBe('Run this outside the sandbox?')
    expect(crossingHeadline(ask({ kind: 'network' }), { brief: true })).toBe('Reach the network?')
  })

  it('counts the files, and says which are outside', () => {
    const of = (...files: Crossing['files'] & object) => crossingHeadline(ask({ kind: 'outsideFolder', files }))
    expect(of(file('/etc/a', true))).toBe('Change a file outside this folder?')
    expect(of(file(`${FOLDER}/a`, false))).toBe('Change this file?')
    expect(of(file('/etc/a', true), file('/etc/b', true))).toBe('Change 2 files outside this folder?')
    expect(of(file('/etc/a', true), file(`${FOLDER}/b`, false))).toBe('Change 2 files, 1 outside this folder?')
  })

  it('names the session a message goes to, and shows the message', () => {
    const send = ask(null, {
      offersSession: true, toolName: 'mcp__orbital__orbital_act', action: { kind: 'sessionMessage', does: 'send', target: 's2' },
      input: { operation: 'send_message', params: { id: 's2', text: 'Make them darker.' } },
    })
    expect(crossingHeadline(send, { titleOf: () => 'hero-images' })).toBe('Send this message to hero-images?')
    expect(crossingHeadline(send)).toBe('Send this message to s2?')
    expect(askedFor(send)).toBe('Make them darker.')
  })
})

describe('crossingFacts', () => {
  it('puts what it needs before the reason, which is quoted as the provider\'s', () => {
    expect(crossingFacts(ask({ kind: 'network', reason: 'To look.' }), 'Codex')).toBe('Needs the network. Codex: “To look.”')
    expect(crossingFacts(ask({ kind: 'network', host: 'acme.com' }), 'Codex')).toBe('Needs the network: acme.com.')
    expect(crossingFacts(ask({ reason: '  ' }), 'Codex')).toBeNull()
  })
})

describe('what is asked for', () => {
  it('is the command, and for files their paths and diffs', () => {
    expect(askedFor(ask({}))).toBe('curl acme.com')
    const files = [file('/etc/a', true), file('/etc/b', true)]
    const change = ask({ kind: 'outsideFolder', files }, {
      toolName: 'apply_patch', action: { kind: 'edit', change: 'patch' },
      input: { changes: [{ path: '/etc/a', diff: '@@ -1 +1 @@\n-x\n+y\n' }, { path: '/etc/b' }] },
    })
    expect(askedFor(change)).toBeNull()
    expect(askedForInBrief(change)).toBe('/etc/a and 1 more')
    expect(askedFiles(change)[0]).toMatchObject({ path: '/etc/a', change: { path: '/etc/a' } })
  })
})
