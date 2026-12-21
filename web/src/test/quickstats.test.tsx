import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import type {
  ApiSession,
  SessionStatsDetail,
  StatsMessage,
  StatsRollup,
  StatsTurnSegment,
} from '../lib/types'

vi.mock('../lib/api', async () => (await import('./apiMock')).mockApiModule())

import { api } from '../lib/api'
import { SessionStatsRow } from '../panels/SessionStatsRow'
import { useOrbital } from '../store/store'

const SESSION_ID = '4b2f19c8-0000-4000-8000-000000000001'

function makeSession(patch: Partial<ApiSession> = {}): ApiSession {
  return {
    id: SESSION_ID,
    cwd: '/Users/t/work/orbital',
    title: 'refactor map layer',
    firstAt: new Date(2026, 8, 18, 13, 4).getTime(),
    lastAt: new Date(2026, 8, 18, 14, 41).getTime(),
    messageCount: 12,
    source: 'web',
    permissionMode: null,
    model: null,
    resolvedModel: 'claude-sonnet-4-6',
    tagIds: [],
    status: 'idle',
    subagents: [],
    ...patch,
  }
}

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

function turn(uuid: string, apiMs: number, tools: StatsTurnSegment['tools'] = []): StatsTurnSegment {
  return {
    requestId: `req-${uuid}`,
    uuid,
    startTs: 0,
    apiMs,
    cost: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
    tools,
  }
}

function message(text: string, turns: StatsTurnSegment[]): StatsMessage {
  return {
    uuid: `p-${text}`,
    kind: 'prompt',
    at: 0,
    text,
    apiMs: turns.reduce((t, x) => t + x.apiMs, 0),
    localToolMs: turns.reduce((t, x) => t + x.tools.reduce((a, tl) => a + tl.ms, 0), 0),
    mcpMs: 0,
    subagentMs: 0,
    cost: 0,
    contextTokens: 0,
    compactions: 0,
    turns,
  }
}

function tool(name: string, ms: number): StatsTurnSegment['tools'][number] {
  return { name, kind: 'local', ms, isError: false, resultChars: 0, useId: `use-${name}-${ms}` }
}

