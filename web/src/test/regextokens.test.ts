import { describe, expect, it } from 'vitest'
import { loadRegexTokenizer } from '../lib/highlight'
import { pathPatternTokens } from '../lib/useRegexTokens'

const plain = (source: string) => (source ? [{ content: source, color: 'regex' }] : [])
const text = (tokens: Array<{ content: string }>) => tokens.map((t) => t.content).join('')

describe('pathPatternTokens', () => {
  it('covers every character as typed, in order', () => {
    for (const p of ['', 'orbital', '/orbital/', '  /a/b/  ', ' ^~/work$ ', '/', '//']) {
      expect(text(pathPatternTokens(p, plain))).toBe(p)
    }
  })
  it('keeps the delimiting slashes out of the regex', () => {
    const tokens = pathPatternTokens(' /orbital/ ', plain)
    expect(tokens.map((t) => t.content)).toEqual([' ', '/', 'orbital', '/', ' '])
    expect(tokens[2].color).toBe('regex')
    expect(tokens[1].color).not.toBe('regex')
  })
  it('sends a path that is not wrapped whole to the regex', () => {
    expect(pathPatternTokens('/Projects/vim', plain)).toEqual([{ content: '/Projects/vim', color: 'regex' }])
  })
})

describe('loadRegexTokenizer', () => {
  it('colours regex syntax apart from literal path text', async () => {
    const tokenize = await loadRegexTokenizer()
    expect(tokenize).not.toBeNull()
    const tokens = tokenize!('^work/[a-z]+\\.ts$')
    expect(text(tokens)).toBe('^work/[a-z]+\\.ts$')
    const colourOf = (piece: string) => tokens.find((t) => t.content.includes(piece))?.color
    const literal = colourOf('work')
    for (const piece of ['^', '[', '+', '\\.', '$']) expect(colourOf(piece)).not.toBe(literal)
  })
})
