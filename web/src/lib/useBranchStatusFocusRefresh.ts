import { useEffect } from 'react'
import { api } from './api'

/**
 * The app regained focus: ask the server to look again at the PR and the lines
 * of every working tree a window has open, and at the pull requests beside
 * DONE — once per focus, and only while a setting that shows them is on.
 */
export function useBranchStatusFocusRefresh(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return
    const onFocus = () => {
      api.refreshBranchStatus().catch(() => {
        /* the next focus or the server's own interval tries again */
      })
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [enabled])
}
