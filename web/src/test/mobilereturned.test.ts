import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/api', async () => (await import('./apiMock')).mockApiModule())
vi.mock('../lib/socket', () => ({ getSocket: () => ({ subscribe: () => () => {} }) }))

import { api } from '../lib/api'
import type { ApiSession, ChatMessage } from '../lib/types'
import { rereadReturned } from '../mobile/returned'
import { useOrbital } from '../store/store'

const held: ChatMessage = { id: 'u1:0', uuid: 'u1', role: 'assistant', text: 'held' }
const missed: ChatMessage = { id: 'u2:0', uuid: 'u2', role: 'assistant', text: 'missed' }
const device = (id: string, ready: boolean) => ({ id, ready })

beforeEach(() => {
  vi.clearAllMocks()
  const session = { id: 's1', cwd: '/w', status: 'working', subagents: [], tagIds: [], machine: { id: 'B' } } as unknown as ApiSession
  useOrbital.setState((s) => ({
    sessions: { s1: session }, order: ['s1'], transcripts: { s1: [held] }, historyLoaded: { s1: true },
    ui: { ...s.ui, selectedId: 's1' },
  }))
  vi.mocked(api.getMessages).mockResolvedValue([held, missed])
})

describe('a device of the group that comes back while another stayed', () => {
  it('has the open session of its own read again', async () => {
    await rereadReturned([device('A', true), device('B', false)], [device('A', true), device('B', true)])
    expect(useOrbital.getState().transcripts.s1).toEqual([held, missed])
  })

  it('reads nothing for a session of another device, or one that never left', async () => {
    await rereadReturned([device('A', false), device('B', true)], [device('A', true), device('B', true)])
    expect(api.getMessages).not.toHaveBeenCalled()
  })

  it('leaves the first device up to the reread every new tunnel makes', async () => {
    await rereadReturned([device('A', false), device('B', false)], [device('A', false), device('B', true)])
    expect(api.getMessages).not.toHaveBeenCalled()
  })
})
