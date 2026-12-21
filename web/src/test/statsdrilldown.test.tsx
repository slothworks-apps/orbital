import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { SessionStatsDetail, StatsRollup } from '../lib/types'

vi.mock('../lib/api', async () => (await import('./apiMock')).mockApiModule())

import { api } from '../lib/api'
import { StatsPage } from '../stats/StatsPage'

function rollup(patch: Partial<StatsRollup> = {}): StatsRollup {
  return {
    humanWaitMs: 0,
    humanBreakdown: {},
    permissionBreakdown: {},
    permissionTimed: true,
    apiMs: 600_000,
    localToolMs: 120_000,
    mcpMs: 0,
    subagentMs: 0,
    turns: 3,
    inputTokens: 200_000,
    outputTokens: 40_000,
    cacheReadTokens: 800_000,
    cacheCreationTokens: 0,
    cacheCreation5mTokens: 0,
    cacheCreation1hTokens: 0,
    thinkingTokens: 0,
    subagentTokens: 0,
    subagentUsage: {},
    toolCalls: 4,
    toolErrors: 0,
    toolBreakdown: {},
    ...patch,
  }
}

function detail(patch: Partial<SessionStatsDetail> = {}): SessionStatsDetail {
  return {
    session: {
      id: '4b2f19c8-0000-4000-8000-000000000001',
      title: 'refactor map layer',
      projectDir: '-Users-t-work-orbital',
      model: 'sonnet',
      resolvedModel: 'claude-sonnet-4-6',
      firstAt: new Date(2026, 8, 18, 13, 4).getTime(),
      lastAt: new Date(2026, 8, 18, 14, 41).getTime(),
      turns: 3,
    },
    rollup: rollup(),
    cost: {
      uncachedInput: 21.4,
      cacheRead: 3.05,
      cacheWrite: 1.62,
      output: 1.53,
      mainTotal: 27.6,
      subagentTotal: 0,
      total: 27.6,
    },
    messages: [],
    subagents: [],
    offMessageCost: 0,
    unmatchedSubagentCost: 0,
    ...patch,
  }
}

beforeEach(() => {
  window.history.replaceState(null, '', '/stats/session/4b2f19c8-0000-4000-8000-000000000001')
  vi.mocked(api.listProjects).mockResolvedValue([{ cwd: '/Users/t/work/orbital', lastModel: null, lastAt: null }])
  vi.mocked(api.listModels).mockResolvedValue({ models: [], contextWindows: {}, recentModels: [] })
  vi.mocked(api.getSettings).mockResolvedValue({})
})

const route = { kind: 'session', id: '4b2f19c8-0000-4000-8000-000000000001' } as const

describe('SessionDrilldown', () => {
  it('reads the session the path names', async () => {
    vi.mocked(api.sessionStats).mockResolvedValue(detail())

    render(<StatsPage route={route} />)

    await screen.findByRole('heading', { name: 'refactor map layer' })
    // The page draws the message list, so it asks for the on-demand timeline.
    expect(api.sessionStats).toHaveBeenCalledWith(route.id, { timeline: true })
  })
})
