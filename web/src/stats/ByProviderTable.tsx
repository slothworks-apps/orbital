import type { ProviderStats } from '@orbital/shared/stats'
import type { StatsWindow } from '../lib/types'
import { providerCost, together } from './byProvider'
import { PANEL_CLASS } from './constants'
import { ESTIMATE_NOTE, formatCostReading, formatTokens, type CostReading } from './format'

const COLUMNS = 'grid grid-cols-[1.2fr_.7fr_.7fr_1.4fr] items-center gap-5'
const ROW = 'border-t border-line/8 py-2.5 fs-13 leading-[1.5] text-ink-600/90'

const WINDOW_WORDS: Record<StatsWindow, string> = { '24h': '24 HOURS', '7d': '7 DAYS', '30d': '30 DAYS', all: 'ALL TIME' }

/** What each provider took of the window (canvas 84f BY PROVIDER), under the cost tile's link. */
export function ByProviderTable({ providers, window: statsWindow }: { providers: readonly ProviderStats[]; window: StatsWindow }) {
  const all = together(providers)
  return (
    <section aria-label="By provider" className={`${PANEL_CLASS} max-w-[640px] px-[30px] py-[26px]`}>
      <div className={`${COLUMNS} py-2.5 font-mono fs-10 tracking-[0.12em] text-ink-900/60`}>
        <span className="whitespace-nowrap">BY PROVIDER · {WINDOW_WORDS[statsWindow]}</span>
        <span>SESSIONS</span>
        <span>TOKENS</span>
        <span>COST</span>
      </div>
      {providers.map((p) => (
        <div key={p.provider} className={`${COLUMNS} ${ROW}`}>
          <span className="truncate font-semibold text-ink-100">{p.name}</span>
          <span>{p.sessionCount}</span>
          <span>{formatTokens(p.tokens)}</span>
          <Cost cost={providerCost(p)} />
        </div>
      ))}
      <div className={`${COLUMNS} ${ROW}`}>
        <span className="font-bold text-ink-100">Together</span>
        <span>{all.sessionCount}</span>
        <span>{formatTokens(all.tokens)}</span>
        <span className="font-semibold text-ink-100" title={all.cost.estimated ? ESTIMATE_NOTE : undefined}>
          {all.cost.partial && all.cost.known !== false
            ? `at least ${formatCostReading({ ...all.cost, partial: false })}`
            : formatCostReading(all.cost)}
        </span>
      </div>
    </section>
  )
}

function Cost({ cost }: { cost: CostReading }) {
  if (cost.known === false) return <span className="text-ink-900/60">{formatCostReading(cost)}</span>
  return (
    <span title={cost.estimated ? ESTIMATE_NOTE : undefined}>
      {formatCostReading(cost)}
      {cost.estimated && <span className="text-ink-900/60"> estimated</span>}
    </span>
  )
}
