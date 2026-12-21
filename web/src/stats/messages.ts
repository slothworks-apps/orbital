import type { StatsMessage, StatsTurnSegment } from '../lib/types'
import { TIME_CATEGORIES, type TimeCategoryField } from './constants'
import { formatToolName } from './format'

/**
 * The session page's message list (canvas 80b, 80c) and the quick dialog's
 * SLOWEST MESSAGES (80e), as plain data: how turns become step rows, which
 * runs merge, the one bar scale of a session, the three orders and the
 * closing "outside messages" row. The components only draw what this returns.
 *
 * Spec `2026-12-21-session-stats-by-message-design`.
 */

const MINUTE_MS = 60_000

/** Time per category — the four that sum to busy time (10e). */
export type CategoryTimes = Record<TimeCategoryField, number>

export type MessageOrder = 'chronological' | 'longest' | 'cost'

/** The share of messages the bar scale has to fit uncut (80c "ONE SCALE"). */
export const BAR_SCALE_PERCENTILE = 0.95

/** At most this many intervals between the scale's ticks; the step widens past it. */
const MAX_TICK_INTERVALS = 5

/** Tick steps in minutes, smallest first. */
const TICK_STEPS_MIN = [1, 2, 5, 10, 15, 30, 60, 120, 240]

/** A cost below this rounds to $0.00, and a step prints a dash instead (80c). */
export const COST_SHOWN_FROM = 0.005

export function busyOf(times: CategoryTimes): number {
  return times.apiMs + times.localToolMs + times.mcpMs + times.subagentMs
}

/** A message's own time, as its row and "longest first" read it: busy time only. */
export function messageBusyMs(message: StatsMessage): number {
  return busyOf(message)
}

/**
 * The bar scale of one session, in ms: the 95th percentile of message time
 * (nearest rank), rounded up to a whole minute and never below one, so one
 * long build does not shrink every other row to a sliver (80c).
 */
export function barScaleMs(messages: readonly StatsMessage[]): number {
  const times = messages.map(messageBusyMs).sort((a, b) => a - b)
  if (times.length === 0) return MINUTE_MS
  const rank = Math.max(1, Math.ceil(BAR_SCALE_PERCENTILE * times.length))
  const p = times[rank - 1]
  return Math.max(MINUTE_MS, Math.ceil(p / MINUTE_MS) * MINUTE_MS)
}

export interface ScaleTick {
  label: string
  /** 0–1 of the track. */
  left: number
}

function tickLabel(minutes: number): string {
  if (minutes === 0) return '0s'
  if (minutes < 60) return `${minutes}m`
  const rest = minutes % 60
  return rest === 0 ? `${minutes / 60}h` : `${Math.floor(minutes / 60)}h ${rest}m`
}

/**
 * The ticks over the bar column: one per minute while that stays readable,
 * then a wider step. The scale's end is a tick only when the step divides it.
 */
export function scaleTicks(scaleMs: number): ScaleTick[] {
  const minutes = scaleMs / MINUTE_MS
  const step =
    TICK_STEPS_MIN.find((candidate) => minutes / candidate <= MAX_TICK_INTERVALS) ??
    TICK_STEPS_MIN[TICK_STEPS_MIN.length - 1]
  const ticks: ScaleTick[] = []
  for (let m = 0; m <= minutes; m += step) ticks.push({ label: tickLabel(m), left: m / minutes })
  return ticks
}

export interface BarSegment {
  field: TimeCategoryField
  color: string
  /** 0–1 of the bar's own length. */
  share: number
}

export interface Bar {
  /** 0–1 of the track; a bar past the scale fills it. */
  width: number
  /** Longer than the scale: drawn full and cut, its total read on the right. */
  cut: boolean
  segments: BarSegment[]
}

/** A row's bar on the session's scale: its four categories in stacking order. */
export function barOf(times: CategoryTimes, scaleMs: number): Bar {
  const total = busyOf(times)
  return {
    width: scaleMs > 0 ? Math.min(total / scaleMs, 1) : 0,
    cut: total > scaleMs,
    segments: TIME_CATEGORIES.filter((c) => times[c.field] > 0).map((c) => ({
      field: c.field,
      color: c.color,
      share: times[c.field] / total,
    })),
  }
}

/** A turn's time per category. A question or a plan approval is the user answering, not work. */
export function turnTimes(turn: StatsTurnSegment): CategoryTimes {
  const times: CategoryTimes = { apiMs: turn.apiMs, localToolMs: 0, mcpMs: 0, subagentMs: 0 }
  for (const tool of turn.tools) {
    if (tool.kind === 'local') times.localToolMs += tool.ms
    else if (tool.kind === 'mcp') times.mcpMs += tool.ms
    else if (tool.kind === 'subagent') times.subagentMs += tool.ms
  }
  return times
}

