import type { SessionStatsDetail } from '../lib/types'
import { PANEL_CLASS, PANEL_LABEL_CLASS } from './constants'
import { formatCost, formatStatsDuration, formatTokens } from './format'
import { sessionToolRows } from './leaderboard'
import { Scroller } from './Scroller'
import { ToolBar, ToolNameCell } from './ToolLeaderboard'

/**
 * TOOLS and SUBAGENTS (canvas 80b), beside the message list:
 * the leaderboard's rows for this one session — name, calls, errors, total
 * time, longest first — then each subagent run with its description, type,
 * time and cost. Scrolls in place when a session used many tools.
 */

const TOOL_COLUMNS = 'grid-cols-[150px_minmax(0,1fr)_38px_34px_52px]'

export function SessionToolsPanel({ detail }: { detail: SessionStatsDetail }) {
  const tools = sessionToolRows(detail.rollup.toolBreakdown)
  const subagents = detail.subagents
  const subagentMs = subagents.reduce((total, run) => total + run.ms, 0)

  return (
    <section
      aria-label="Tools and subagents"
      className={`${PANEL_CLASS} flex min-h-0 flex-1 flex-col gap-2.5 overflow-hidden px-[18px] py-4`}
    >
      <div className="flex items-baseline gap-2.5">
        <div className={PANEL_LABEL_CLASS}>TOOLS</div>
        <span className="flex-1" />
        <span className="font-mono fs-10 text-ink-900/45">longest first</span>
      </div>
      <div
        className={`grid ${TOOL_COLUMNS} gap-x-2.5 border-b border-line/8 pb-1.5 font-mono fs-9 tracking-[0.12em] text-ink-900/45`}
      >
        <span>TOOL</span>
        <span />
        <span className="text-right">CALLS</span>
        <span className="text-right">ERR</span>
        <span className="text-right">TOTAL</span>
      </div>

      <Scroller wrapperClassName="flex-1" className="flex h-full flex-col gap-2.5 pr-1">
        {tools.length === 0 ? (
          <div className="font-mono fs-11 text-ink-900/60">no tool calls in this session</div>
        ) : (
          <div
            className={`grid ${TOOL_COLUMNS} items-center gap-x-2.5 gap-y-2 font-mono fs-11 text-ink-100`}
          >
            {tools.map((row) => (
              <ToolRow key={row.tool} row={row} />
            ))}
          </div>
        )}

        {subagents.length > 0 && (
          <>
            <div className="mt-2 flex items-baseline gap-2.5">
              <div className={PANEL_LABEL_CLASS}>SUBAGENTS</div>
              <span className="flex-1" />
              <span className="font-mono fs-10 text-ink-900/45">
                {subagents.length} · {formatStatsDuration(subagentMs)}
              </span>
            </div>
            <div className="font-mono fs-11 text-ink-100">
              {subagents.map((run) => (
                <div
                  key={run.useId}
                  className="grid grid-cols-[minmax(0,1fr)_64px_50px] items-baseline gap-3 border-b border-line/5 py-1.5"
                >
                  <span className="min-w-0 truncate">
                    {run.description !== '' && (
                      <span className="font-sans fs-12.5 text-ink-100">{run.description} </span>
                    )}
                    <span className="text-ink-900/50">{run.agentType}</span>
                  </span>
                  <span className="text-right">{formatStatsDuration(run.ms)}</span>
                  <span className="text-right text-ink-300/75">{formatCost(run.cost)}</span>
                </div>
              ))}
            </div>
          </>
        )}
      </Scroller>
    </section>
  )
}

function ToolRow({ row }: { row: ReturnType<typeof sessionToolRows>[number] }) {
  return (
    <>
      <ToolNameCell tool={row.tool} isMcp={row.isMcp} />
      <ToolBar width={row.width} isMcp={row.isMcp} />
      <span className="text-right text-ink-300/75">{formatTokens(row.calls)}</span>
      {/* Errors in plain ink, a dash for none (80b). */}
      {row.errors > 0 ? (
        <span className="text-right text-ink-300/75">{formatTokens(row.errors)}</span>
      ) : (
        <span className="text-right text-ink-900/35">—</span>
      )}
      <span className="text-right">{formatStatsDuration(row.ms)}</span>
    </>
  )
}
