import { describe, it, expect } from 'vitest'
import type { StatsMessage, StatsTurnSegment } from '../lib/types'
import {
  barOf,
  barScaleMs,
  contextSeries,
  listCounts,
  listRows,
  nameStep,
  orderMessages,
  indexMessages,
  scaleTicks,
  slowestMessages,
  stepRows,
} from '../stats/messages'

const MINUTE = 60_000

type Tool = StatsTurnSegment['tools'][number]

function tool(name: string, ms: number, patch: Partial<Tool> = {}): Tool {
  const kind = name.startsWith('mcp__') ? 'mcp' : name === 'Agent' ? 'subagent' : 'local'
  return { name, kind, ms, isError: false, resultChars: 0, useId: `use-${name}-${ms}`, ...patch }
}

function turn(uuid: string, apiMs: number, tools: Tool[] = [], cost = 0): StatsTurnSegment {
  return {
    requestId: `req-${uuid}`,
    uuid,
    startTs: 0,
    apiMs,
    cost,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
    tools,
  }
}

/** A message whose category times are its turns' own, as the server sums them. */
function message(text: string, turns: StatsTurnSegment[], patch: Partial<StatsMessage> = {}): StatsMessage {
  const of = (kind: Tool['kind']) =>
    turns.reduce((t, x) => t + x.tools.filter((tl) => tl.kind === kind).reduce((a, tl) => a + tl.ms, 0), 0)
  return {
    uuid: `p-${text}`,
    kind: 'prompt',
    at: 0,
    text,
    apiMs: turns.reduce((t, x) => t + x.apiMs, 0),
    localToolMs: of('local'),
    mcpMs: of('mcp'),
    subagentMs: of('subagent'),
    cost: turns.reduce((t, x) => t + x.cost, 0),
    contextTokens: 0,
    compactions: 0,
    turns,
    ...patch,
  }
}

/** A message that took `ms` of API wait and nothing else. */
function timed(text: string, ms: number, cost = 0): StatsMessage {
  return message(text, [turn(text, ms, [], cost)])
}

describe('nameStep', () => {
  it('calls a turn without tools the reply', () => {
    expect(nameStep(turn('a', 1_000)).name).toBe('reply')
    expect(nameStep(turn('a', 1_000)).glyph).toBe('reply')
  })

  it('names one tool by its name, with its label when it has one', () => {
    expect(nameStep(turn('a', 0, [tool('Bash', 1)])).name).toBe('Bash')
    expect(nameStep(turn('a', 0, [tool('Bash', 1, { label: 'pnpm build' })])).name).toBe('Bash · pnpm build')
  })

  it('prints an MCP tool by server and tool, and a subagent as one', () => {
    const mcp = nameStep(turn('a', 0, [tool('mcp__sentry__search_issues', 1)]))
    expect(mcp).toMatchObject({ name: 'sentry.search_issues', glyph: 'mcp' })
    const sub = nameStep(turn('a', 0, [tool('Agent', 1, { label: 'review the diff' })]))
    expect(sub).toMatchObject({ name: 'subagent · review the diff', glyph: 'subagent' })
  })

  it('names parallel calls by all of them, counted in first-call order, and drops the label', () => {
    const step = nameStep(
      turn('a', 0, [
        tool('Read', 1, { label: 'a.ts' }),
        tool('Grep', 2),
        tool('Read', 3, { label: 'b.ts' }),
        tool('Read', 4),
      ])
    )
    expect(step.name).toBe('Read ×3, Grep')
  })
})

