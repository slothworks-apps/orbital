import { memo, useCallback, useMemo, useState, type ReactNode } from 'react'
import { swatch } from '../lib/palette'
import type { StatsMessage } from '../lib/types'
import { Segmented } from '../ui/Segmented'
import { PANEL_CLASS, PANEL_LABEL_CLASS, TIME_CATEGORIES } from './constants'
import { formatClock, formatCost, formatStatsDuration } from './format'
import {
  COST_SHOWN_FROM,
  barOf,
  barScaleMs,
  listCounts,
  listRows,
  messageLabel,
  scaleTicks,
  type Bar,
  type ListRow,
  type MessageOrder,
  type StepGlyph,
} from './messages'

/**
 * MESSAGES (canvas 80b, 80c): one row per message the user sent, ▸ opening
 * its steps underneath, on one bar scale for the whole session. Fills the
 * left column and scrolls; never pages. Rows only open and close — they are
 * not links.
 *
 * The grouping, merging, scale and orders are in `messages.ts`; this file is
 * the canvas's chrome around them.
 */

/** 80b's six columns: caret, sent, message, bar, total, cost. */
const COLUMNS = 'grid-cols-[14px_42px_236px_minmax(0,1fr)_64px_56px]'

const ORDERS: Array<{ value: MessageOrder; label: string }> = [
  { value: 'chronological', label: 'chronological' },
  { value: 'longest', label: 'longest first' },
  { value: 'cost', label: 'most expensive first' },
]

/** 80c's live tail: the hatch the in-flight message's bar ends in. */
const LIVE_HATCH = `repeating-linear-gradient(135deg,${swatch('ink-900', 0.55)} 0 1px,transparent 1px 4px)`

/** The outline each step leads with, in its category's hue; a subagent's is round (80b). */
const GLYPH_COLOR: Record<StepGlyph, string> = {
  tool: TIME_CATEGORIES[1].color,
  mcp: TIME_CATEGORIES[2].color,
  subagent: TIME_CATEGORIES[3].color,
  reply: TIME_CATEGORIES[0].color,
}

export function MessageList({
  messages,
  offMessageCost,
  unmatchedSubagentCost,
  live,
  unlisted = null,
}: {
  messages: StatsMessage[]
  offMessageCost: number
  /** The part of it that is subagent runs no call was found for: it words the closing row. */
  unmatchedSubagentCost: number
  /** The session is running: its last message is still in flight (80c). */
  live: boolean
  /** The provider's name, where what was measured does not say which message it was for. */
  unlisted?: string | null
}) {
  const [order, setOrder] = useState<MessageOrder>('chronological')
  // Chronological indexes, so a re-sort keeps open messages open (80c).
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set())

  const scaleMs = useMemo(() => barScaleMs(messages), [messages])
  const ticks = useMemo(() => scaleTicks(scaleMs), [scaleMs])
  const counts = listCounts(messages)
  const rows = useMemo(
    () => listRows({ messages, order, open, live, offMessageCost, unmatchedSubagentCost }),
    [messages, order, open, live, offMessageCost, unmatchedSubagentCost]
  )

  // Stable, so a row that did not change is not drawn again when another opens.
  const toggle = useCallback(
    (index: number) =>
      setOpen((current) => {
        const next = new Set(current)
        if (next.has(index)) next.delete(index)
        else next.add(index)
        return next
      }),
    []
  )

  if (unlisted) {
    return (
      <section aria-label="Messages" className={`${PANEL_CLASS} flex min-h-0 min-w-0 flex-1 flex-col px-5 pb-3.5 pt-4`}>
        <div className={PANEL_LABEL_CLASS}>MESSAGES</div>
        <Nothing title="No split by message" text={`${unlisted} sessions are measured as a whole`} />
      </section>
    )
  }

  return (
    <section
      aria-label="Messages"
      className={`${PANEL_CLASS} flex min-h-0 min-w-0 flex-1 flex-col px-5 pb-3.5 pt-4`}
    >
      <div className="flex flex-none items-center gap-[14px]">
        <div className={PANEL_LABEL_CLASS}>MESSAGES</div>
        <div className="font-mono fs-10.5 text-ink-900/50">
          {counts.messages} messages · {counts.steps} steps
        </div>
        <span className="flex-1" />
        <div className="flex gap-[14px] font-mono fs-10 text-ink-900/70">
          {TIME_CATEGORIES.map((category) => (
            <span key={category.field} className="flex items-center gap-[5px]">
              <span className="block h-[7px] w-[7px] rounded-[2px]" style={{ background: category.color }} />
              {category.label}
            </span>
          ))}
        </div>
      </div>

      <div className="mt-3 flex flex-none items-center gap-2.5">
        <Segmented label="Order messages by" size="tab" options={ORDERS} value={order} onChange={setOrder} />
        <span className="flex-1" />
        <span className="font-mono fs-10 text-ink-900/45">
          one row per message you sent · ▸ opens its steps
        </span>
      </div>

      <div
        className={`mt-3 grid flex-none ${COLUMNS} items-end gap-x-2.5 border-b border-line/10 pb-1.5 font-mono fs-9.5 tracking-[0.12em] text-ink-900/45`}
      >
        <span />
        <span>SENT</span>
        <span>MESSAGE</span>
        <span className="relative block h-[11px] tracking-normal">
          {ticks.map((tick) => (
            <span
              key={tick.label}
              className="absolute top-0 -translate-x-1/2"
              style={{ left: `${tick.left * 100}%` }}
            >
              {tick.label}
            </span>
          ))}
        </span>
        <span className="text-right">TOTAL</span>
        <span className="text-right">COST</span>
      </div>

      {messages.length === 0 ? (
        <Nothing title="No messages yet" text="a row appears for each message you send" />
      ) : (
        <div className="-mr-2 min-h-0 flex-1 overflow-y-auto pr-2 [scrollbar-color:color-mix(in_oklab,var(--color-line)_25%,transparent)_transparent] [scrollbar-width:thin]">
          {rows.map((row) => (
            <Row key={row.key} row={row} scaleMs={scaleMs} onToggle={toggle} />
          ))}
        </div>
      )}

      <PermissionCaveat />
    </section>
  )
}

