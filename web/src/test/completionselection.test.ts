import { describe, expect, it } from 'vitest'
import { completionFilter, enterAccepts, keepShownOrder, selectionAfter } from '../lib/completionSelection'

describe('selectionAfter', () => {
  const filter = completionFilter({ kind: 'mention', prefix: '', of: null })

  it('follows the selected row when the same list reorders', () => {
    expect(selectionAfter({ filter, ids: ['a', 'b', 'c'], selected: 1 }, { filter, ids: ['b', 'c', 'a'] })).toBe(0)
    expect(selectionAfter({ filter, ids: ['a', 'b', 'c'], selected: 2 }, { filter, ids: ['b', 'a', 'd', 'c'] })).toBe(3)
  })

  it('returns to the top on a new filter, or when the row is gone', () => {
    const typed = completionFilter({ kind: 'mention', prefix: 'c', of: null })
    expect(selectionAfter({ filter, ids: ['a', 'b'], selected: 1 }, { filter: typed, ids: ['a', 'b'] })).toBe(0)
    expect(selectionAfter({ filter, ids: ['a', 'b'], selected: 1 }, { filter, ids: ['a', 'c'] })).toBe(0)
  })

  it('tells a typed kind from the same text as a filter', () => {
    expect(completionFilter({ kind: 'mention', prefix: '', of: 'tag' })).not.toBe(filter)
  })
})

describe('keepShownOrder', () => {
  const id = (s: string) => s

  it('keeps the rows shown in their places and puts new ones after', () => {
    expect(keepShownOrder(['c', 'a', 'd', 'b'], id, ['a', 'b', 'c'])).toEqual(['a', 'b', 'c', 'd'])
  })

  it('drops what is gone and takes a fresh list as it comes', () => {
    expect(keepShownOrder(['c', 'a'], id, ['a', 'b', 'c'])).toEqual(['a', 'c'])
    expect(keepShownOrder(['c', 'a'], id, null)).toEqual(['c', 'a'])
  })
})

describe('enterAccepts', () => {
  const mention = (prefix: string, of: 'tag' | 'session' | null = null) => ({ kind: 'mention', prefix, of })

  it('leaves ⏎ to the composer on a bare #word nobody moved through', () => {
    expect(enterAccepts(mention('refactor'), false)).toBe(false)
  })

  it('accepts on # alone, on a typed kind, and once the user moved', () => {
    expect(enterAccepts(mention(''), false)).toBe(true)
    expect(enterAccepts(mention('', 'tag'), false)).toBe(true)
    expect(enterAccepts(mention('fi', 'session'), false)).toBe(true)
    expect(enterAccepts(mention('refactor'), true)).toBe(true)
  })

  it('leaves the / and @ lists as they were', () => {
    expect(enterAccepts({ kind: 'command', prefix: 'rev' }, false)).toBe(true)
    expect(enterAccepts({ kind: 'file', prefix: 'src' }, false)).toBe(true)
  })
})
