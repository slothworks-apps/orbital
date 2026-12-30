import type { ProviderStats } from '@orbital/shared/stats'
import { describe, expect, it } from 'vitest'
import type { StatsTotals } from '../lib/types'
import { costNote, providerCost, together, totalsCost } from '../stats/byProvider'
import { formatCostReading } from '../stats/format'

const totals = (over: Partial<StatsTotals>) => ({ costTotal: 148.2, costPerSession: 1.85, ...over }) as StatsTotals
const part = (provider: string, over: Partial<ProviderStats> = {}): ProviderStats => ({
  provider, name: provider, sessionCount: 1, tokens: 100, cost: 10, costEstimated: 0, unpricedSessions: 0, ...over,
})

describe('the cost of a window', () => {
  const said = (over: Partial<StatsTotals>) => [formatCostReading(totalsCost(totals(over))), costNote(totals(over))]

  it('has nothing to add where every price is known, and from a server that says no more', () => {
    expect(said({})).toEqual(['$148.20', null])
    expect(said({ costPartial: false, costEstimated: 0, unpricedSessions: 0 })).toEqual(['$148.20', null])
  })

  it('says how much is an estimate and what is missing', () => {
    expect(said({ costEstimated: 16.8 })).toEqual(['~$148.20', '~$16.80 of it estimated'])
    expect(said({ costEstimated: 148.2 })).toEqual(['~$148.20', 'all of it estimated'])
    expect(said({ costEstimated: 16.8, costPartial: true, unpricedSessions: 3 }))
      .toEqual(['≥ ~$148.20', '~$16.80 estimated · 3 sessions without a price'])
    expect(said({ costPartial: true, unpricedSessions: 1 })).toEqual(['≥ $148.20', '1 session without a price'])
  })

  it('is no amount where nothing has a price', () => {
    expect(said({ costTotal: 0, costPerSession: null, costPartial: true, unpricedSessions: 2 }))
      .toEqual(['no price', '2 sessions without a price'])
    expect(said({ costTotal: 0, costPerSession: null })).toEqual(['$0.00', null])
  })
})

describe('together', () => {
  it('adds up what is known and says that something is not', () => {
    const all = together([part('a'), part('b', { cost: 5, costEstimated: 5 }), part('c', { cost: null, unpricedSessions: 1 })])
    expect(all).toEqual({ sessionCount: 3, tokens: 300, cost: { total: 15, known: true, estimated: true, partial: true } })
  })

  it('is no amount where no provider has a price', () => {
    const none = part('c', { cost: null, unpricedSessions: 1 })
    expect(providerCost(none).known).toBe(false)
    expect(together([none, none]).cost.known).toBe(false)
  })
})
