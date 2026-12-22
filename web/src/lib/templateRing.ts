import { momentKey, type AlertMoment } from '@orbital/shared/alerts'
import { useOrbital } from '../store/store'
import type { HarnessTemplate } from './types'
import { ringStepsOf, setArmedMoments } from './useSessionAlert'

/**
 * Starting a harness from a template whose steps are marked to ring (spec
 * 2026-12-21-armed-alert-design § 1; canvas `Feature - Armed alert` 81h):
 * the start shows the marked steps, a tap keeps one silent for this run, and
 * what is still lit is armed once the start succeeded — as if picked in the
 * bell's menu. A harness started from a template keeps the template's step
 * ids (`snapshotSteps` copies each step whole), so a template's step id is
 * the started session's step id.
 */

/** The template's marked steps still lit for this run, in step order. */
export function ringingThisRun(template: Pick<HarnessTemplate, 'steps' | 'ringSteps'>, off: ReadonlySet<string>): string[] {
  return ringStepsOf(template).filter((id) => !off.has(id))
}

/** The session's armed set with these steps added, each once. */
export function withSteps(armed: readonly AlertMoment[], stepIds: readonly string[]): AlertMoment[] {
  const keys = new Set(armed.map(momentKey))
  const next = [...armed]
  for (const stepId of stepIds) {
    const moment: AlertMoment = { kind: 'step', stepId }
    if (keys.has(momentKey(moment))) continue
    keys.add(momentKey(moment))
    next.push(moment)
  }
  return next
}

/**
 * Arms the steps for a harness that has just started. Nothing to arm costs
 * nothing; a refusal is only recorded in the error log (`setArmedMoments`):
 * the harness runs either way, and the bell shows what the Mac holds.
 */
export async function armStartedSteps(sessionId: string, stepIds: readonly string[]): Promise<void> {
  if (stepIds.length === 0) return
  const armed = useOrbital.getState().sessions[sessionId]?.alert?.armed.map((a) => a.moment) ?? []
  await setArmedMoments(sessionId, withSteps(armed, stepIds))
}