/** The outline glyph a step row leads with (80b): a tool, an MCP tool, a subagent, or the reply. */
export type StepGlyph = 'tool' | 'mcp' | 'subagent' | 'reply'

export interface StepRow {
  /** Unique within its message. */
  key: string
  /** `Bash · pnpm build`, `Read ×4`, `Read ×3, Grep`, `subagent · review the diff`, `reply`. */
  name: string
  glyph: StepGlyph
  times: CategoryTimes
  busyMs: number
  cost: number
}

function toolDisplayName(tool: StatsTurnSegment['tools'][number]): string {
  return tool.kind === 'subagent' ? 'subagent' : formatToolName(tool.name)
}

function glyphOf(kind: StatsTurnSegment['tools'][number]['kind']): StepGlyph {
  return kind === 'mcp' ? 'mcp' : kind === 'subagent' ? 'subagent' : 'tool'
}

interface NamedStep {
  name: string
  glyph: StepGlyph
  /** Set only for a step that may fold into its neighbours: one tool, no label, not a subagent. */
  mergeKey: string | null
}

/**
 * What a turn did, by name. No tool: the reply. One tool: its name, with
 * its label when it has one. Several (parallel calls): every name, counted,
 * in the order they were first called, and no label.
 */
export function nameStep(turn: StatsTurnSegment): NamedStep {
  const tools = turn.tools
  if (tools.length === 0) return { name: 'reply', glyph: 'reply', mergeKey: null }
  const work = tools.find((tool) => tool.kind !== 'human') ?? tools[0]
  const glyph = glyphOf(work.kind)

  if (tools.length === 1) {
    const tool = tools[0]
    const base = toolDisplayName(tool)
    if (tool.label) return { name: `${base} · ${tool.label}`, glyph, mergeKey: null }
    return { name: base, glyph, mergeKey: tool.kind === 'subagent' ? null : base }
  }

  const counts = new Map<string, number>()
  for (const tool of tools) {
    const name = toolDisplayName(tool)
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  const name = [...counts].map(([n, count]) => (count > 1 ? `${n} ×${count}` : n)).join(', ')
  return { name, glyph, mergeKey: null }
}

/**
 * A message's steps as rows: one per turn, except that consecutive turns
 * which ran the same single tool with no label fold into one ("Read ×4")
 * with their time and cost summed. Subagents, labelled steps, several-tool
 * steps and replies never merge (80c).
 */
export function stepRows(turns: readonly StatsTurnSegment[]): StepRow[] {
  const rows: Array<StepRow & { mergeKey: string | null; count: number; baseName: string }> = []
  turns.forEach((turn, i) => {
    const named = nameStep(turn)
    const times = turnTimes(turn)
    const last = rows[rows.length - 1]
    if (last && named.mergeKey !== null && last.mergeKey === named.mergeKey) {
      last.count += 1
      for (const c of TIME_CATEGORIES) last.times[c.field] += times[c.field]
      last.busyMs = busyOf(last.times)
      last.cost += turn.cost
      last.name = `${last.baseName} ×${last.count}`
      return
    }
    rows.push({
      key: turn.uuid || `turn-${i}`,
      name: named.name,
      baseName: named.name,
      glyph: named.glyph,
      times,
      busyMs: busyOf(times),
      cost: turn.cost,
      mergeKey: named.mergeKey,
      count: 1,
    })
  })
  return rows.map(({ key, name, glyph, times, busyMs, cost }) => ({ key, name, glyph, times, busyMs, cost }))
}

/** A message with its chronological place — what keeps it open across a re-sort. */
export interface IndexedMessage {
  index: number
  message: StatsMessage
  busyMs: number
}

export function indexMessages(messages: readonly StatsMessage[]): IndexedMessage[] {
  return messages.map((message, index) => ({ index, message, busyMs: messageBusyMs(message) }))
}

/** The list's three orders; ties keep the order the session ran them in. */
export function orderMessages(
  messages: readonly IndexedMessage[],
  order: MessageOrder
): IndexedMessage[] {
  const sorted = [...messages]
  if (order === 'longest') sorted.sort((a, b) => b.busyMs - a.busyMs || a.index - b.index)
  else if (order === 'cost') sorted.sort((a, b) => b.message.cost - a.message.cost || a.index - b.index)
  else sorted.sort((a, b) => a.index - b.index)
  return sorted
}

export type ListRow =
  | { kind: 'message'; key: string; item: IndexedMessage; open: boolean; live: boolean }
  | { kind: 'step'; key: string; step: StepRow }
  | { kind: 'outside'; key: string; cost: number }

/**
 * Every row of the list, in order: each message, its steps under it when it
 * is open, and — last in every order, only when it is not zero — the cost
 * that belongs to no message (80c "THE END OF THE LIST").
 *
 * `open` holds chronological indexes, so sorting keeps open messages open.
 * `live` marks the session's last message as the one still in flight.
 */
export function listRows({
  messages,
  order,
  open,
  live,
  offMessageCost,
}: {
  messages: readonly StatsMessage[]
  order: MessageOrder
  open: ReadonlySet<number>
  live: boolean
  offMessageCost: number
}): ListRow[] {
  const rows: ListRow[] = []
  const lastIndex = messages.length - 1
  for (const item of orderMessages(indexMessages(messages), order)) {
    const isOpen = open.has(item.index)
    rows.push({
      kind: 'message',
      key: `m${item.index}`,
      item,
      open: isOpen,
      live: live && item.index === lastIndex,
    })
    if (isOpen) {
      for (const step of stepRows(item.message.turns)) {
        rows.push({ kind: 'step', key: `m${item.index}-${step.key}`, step })
      }
    }
  }
  if (offMessageCost >= COST_SHOWN_FROM) rows.push({ kind: 'outside', key: 'outside', cost: offMessageCost })
  return rows
}

/** "N messages · M steps": the leading group is not a message, its turns are steps. */
export function listCounts(messages: readonly StatsMessage[]): { messages: number; steps: number } {
  return {
    messages: messages.filter((m) => m.kind === 'prompt').length,
    steps: messages.reduce((total, m) => total + m.turns.length, 0),
  }
}

/** How many messages the quick dialog's SLOWEST MESSAGES lists (80e; as many as SLOWEST TURNS did). */
export const SLOWEST_MESSAGE_COUNT = 3

/** A measured phase is never drawn thinner than this, or a 40ms call would vanish (10e). */
export const MIN_SEGMENT_PX = 3

export interface SlowestPhase {
  key: string
  color: string
  ms: number
  /** Of the slowest listed message's busy time. */
  share: number
}

export interface SlowestMessage {
  /** Chronological position, 0-based. */
  index: number
  message: StatsMessage
  busyMs: number
  phases: SlowestPhase[]
}

/**
 * A message's phases in the order they ran — each turn's API wait, then its
 * tool calls — with neighbours of one category joined, so a message of forty
 * turns still reads as a handful of runs (80e draws api · subagents · api).
 */
function phasesOf(message: StatsMessage): Array<{ color: string; ms: number }> {
  const colorOf = (field: TimeCategoryField) =>
    TIME_CATEGORIES.find((c) => c.field === field)?.color ?? TIME_CATEGORIES[0].color
  const fieldOf = (kind: 'local' | 'mcp' | 'subagent'): TimeCategoryField =>
    kind === 'mcp' ? 'mcpMs' : kind === 'subagent' ? 'subagentMs' : 'localToolMs'

  const phases: Array<{ color: string; ms: number }> = []
  const push = (color: string, ms: number) => {
    if (ms <= 0) return
    const last = phases[phases.length - 1]
    if (last && last.color === color) last.ms += ms
    else phases.push({ color, ms })
  }
  for (const turn of message.turns) {
    push(colorOf('apiMs'), turn.apiMs)
    for (const tool of turn.tools) {
      if (tool.kind !== 'human') push(colorOf(fieldOf(tool.kind)), tool.ms)
    }
  }
  return phases
}

/**
 * 80e's SLOWEST MESSAGES: the messages that took the most busy time, longest
 * first, every phase measured against the slowest of them so the rows share
 * one ruler. Messages that measured nothing are left out; ties keep the
 * session's order.
 */
export function slowestMessages(
  messages: readonly StatsMessage[],
  limit: number = SLOWEST_MESSAGE_COUNT
): SlowestMessage[] {
  const ranked = indexMessages(messages)
    .filter((item) => item.busyMs > 0)
    .sort((a, b) => b.busyMs - a.busyMs || a.index - b.index)
    .slice(0, limit)
  const longest = ranked[0]?.busyMs ?? 0
  return ranked.map(({ index, message, busyMs }) => ({
    index,
    message,
    busyMs,
    phases: phasesOf(message).map((phase, i) => ({
      key: String(i),
      color: phase.color,
      ms: phase.ms,
      share: phase.ms / longest,
    })),
  }))
}

export interface ContextPoint {
  /** 0–1 along the chart. */
  x: number
  tokens: number
  /** The message compacted the context: the line drops at this point. */
  compacted: boolean
}

/**
 * CONTEXT BY MESSAGE (80b): what each message's last turn put in front of the
 * model, in order, with its peak and where it is now. No threshold.
 */
export function contextSeries(messages: readonly StatsMessage[]): {
  points: ContextPoint[]
  peak: number
  now: number
} {
  const n = messages.length
  const points = messages.map((m, i) => ({
    x: n < 2 ? 0 : i / (n - 1),
    tokens: m.contextTokens,
    compacted: m.compactions > 0,
  }))
  return {
    points,
    peak: points.reduce((max, p) => Math.max(max, p.tokens), 0),
    now: points[n - 1]?.tokens ?? 0,
  }
}