function Nothing({ title, text }: { title: string; text: string }) {
  return (
    <div className="grid flex-1 place-items-center text-center">
      <div>
        <div className="fs-14 font-semibold">{title}</div>
        <div className="mt-1.5 font-mono fs-10.5 text-ink-900/55">{text}</div>
      </div>
    </div>
  )
}

const Row = memo(function Row({
  row,
  scaleMs,
  onToggle,
}: {
  row: ListRow
  scaleMs: number
  onToggle: (index: number) => void
}) {
  if (row.kind === 'outside') {
    // What belongs to no message: billed, not timed — no caret, no bar, a dash for time (80c).
    return (
      <RowShell>
        <span />
        <span />
        <RowText muted>{row.label}</RowText>
        <span />
        <span className="text-right text-ink-900/60">—</span>
        <span className="text-right text-ink-300/75">{formatCost(row.cost)}</span>
      </RowShell>
    )
  }

  if (row.kind === 'step') {
    const { step } = row
    return (
      <RowShell tinted>
        <span />
        <span />
        <span className="flex min-w-0 items-center gap-[7px] overflow-hidden whitespace-nowrap">
          <span className="block w-3 flex-none" />
          <span
            aria-hidden
            className={`block h-[7px] w-[7px] flex-none border-[1.2px] ${
              step.glyph === 'subagent' ? 'rounded-full' : 'rounded-[2px]'
            }`}
            style={{ borderColor: GLYPH_COLOR[step.glyph] }}
          />
          <span className="min-w-0 truncate font-sans fs-12.5 text-ink-500/80">{step.name}</span>
        </span>
        <RowBar bar={barOf(step.times, scaleMs)} live={false} />
        <span className="whitespace-nowrap text-right text-ink-500/80">
          {formatStatsDuration(step.busyMs)}
        </span>
        <span className="text-right text-ink-300/75">
          {step.cost >= COST_SHOWN_FROM ? formatCost(step.cost) : '—'}
        </span>
      </RowShell>
    )
  }

  const { item, open, live } = row
  const { message } = item
  const ellipsis = live ? '…' : ''
  const label = messageLabel(message)
  return (
    <RowShell tinted={open} onClick={() => onToggle(item.index)} expanded={open}>
      <span className="cursor-pointer text-center fs-9 text-ink-900/55">
        <span
          className="inline-block transition-transform duration-[180ms] ease-[ease]"
          style={{ transform: open ? 'rotate(90deg)' : 'none' }}
        >
          ▸
        </span>
      </span>
      <span className="text-ink-900/60">{message.at === null ? '' : formatClock(message.at)}</span>
      <span className="flex min-w-0 items-center overflow-hidden whitespace-nowrap">
        <RowText muted={label.muted}>{label.text}</RowText>
      </span>
      <RowBar bar={barOf(message, scaleMs)} live={live} />
      <span className={`whitespace-nowrap text-right ${live ? 'text-ink-900/70' : 'text-ink-100'}`}>
        {formatStatsDuration(item.busyMs)}
        {ellipsis}
      </span>
      <span className="text-right text-ink-300/75">
        {formatCost(message.cost)}
        {ellipsis}
      </span>
    </RowShell>
  )
}, sameRow)