describe('stepRows', () => {
  it('folds a run of one unlabelled tool into one row with summed time and cost', () => {
    const rows = stepRows([
      turn('a', 1_000, [tool('Read', 100)], 0.01),
      turn('b', 2_000, [tool('Read', 200)], 0.02),
      turn('c', 3_000, [tool('Read', 300)], 0.03),
      turn('d', 500),
    ])
    expect(rows.map((r) => r.name)).toEqual(['Read ×3', 'reply'])
    expect(rows[0].busyMs).toBe(6_600)
    expect(rows[0].times).toMatchObject({ apiMs: 6_000, localToolMs: 600 })
    expect(rows[0].cost).toBeCloseTo(0.06)
  })

  it('never merges subagents, labelled steps, several-tool steps or replies', () => {
    const rows = stepRows([
      turn('a', 0, [tool('Agent', 1)]),
      turn('b', 0, [tool('Agent', 1)]),
      turn('c', 0, [tool('Bash', 1, { label: 'pnpm build' })]),
      turn('d', 0, [tool('Bash', 1, { label: 'pnpm build' })]),
      turn('e', 0, [tool('Read', 1), tool('Read', 1)]),
      turn('f', 0, [tool('Read', 1), tool('Read', 1)]),
      turn('g', 1),
      turn('h', 1),
    ])
    expect(rows).toHaveLength(8)
  })

  it('does not merge a run across a different tool', () => {
    const rows = stepRows([
      turn('a', 0, [tool('Read', 1)]),
      turn('b', 0, [tool('Edit', 1)]),
      turn('c', 0, [tool('Read', 1)]),
    ])
    expect(rows.map((r) => r.name)).toEqual(['Read', 'Edit', 'Read'])
  })

  it('keeps a wait on the user out of the bar, as work it is not', () => {
    const [row] = stepRows([turn('a', 1_000, [tool('AskUserQuestion', 60_000, { kind: 'human' })])])
    expect(row.busyMs).toBe(1_000)
  })
})

describe('barScaleMs', () => {
  it('ends at the 95th percentile, rounded up to a whole minute', () => {
    // Twenty messages of 1–20 minutes less a second: the 19th (nearest rank)
    // sets the scale, and the one longer message is cut.
    const messages = Array.from({ length: 20 }, (_, i) => timed(`m${i}`, (i + 1) * MINUTE - 1_000))
    expect(barScaleMs(messages)).toBe(19 * MINUTE)
  })

  it('never shrinks below one minute', () => {
    expect(barScaleMs([timed('a', 5_000)])).toBe(MINUTE)
    expect(barScaleMs([])).toBe(MINUTE)
  })
})

describe('barOf', () => {
  it('fills the track and is cut past the scale', () => {
    const bar = barOf(timed('a', 6 * MINUTE), 4 * MINUTE)
    expect(bar).toMatchObject({ width: 1, cut: true })
  })

  it('draws a shorter bar to scale, its categories as shares of itself', () => {
    const m = message('a', [turn('a', 30_000, [tool('Bash', 30_000)])])
    const bar = barOf(m, 4 * MINUTE)
    expect(bar.width).toBe(0.25)
    expect(bar.cut).toBe(false)
    expect(bar.segments.map((s) => [s.field, s.share])).toEqual([
      ['apiMs', 0.5],
      ['localToolMs', 0.5],
    ])
  })
})

describe('scaleTicks', () => {
  it('ticks every minute while that stays readable', () => {
    expect(scaleTicks(4 * MINUTE).map((t) => t.label)).toEqual(['0s', '1m', '2m', '3m', '4m'])
  })

  it('widens the step on a long scale', () => {
    expect(scaleTicks(19 * MINUTE).map((t) => t.label)).toEqual(['0s', '5m', '10m', '15m'])
    expect(scaleTicks(120 * MINUTE).map((t) => t.label)).toEqual(['0s', '30m', '1h', '1h 30m', '2h'])
  })
})

describe('orderMessages', () => {
  const messages = indexMessages([timed('a', 3_000, 0.5), timed('b', 9_000, 0.1), timed('c', 3_000, 0.9)])

  it('orders longest first, ties in session order', () => {
    expect(orderMessages(messages, 'longest').map((m) => m.index)).toEqual([1, 0, 2])
  })

  it('orders most expensive first', () => {
    expect(orderMessages(messages, 'cost').map((m) => m.index)).toEqual([2, 0, 1])
  })

  it('restores the session order', () => {
    const shuffled = orderMessages(messages, 'cost')
    expect(orderMessages(shuffled, 'chronological').map((m) => m.index)).toEqual([0, 1, 2])
  })
})

