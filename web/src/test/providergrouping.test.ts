import { describe, expect, it } from 'vitest'
import { groupToolRuns, pairMessages } from '../panels/TranscriptView'
import type { ChatMessage } from '../lib/types'

const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString()

function call(id: string, action: ChatMessage['action'], start = 0, result?: Partial<ChatMessage> & { end?: number }): ChatMessage[] {
  const { end = start, ...rest } = result ?? {}
  return [
    { id, role: 'tool_use', toolUseId: id, toolName: 'x', action, toolInput: {}, timestamp: at(start) },
    ...(result ? [{ id: `${id}:r`, role: 'tool_result' as const, toolUseId: id, text: '', timestamp: at(end), ...rest }] : []),
  ]
}

const kinds = (rows: ChatMessage[], deniedId?: string) =>
  groupToolRuns(pairMessages(rows), undefined, undefined, false, false, deniedId).map((g) => ('items' in g ? `${g.kind}:${g.items.length}` : g.kind))

describe('groupToolRuns, for what another provider does', () => {
  const image = { kind: 'image' } as const
  const shell = { kind: 'shell' } as const

  it('joins pictures made at once, and keeps those made one after another apart', () => {
    expect(kinds([...call('a', image, 0), ...call('b', image, 1)])).toEqual(['pictures:2'])
    expect(kinds([...call('a', image, 0, { end: 5 }), ...call('b', image, 6)])).toEqual(['pictures:1', 'pictures:1'])
  })

  it('takes a denied call out of its run, already before the result says so', () => {
    const run = [...call('a', shell, 0, {}), ...call('b', shell, 1, { isError: true, text: 'Declined.' }), ...call('c', shell, 2)]
    expect(kinds(run)).toEqual(['tools:1', 'denied', 'tools:1'])
    expect(kinds(run, 'c')).toEqual(['tools:1', 'denied', 'denied'])
  })

  it('shows a message as sent only once it was', () => {
    const send = { kind: 'sessionMessage', does: 'send', target: 's' } as const
    expect(kinds(call('a', send))).toEqual(['tools:1'])
    expect(kinds(call('a', send, 0, { isError: true, text: 'No such session.' }))).toEqual(['tools:1'])
    expect(kinds(call('a', send, 0, {}))).toEqual(['sent'])
  })
})
