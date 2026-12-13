import { useCallback, useEffect, useState } from 'react'
import { copyToClipboard } from './clipboard'

/** How long a copy button says "Copied" before it goes back to "Copy", where nothing else ends it. */
export const COPIED_FEEDBACK_MS = 1500

/**
 * A copy button's "Copy" → "Copied": `copy` writes the text and, once it has
 * landed, `copied` turns true until what ends it — `COPIED_FEEDBACK_MS` by
 * default (a code block's), the caller's `reset` with `until: 'reset'` (a
 * note's, until the pointer leaves it: canvas `Feature - Session notes`
 * 77c), or the next tap anywhere with `until: 'next-tap'` (the phone's, 77e).
 */
export function useCopied({ until = 'timeout' }: { until?: 'timeout' | 'reset' | 'next-tap' } = {}): {
  copied: boolean
  copy: (text: string) => void
  reset: () => void
} {
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied || until === 'reset') return
    if (until === 'timeout') {
      const timer = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS)
      return () => clearTimeout(timer)
    }
    // The tap that copied is over by now: the copy lands after its click.
    const end = () => setCopied(false)
    document.addEventListener('pointerdown', end, true)
    return () => document.removeEventListener('pointerdown', end, true)
  }, [copied, until])

  const copy = useCallback((text: string) => {
    void copyToClipboard(text).then((ok) => setCopied(ok))
  }, [])
  const reset = useCallback(() => setCopied(false), [])
  return { copied, copy, reset }
}
