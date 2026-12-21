import { useEffect, useMemo, useState } from 'react'
import { loadRegexTokenizer, type CodeToken, type RegexTokenizer } from './highlight'
import { pathPatternSource } from '@orbital/shared/tagRules'

/** The colour of the slashes a pattern is wrapped in: punctuation, not path. */
const DELIMITER_COLOR = 'var(--color-ink-900)'

/**
 * A `path_matches` pattern as coloured tokens, covering every character of
 * `pattern` in order: the whitespace the server trims and the slashes it
 * reads as delimiters (`pathPatternSource`) stay as typed, and only the
 * regex between them goes through the grammar.
 */
export function pathPatternTokens(pattern: string, tokenize: RegexTokenizer): CodeToken[] {
  const lead = pattern.length - pattern.trimStart().length
  const trimmed = pattern.trim()
  const source = pathPatternSource(pattern)
  const delimited = source !== trimmed
  const tokens: CodeToken[] = []
  if (lead) tokens.push({ content: pattern.slice(0, lead) })
  if (delimited) tokens.push({ content: '/', color: DELIMITER_COLOR })
  tokens.push(...tokenize(source))
  if (delimited) tokens.push({ content: '/', color: DELIMITER_COLOR })
  const tail = pattern.slice(lead + trimmed.length)
  if (tail) tokens.push({ content: tail })
  return tokens
}

/**
 * The tokens of a pattern field, or null until shiki's regex grammar has
 * loaded (the field shows plain text meanwhile). After that every keystroke
 * is tokenized in the render itself.
 */
export function usePathPatternTokens(pattern: string, enabled: boolean): CodeToken[] | null {
  const [tokenize, setTokenize] = useState<RegexTokenizer | null>(null)
  useEffect(() => {
    if (!enabled) return
    let live = true
    void loadRegexTokenizer().then((t) => {
      if (live && t) setTokenize(() => t)
    })
    return () => {
      live = false
    }
  }, [enabled])
  return useMemo(
    () => (enabled && tokenize ? pathPatternTokens(pattern, tokenize) : null),
    [enabled, tokenize, pattern],
  )
}
