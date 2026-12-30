import { useState, type ReactNode } from 'react'
import type { ProviderStats } from '@orbital/shared/stats'
import type { StatsTotals, StatsWindow } from '../lib/types'
import { costNote, totalsCost } from './byProvider'
import { ByProviderTable } from './ByProviderTable'
import { PANEL_CLASS, PANEL_LABEL_CLASS, TIME_CATEGORIES, TRACK_COLOR } from './constants'
import { CostHero } from './CostHero'
import { waitCountLine, windowWaitCounts } from './humanWait'
import { WaitTile } from './WaitParts'
import {
  formatCostAmount,
  formatDeltaPercent,
  formatPercent,
  formatStatsDuration,
  formatTokens,
  splitTokens,
} from './format'

/**
 * The dashboard's stat tiles (canvas 10a, 10i): total tokens, cost, agent
 * busy time with its four-way split, and the time spent waiting on the user
 * beside it — a count by default, the time too with the switch on.
 *
 * Widths are 10i's own 244 / 244 / 674 / 162 over its 1360px content column,
 * expressed as flex weights so the row keeps those proportions at any window
 * size instead of pinning the page to a 1440px artboard.
 */

function Tile({
  label,
  weight,
  aside,
  children,
}: {
  label: string
  weight: number
  aside?: ReactNode
  children: ReactNode
}) {
  return (
    <section
      aria-label={label}
      style={{ flex: `${weight} 1 0` }}
      className={`${PANEL_CLASS} min-w-0 px-[18px] py-4`}
    >
      <div className="flex items-baseline gap-[14px]">
        <div className={PANEL_LABEL_CLASS}>{label}</div>
        {aside !== undefined && (
          <>
            <span className="flex-1" />
            <div className="font-mono fs-10.5 text-ink-900/55">{aside}</div>
          </>
        )}
      </div>
      {children}
    </section>
  )
}

/** 10e's hero numeral: mono 40/1 at −.02em, the unit at 24 and .75 alpha. */
const HERO_CLASS = 'mt-2.5 font-mono fs-40 leading-none tracking-[-0.02em] text-ink-100'
const HERO_UNIT_CLASS = 'fs-24 text-ink-300/75'

const SUB_LINE_CLASS = 'mt-2.5 flex gap-[14px] font-mono fs-10.5 text-ink-900/70'

export function StatsTiles({
  totals,
  costDeltaPct,
  window: statsWindow,
  byProvider = [],
  showWaits,
}: {
  totals: StatsTotals
  costDeltaPct: number | null
  window: StatsWindow
  /** Each provider's part, whatever provider is filtered by. */
  byProvider?: readonly ProviderStats[]
  showWaits: boolean
}) {
  const waits = windowWaitCounts(totals)
  const [split, setSplit] = useState(false)
  const several = byProvider.length > 1
  const note = costNote(totals)
  // "in" is everything that was priced as input — fresh, cached and written —
  // which is the number the cached ratio below is a share of.
  const inputTotal = totals.inputTokens + totals.cacheReadTokens + totals.cacheCreationTokens
  const tokens = splitTokens(inputTotal + totals.outputTokens)

  const busy = totals.busyMs
  const share = (ms: number) => (busy > 0 ? ms / busy : 0)

  return (
    <>
    <div className="flex gap-3">
      <Tile label="TOTAL TOKENS" weight={244}>
        <div className={HERO_CLASS}>
          {tokens.value}
          {tokens.unit && <span className={HERO_UNIT_CLASS}>{tokens.unit}</span>}
        </div>
        <div className={SUB_LINE_CLASS}>
          <span>in {formatTokens(inputTotal)}</span>
          <span>out {formatTokens(totals.outputTokens)}</span>
          {totals.cachedRatio !== null && (
            <span className="text-accent">cached {formatPercent(totals.cachedRatio)}</span>
          )}
        </div>
      </Tile>

      <Tile
        label="COST"
        weight={244}
        aside={
          several ? (
            <button
              type="button"
              aria-expanded={split}
              onClick={() => setSplit((on) => !on)}
              className="cursor-pointer whitespace-nowrap border-0 bg-transparent p-0 text-sky hover:text-sky-soft"
            >
              by provider {split ? '▴' : '▾'}
            </button>
          ) : undefined
        }
      >
        <CostHero cost={totalsCost(totals)} className={HERO_CLASS} unitClassName={HERO_UNIT_CLASS} />
        <div className={`${SUB_LINE_CLASS} ${note !== null ? 'flex-wrap gap-y-1' : ''}`}>
          {note !== null && <span>{note}</span>}
          {note === null && totals.costPerSession !== null && (
            <span>${formatCostAmount(totals.costPerSession)} / session</span>
          )}
          {costDeltaPct !== null && (
            // Amber for a window that cost more than the one before it (10a);
            // a fall is left in the sub-line's own ink — the canvas gives no
            // treatment to a saving, and inventing a green one would read as
            // a goal nobody set.
            <span className={costDeltaPct > 0 ? 'text-warning' : undefined}>
              {formatDeltaPercent(costDeltaPct)} vs prev {statsWindow}
            </span>
          )}
        </div>
      </Tile>

      <Tile
        label="AGENT BUSY TIME"
        weight={674}
        aside={`of ${formatStatsDuration(totals.wallClockMs)} wall clock`}
      >
        <div className="mt-2 flex items-end gap-[26px]">
          <div className="font-mono fs-40 leading-none tracking-[-0.02em] text-ink-100">
            {formatStatsDuration(busy)}
          </div>
          <div className="min-w-0 flex-1">
            <div
              className="flex h-2.5 overflow-hidden rounded-[3px]"
              style={{ background: TRACK_COLOR }}
            >
              {TIME_CATEGORIES.map((category) => (
                <div
                  key={category.field}
                  style={{
                    width: `${share(totals[category.field]) * 100}%`,
                    background: category.color,
                  }}
                />
              ))}
            </div>
            <div className="mt-[9px] flex flex-wrap gap-[18px] font-mono fs-10.5 text-ink-900/80">
              {TIME_CATEGORIES.map((category) => (
                <span key={category.field} className="flex items-center gap-1.5">
                  <span
                    className="block h-2 w-2 rounded-[2px]"
                    style={{ background: category.color }}
                  />
                  {category.label} {formatStatsDuration(totals[category.field])} ·{' '}
                  {formatPercent(share(totals[category.field]))}
                </span>
              ))}
            </div>
          </div>
        </div>
      </Tile>

      <WaitTile
        variant="dashboard"
        timeShown={showWaits}
        ms={totals.humanWaitMs}
        countLine={waitCountLine(waits)}
        // 10e: in a range that mixes terminal and Orbital-run sessions, the
        // permission count covers the Orbital ones only, and the tile says so.
        footnote={
          waits.permissions !== null && totals.timedSessionCount < totals.sessionCount
            ? 'Orbital sessions only'
            : undefined
        }
      />
    </div>
    {several && split && <ByProviderTable providers={byProvider} window={statsWindow} />}
    </>
  )
}
