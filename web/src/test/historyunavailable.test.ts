import { describe, expect, it } from 'vitest'
import { historyUnavailableIn } from '../lib/providerRefusal'
import { withUnreadableHistory } from '../lib/unreadableHistory'
import type { ChatMessage } from '../lib/types'

describe('historyUnavailableIn', () => {
  it('reads the sentence of that failure and of no other', () => {
    expect(historyUnavailableIn('{"error":"history_unavailable","message":"It is gone."}')).toBe('It is gone.')
    expect(historyUnavailableIn('{"error":"not_found","message":"No."}')).toBeNull()
    expect(historyUnavailableIn('null')).toBeNull()
    expect(historyUnavailableIn('Bad gateway')).toBeNull()
  })
})

describe('withUnreadableHistory', () => {
  it('puts the sentence before what was said since, and leaves a readable transcript as it is', () => {
    const rows: ChatMessage[] = [{ id: 'a', role: 'assistant', text: 'Hello.' }]
    expect(withUnreadableHistory(rows, 'It is gone.').map(({ role, text }) => [role, text])).toEqual([['notice', 'It is gone.'], ['assistant', 'Hello.']])
    expect(withUnreadableHistory(rows, undefined)).toBe(rows)
  })
})
