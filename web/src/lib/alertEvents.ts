import type { FiredAlert } from '@orbital/shared/alerts'

/**
 * The armed alerts that rang, as the `sessions` topic delivers them (spec
 * 2026-12-21-armed-alert-design): the store hands each one here, and what
 * plays or shows it — the desktop window, the phone — listens. The Mac has
 * decided already; a listener only plays and shows. A ring arrives once per
 * socket; a listener that may hear it twice (a reconnect, two windows)
 * dedupes by `FiredAlert.id`.
 */
const listeners = new Set<(alert: FiredAlert) => void>()

/** Hears every ring from now on; returns what stops it. */
export function onFiredAlert(listener: (alert: FiredAlert) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The store's half: one ring, to every listener. One that throws does not keep it from the rest. */
export function emitFiredAlert(alert: FiredAlert): void {
  for (const listener of listeners) {
    try {
      listener(alert)
    } catch (err) {
      console.warn('orbital: an alert listener failed:', err)
    }
  }
}