function detail(patch: Partial<SessionStatsDetail> = {}): SessionStatsDetail {
  return {
    session: {
      id: SESSION_ID,
      title: 'refactor map layer',
      projectDir: '-Users-t-work-orbital',
      model: null,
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
    messages: [
      message('first', [turn('uuid-a', 30_000)]),
      message('second', [turn('uuid-b', 90_000)]),
      message('third', [turn('uuid-c', 10_000)]),
    ],
    subagents: [],
    offMessageCost: 0,
    ...patch,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  useOrbital.setState((s) => ({ ui: { ...s.ui, selectedId: null }, transcripts: {} }))
})

// ---------------------------------------------------------------------------
// The trigger row (canvas 10g)
// ---------------------------------------------------------------------------

describe('SessionStatsRow', () => {
  it('reads the session out and offers the dialog', async () => {
    vi.mocked(api.sessionStats).mockResolvedValue(detail())

    render(<SessionStatsRow session={makeSession()} />)

    const row = await screen.findByRole('button', { name: /session stats/ })
    // 12m busy (10m API + 2m local tools) and the priced total.
    expect(row).toHaveTextContent('12m 00s')
    expect(row).toHaveTextContent('$27.60')
    // The row draws only the rollup and cost, so its read never asks for the
    // timeline reparse (ADR `the-stats-row-reads-when-the-stats-are-written`).
    expect(api.sessionStats).toHaveBeenCalledWith(SESSION_ID, { timeline: false })
  })

  it('reads without the timeline for the row, and with it once the dialog opens', async () => {
    vi.mocked(api.sessionStats).mockResolvedValue(detail())

    render(<SessionStatsRow session={makeSession()} />)
    const row = await screen.findByRole('button', { name: /session stats/ })
    expect(api.sessionStats).toHaveBeenCalledWith(SESSION_ID, { timeline: false })
    expect(api.sessionStats).not.toHaveBeenCalledWith(SESSION_ID, { timeline: true })

    // Opening the dialog — the one surface here that draws messages — is what
    // pays for the timeline.
    fireEvent.click(row)
    await waitFor(() =>
      expect(api.sessionStats).toHaveBeenCalledWith(SESSION_ID, { timeline: true })
    )
  })

  it('has nothing to show and no way in below one turn', async () => {
    vi.mocked(api.sessionStats).mockResolvedValue(
      detail({ rollup: rollup({ turns: 0, apiMs: 0, localToolMs: 0 }), messages: [] })
    )

    render(<SessionStatsRow session={makeSession()} />)

    await waitFor(() => expect(api.sessionStats).toHaveBeenCalled())
    expect(screen.getByText('session stats')).toBeInTheDocument()
    expect(await screen.findByText('—')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('re-reads when the server says this session\'s stats were rewritten', async () => {
    vi.mocked(api.sessionStats).mockResolvedValue(detail())

    render(<SessionStatsRow session={makeSession()} />)
    await screen.findByRole('button', { name: /session stats/ })
    expect(api.sessionStats).toHaveBeenCalledTimes(1)

    act(() => {
      useOrbital.getState().applySessionEvent(SESSION_ID, { event: 'stats' })
    })

    await waitFor(() => expect(api.sessionStats).toHaveBeenCalledTimes(2))
  })

  it('does not re-read when the session merely starts or finishes a turn', async () => {
    vi.mocked(api.sessionStats).mockResolvedValue(detail())

    const { rerender } = render(<SessionStatsRow session={makeSession()} />)
    await screen.findByRole('button', { name: /session stats/ })

    rerender(<SessionStatsRow session={makeSession({ status: 'working' })} />)
    rerender(<SessionStatsRow session={makeSession({ status: 'idle' })} />)

    // The rollup is not rewritten at a turn boundary — the server says when it
    // is (ADR `the-stats-row-reads-when-the-stats-are-written`).
    await waitFor(() => expect(screen.getByRole('button', { name: /session stats/ })).toBeVisible())
    expect(api.sessionStats).toHaveBeenCalledTimes(1)
  })

  it('shows the em dash until the numbers land, without becoming a button', () => {
    // A promise that never settles: the fetch window the row has to sit through.
    vi.mocked(api.sessionStats).mockReturnValue(new Promise(() => {}))

    render(<SessionStatsRow session={makeSession()} />)

    expect(screen.getByText('session stats')).toBeInTheDocument()
    expect(screen.getByText('—')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Button-only mode (canvas `Feature - Header gauges` 11c)
// ---------------------------------------------------------------------------

describe('SessionStatsRow — button variant', () => {
  it('drops the readout and carries the numbers in its name instead', async () => {
    vi.mocked(api.sessionStats).mockResolvedValue(detail())

    render(<SessionStatsRow session={makeSession()} variant="button" />)

    const button = await screen.findByRole('button', {
      name: 'Session stats — 12m 00s, $27.60',
    })
    // Nothing is read out in the header: the whole point of the mode is the
    // 42px it gives back to the transcript.
    expect(button).toHaveTextContent('')
    expect(screen.queryByText('session stats')).not.toBeInTheDocument()
  })

  it('opens the same dialog the strip does', async () => {
    vi.mocked(api.sessionStats).mockResolvedValue(detail())

    render(<SessionStatsRow session={makeSession()} variant="button" />)
    fireEvent.click(await screen.findByRole('button', { name: /Session stats/ }))

    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('$27.60')
    // Opening it is what buys the timeline read (ADR
    // `the-stats-row-reads-when-the-stats-are-written`) — the icon itself
    // needs no more than the strip did.
    expect(api.sessionStats).toHaveBeenCalledWith(SESSION_ID, { timeline: false })
    await waitFor(() =>
      expect(api.sessionStats).toHaveBeenCalledWith(SESSION_ID, { timeline: true })
    )
  })

  it('is not clickable with nothing measured yet (11c, NO DATA)', () => {
    vi.mocked(api.sessionStats).mockReturnValue(new Promise(() => {}))

    render(<SessionStatsRow session={makeSession()} variant="button" />)

    const button = screen.getByRole('button', { name: 'Session stats' })
    expect(button).toBeDisabled()
    fireEvent.click(button)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// The quick dialog (canvas 10f / 10e "detail panel → stats")
// ---------------------------------------------------------------------------

describe('QuickStatsDialog', () => {
  async function openDialog(patch: Partial<SessionStatsDetail> = {}) {
    vi.mocked(api.sessionStats).mockResolvedValue(detail(patch))
    const view = render(<SessionStatsRow session={makeSession()} />)
    const row = await screen.findByRole('button', { name: /session stats/ })
    fireEvent.click(row)
    await screen.findByRole('dialog')
    return { row, rerender: view.rerender }
  }

  it('closes on Escape', async () => {
    await openDialog()

    fireEvent.keyDown(window, { key: 'Escape' })

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('closes on ✕', async () => {
    await openDialog()

    fireEvent.click(screen.getByRole('button', { name: 'Close session stats' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('closes when the panel moves to another session, and does not re-open', async () => {
    const { rerender } = await openDialog()
    const other = makeSession({ id: 'other-session', title: 'other' })
    vi.mocked(api.sessionStats).mockResolvedValue(
      detail({ session: { ...detail().session, id: other.id, title: other.title } })
    )

    rerender(<SessionStatsRow session={other} />)

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    // The other session's numbers land here; a dialog nobody asked for must
    // not come up with them.
    await screen.findByRole('button', { name: /session stats/ })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    // And back again. The panel keeps this component across the whole trip,
    // so an open dialog remembered from the first visit would come up here.
    vi.mocked(api.sessionStats).mockResolvedValue(detail())
    rerender(<SessionStatsRow session={makeSession()} />)

    await waitFor(() =>
      expect(screen.getByRole('button', { name: /12m 00s/ })).toBeInTheDocument()
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('names the three slowest messages and links on to the full stats', async () => {
    await openDialog()

    // 90s, 30s, 10s — longest first, named by their first line.
    const rows = screen.getAllByTestId('slowest-message')
    expect(rows.map((r) => r.querySelector('span')?.textContent)).toEqual(['second', 'first', 'third'])
    expect(screen.getByRole('link', { name: /full stats/ })).toHaveAttribute(
      'href',
      `/stats/session/${SESSION_ID}`
    )
  })

  it('keeps every phase of a many-phase message inside the track, tail and all', async () => {
    // Twenty turns of API wait then a tool call: forty alternating phases on
    // one row. The widest row's shares sum to the track fill, so gaps added on
    // top would run the last segment past 100% and under overflow-hidden.
    const busy = message(
      'busy',
      Array.from({ length: 20 }, (_, i) => turn(`b${i}`, 10_000, [tool(`t${i}`, 10_000)]))
    )
    await openDialog({ messages: [busy, message('b', [turn('b', 2_000)])] })

    const row = screen.getAllByTestId('slowest-message')[0]
    const segments = Array.from(row.querySelectorAll<HTMLElement>('span')).filter(
      (s) => s.style.left.endsWith('%') && s.style.width.endsWith('%')
    )
    expect(segments).toHaveLength(40)
    for (const seg of segments) {
      const right = parseFloat(seg.style.left) + parseFloat(seg.style.width)
      expect(right).toBeLessThanOrEqual(100)
    }
  })
})
