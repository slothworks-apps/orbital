import { offerReason } from './denial'
import { useOrbital } from './store'

/**
 * Denies a request that takes no words with the answer (canvas 84d CODEX ·
 * AFTER DENY): the no goes at once, and the composer of the session on screen
 * takes the focus to offer the place for a reason. In the press itself, since
 * a phone opens its keyboard for nothing later.
 */
export function denyAsk(sessionId: string): void {
  const { pendingDecisions, resolveDecision, ui } = useOrbital.getState()
  const asked = pendingDecisions[sessionId]
  if (!asked) return
  resolveDecision(sessionId, { approved: false })
  offerReason(sessionId, asked.id)
  if (ui.selectedId === sessionId) document.querySelector<HTMLElement>('[data-composer-field]')?.focus()
}