/**
 * Whether a row would draw the same again. `listRows` builds its rows anew on
 * every open, close and re-sort; what they are made of — the message, the
 * step — keeps its identity, and that is what is compared.
 */
function sameRow(
  a: { row: ListRow; scaleMs: number; onToggle: (index: number) => void },
  b: { row: ListRow; scaleMs: number; onToggle: (index: number) => void }
): boolean {
  if (a.scaleMs !== b.scaleMs || a.onToggle !== b.onToggle || a.row.kind !== b.row.kind) return false
  if (a.row.kind === 'message' && b.row.kind === 'message') {
    return (
      a.row.item.message === b.row.item.message &&
      a.row.item.index === b.row.item.index &&
      a.row.open === b.row.open &&
      a.row.live === b.row.live
    )
  }
  if (a.row.kind === 'step' && b.row.kind === 'step') return a.row.step === b.row.step
  if (a.row.kind === 'outside' && b.row.kind === 'outside') {
    return a.row.cost === b.row.cost && a.row.label === b.row.label
  }
  return false
}

/** 80c: 28px rows on a hairline; an open message and its steps sit on a faint tint. */
function RowShell({
  tinted = false,
  onClick,
  expanded,
  children,
}: {
  tinted?: boolean
  onClick?: () => void
  expanded?: boolean
  children: ReactNode
}) {
  return (
    <div
      onClick={onClick}
      role={onClick ? 'button' : undefined}
      aria-expanded={onClick ? expanded : undefined}
      className={`grid h-7 ${COLUMNS} items-center gap-x-2.5 border-b border-line/4 font-mono fs-11 ${
        tinted ? 'bg-line/5' : ''
      } ${onClick ? 'cursor-pointer' : ''}`}
    >
      {children}
    </div>
  )
}

function RowText({ muted = false, children }: { muted?: boolean; children: ReactNode }) {
  return (
    <span
      className={`min-w-0 truncate font-sans fs-12.5 ${muted ? 'italic text-ink-900/55' : 'text-ink-100/92'}`}
    >
      {children}
    </span>
  )
}

/**
 * A row's bar on the session's scale (80b): the four categories in stacking
 * order, parted by a pixel; a bar past the scale fills the track and ends in
 * a cut, the live message's in a hatched tail.
 */
function RowBar({ bar, live }: { bar: Bar; live: boolean }) {
  return (
    <span className="relative block h-2 rounded-[2px] bg-line/5">
      <span
        className="absolute inset-y-0 left-0 flex gap-px overflow-hidden rounded-[2px]"
        style={{ width: `${bar.width * 100}%` }}
      >
        {bar.segments.map((segment) => (
          <span
            key={segment.field}
            className="block h-full"
            style={{ width: `${segment.share * 100}%`, background: segment.color }}
          />
        ))}
      </span>
      {live && (
        <span
          aria-hidden
          className="absolute inset-y-0 block w-[26px] rounded-r-[2px]"
          style={{ left: `${bar.width * 100}%`, background: LIVE_HATCH }}
        />
      )}
      {bar.cut && (
        <span
          aria-hidden
          className="absolute -inset-y-[3px] right-1.5 block w-1.5 skew-x-[-20deg] border-x border-ink-100/50 bg-panel-solid"
        />
      )}
    </span>
  )
}

/**
 * The permission footnote, always under the list, in 10j's words: which
 * sessions have their prompts cut out of tool time, and which cannot. Stated
 * once rather than per step — no step of a terminal session can say whether a
 * prompt was shown.
 */
function PermissionCaveat() {
  return (
    <div className="mt-2.5 flex flex-none gap-[9px] rounded-[10px] border border-line/10 bg-space/45 px-[13px] py-[11px]">
      <span className="font-mono fs-11 text-warning">†</span>
      <div className="fs-11.5 leading-[1.55] text-pretty text-ink-900/75">
        Permission prompts: Orbital-run sessions only — the runner times prompt shown → answered,
        and the wait is cut out of the tool or subagent call exactly like a question. Terminal
        sessions cannot measure it: their local-tool time still includes the wait, they are marked{' '}
        <span className="font-mono text-warning">†</span> and read as an upper bound, and their
        count line has no permissions part.
      </div>
    </div>
  )
}
