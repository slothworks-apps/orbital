import type { ProviderStats } from '@orbital/shared/stats'
import type { StatsTotals } from '../lib/types'
import { formatCost, type CostReading } from './format'

/** What the stats say of money that is not all known, by window and by provider (canvas 84f). Pure. */

export function providerCost(p: Pick<ProviderStats, 'cost' | 'costEstimated' | 'unpricedSessions'>): CostReading {
  return { total: p.cost ?? 0, known: p.cost !== null, estimated: p.costEstimated > 0, partial: p.unpricedSessions > 0 }
}

/** The window's cost. A window without sessions costs nothing, which is known. */
export function totalsCost(totals: StatsTotals): CostReading {
  const partial = totals.costPartial === true
  return {
    total: totals.costTotal,
    known: !(partial && totals.costPerSession === null),
    estimated: (totals.costEstimated ?? 0) > 0,
    partial,
  }
}

/** The line under the window's cost: how much of it is an estimate and what is missing. Null where all of it is exact. */
export function costNote(totals: StatsTotals): string | null {
  const { known, estimated, partial } = totalsCost(totals)
  const unpriced = totals.unpricedSessions ?? 0
  const missing = partial && unpriced > 0 ? `${unpriced} ${unpriced === 1 ? 'session' : 'sessions'} without a price` : null
  if (!known || !estimated) return missing
  const amount = totals.costEstimated ?? 0
  if (missing) return `~${formatCost(amount)} estimated · ${missing}`
  return amount >= totals.costTotal ? 'all of it estimated' : `~${formatCost(amount)} of it estimated`
}

/** The table's last row. The sum is known as soon as a part of it is. */
export function together(providers: readonly ProviderStats[]): { sessionCount: number; tokens: number; cost: CostReading } {
  const costs = providers.map(providerCost)
  return {
    sessionCount: providers.reduce((sum, p) => sum + p.sessionCount, 0),
    tokens: providers.reduce((sum, p) => sum + p.tokens, 0),
    cost: {
      total: costs.reduce((sum, c) => sum + c.total, 0),
      known: costs.some((c) => c.known),
      estimated: costs.some((c) => c.estimated),
      partial: costs.some((c) => c.partial || !c.known),
    },
  }
}
