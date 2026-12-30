import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('../lib/api', async () => (await import('./apiMock')).mockApiModule())

/** A server as `Hub` is one: what is published reaches who listens at that moment, and nothing is kept. */
const { handlers, publish } = vi.hoisted(() => {
  const handlers = new Map<string, Set<(msg: unknown) => void>>()
  return {
    handlers,
    publish: (topic: string, msg: unknown) => handlers.get(topic)?.forEach((handler) => handler(msg)),
  }
})
vi.mock('../lib/socket', () => ({
  getSocket: () => ({
    subscribe: (topic: string, handler: (msg: unknown) => void) => {
      const held = handlers.get(topic) ?? new Set()
      handlers.set(topic, held.add(handler))
      return () => {
        held.delete(handler)
        if (held.size === 0) handlers.delete(topic)
      }
    },
  }),
}))

import { api } from '../lib/api'
import type { ChatMessage } from '../lib/types'
import { useOrbital } from '../store/store'

const older: ChatMessage = { id: 'u1:0', uuid: 'u1', role: 'assistant', text: 'older' }
/** One message as the socket delivers it, and as the file has it. */
const live: ChatMessage = { id: 's1:9:0', uuid: 'u2', role: 'tool_result', toolUseId: 't1', text: 'out' }
const written: ChatMessage = { ...live, id: 'u2:0' }

beforeEach(() => {
  useOrbital.setState((state) => ({ ui: { ...state.ui, selectedId: null } }))
  vi.clearAllMocks()
  handlers.clear()
  useOrbital.setState({ sessions: {}, order: [], transcripts: {}, historyLoaded: {} })
})

// fix: a-message-is-lost-while-a-session-opens
describe('select, on a session that is working', () => {
  it('keeps a message published right after the server read the file', async () => {
    vi.mocked(api.getMessages).mockImplementationOnce(async () => {
      publish('session:s1', { event: 'message', message: live })
      return [older]
    })
    await useOrbital.getState().select('s1')

    expect(useOrbital.getState().transcripts.s1).toEqual([older, live])
  })

  it('shows a message once when both the socket and the file delivered it', async () => {
    vi.mocked(api.getMessages).mockImplementationOnce(async () => {
      publish('session:s1', { event: 'message', message: live })
      return [older, written]
    })
    await useOrbital.getState().select('s1')

    expect(useOrbital.getState().transcripts.s1).toEqual([older, written])
  })

  it('stops listening to the session it left, and to none twice', async () => {
    vi.mocked(api.getMessages).mockResolvedValue([])
    await useOrbital.getState().select('s1')
    await useOrbital.getState().select('s1')
    expect(handlers.get('session:s1')?.size).toBe(1)

    await useOrbital.getState().select('s2')
    expect([...handlers.keys()]).toEqual(['session:s2'])

    useOrbital.setState((state) => ({ ui: { ...state.ui, selectedId: null } }))
    expect(handlers.size).toBe(0)
  })
})