describe('listRows', () => {
  const messages = [
    timed('a', 3_000),
    message('b', [turn('b1', 1_000, [tool('Read', 1)]), turn('b2', 9_000)]),
  ]

  it('keeps an open message open, with its steps under it, whatever the order', () => {
    const open = new Set([1])
    for (const order of ['chronological', 'longest', 'cost'] as const) {
      const rows = listRows({ messages, order, open, live: false, offMessageCost: 0 })
      const at = rows.findIndex((r) => r.kind === 'message' && r.item.index === 1)
      expect(rows[at]).toMatchObject({ open: true })
      expect(rows.slice(at + 1, at + 3).map((r) => r.kind)).toEqual(['step', 'step'])
    }
  })

  it('closes the list with the outside row in every order, and only when it cost something', () => {
    for (const order of ['chronological', 'longest', 'cost'] as const) {
      const rows = listRows({ messages, order, open: new Set([0, 1]), live: false, offMessageCost: 1.15 })
      expect(rows[rows.length - 1]).toMatchObject({ kind: 'outside', cost: 1.15 })
    }
    const none = listRows({ messages, order: 'chronological', open: new Set(), live: false, offMessageCost: 0 })
    expect(none.some((r) => r.kind === 'outside')).toBe(false)
  })

  it('says what the outside row holds: rewound turns, subagents without a call, or both', () => {
    const label = (offMessageCost: number, unmatchedSubagentCost: number) => {
      const rows = listRows({ messages, order: 'chronological', open: new Set(), live: false, offMessageCost, unmatchedSubagentCost })
      const last = rows[rows.length - 1]
      return last.kind === 'outside' ? last.label : null
    }
    expect(label(1, 0)).toBe('outside messages · rewound turns')
    expect(label(1, 1)).toBe('outside messages · subagents without a call')
    expect(label(2, 1)).toBe('outside messages · rewound turns, subagents without a call')
  })

  it('marks the session’s last message as live, wherever the order puts it', () => {
    const rows = listRows({ messages, order: 'longest', open: new Set(), live: true, offMessageCost: 0 })
    const live = rows.filter((r) => r.kind === 'message' && r.live)
    expect(live).toHaveLength(1)
    expect(live[0]).toMatchObject({ item: { index: 1 } })
  })
})

describe('listCounts', () => {
  it('counts the prompts as messages and every turn as a step, the leading group included', () => {
    const leading = message('', [turn('l', 1)], { kind: 'leading', uuid: '' })
    expect(listCounts([leading, timed('a', 1), timed('b', 1)])).toEqual({ messages: 2, steps: 3 })
  })
})

describe('slowestMessages', () => {
  it('ranks by busy time, leaves out what measured nothing, and keeps ties in order', () => {
    const picked = slowestMessages([timed('a', 5_000), timed('b', 0), timed('c', 9_000), timed('d', 5_000)])
    expect(picked.map((m) => m.message.text)).toEqual(['c', 'a', 'd'])
  })

  it('draws a message as its category totals, scaled against the slowest message', () => {
    const slow = message('slow', [
      turn('1', 10_000, [tool('Read', 10_000), tool('Grep', 10_000)]),
      turn('2', 10_000),
      turn('3', 10_000),
    ])
    const [first, second] = slowestMessages([slow, timed('quick', 25_000)])
    expect(first.phases.map((p) => p.ms)).toEqual([30_000, 20_000])
    expect(first.phases.reduce((t, p) => t + p.share, 0)).toBeCloseTo(1)
    expect(second.phases.map((p) => p.share)).toEqual([0.5])
  })
})

describe('contextSeries', () => {
  it('spreads the messages along the chart and reads the peak and the latest size', () => {
    const series = contextSeries([
      timed('a', 1),
      message('b', [], { contextTokens: 138_000 }),
      message('c', [], { contextTokens: 69_000, compactions: 1 }),
    ])
    expect(series.points.map((p) => p.x)).toEqual([0, 0.5, 1])
    expect(series).toMatchObject({ peak: 138_000, now: 69_000 })
    expect(series.points.map((p) => p.compacted)).toEqual([false, false, true])
  })

  it('keeps the size before a message that measured no context, instead of falling to zero', () => {
    const series = contextSeries([
      message('a', [], { contextTokens: 50_000 }),
      message('interrupted', [], { contextTokens: 0 }),
      message('c', [], { contextTokens: 60_000 }),
    ])
    expect(series.points.map((p) => p.tokens)).toEqual([50_000, 50_000, 60_000])
  })
})
