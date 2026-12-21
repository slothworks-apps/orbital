import { useCallback, useEffect, useState } from 'react'
import {
  momentKey, sortMoments, stepNumbersOf, type AlertMoment, type AlertProposal, type SessionAlert, type StepNumbers,
} from '@orbital/shared/alerts'
import { useOrbital } from '../store/store'
import { api } from './api'
import { recordError } from './errors'
import { armedAlertShown } from './experimental'
import type { HarnessTemplate } from './types'

/**
 * A session's armed alert (spec 2026-12-21-armed-alert-design): the moments
 * armed and the agent's proposals, as the session's shape carries them —
 * every device reads the same, and a change made on one reaches the others
 * in the session's next upsert. The Mac answers each change with the new
 * set, which is written into the store at once so the bell does not wait
 * for that upsert.
 */

/** Writes the Mac's answer into the held session, if it is still held. */
function hold(sessionId: string, alert: SessionAlert): void {
  useOrbital.setState((s) => {
    const session = s.sessions[sessionId]
    return session ? { sessions: { ...s.sessions, [sessionId]: { ...session, alert } } } : s
  })
}

/** Asks the Mac; a refusal is recorded (the bell keeps what the Mac last said) and answers null. */
async function ask<T>(run: () => Promise<T>, failure: string): Promise<T | null> {
  try {
    return await run()
  } catch (err) {
    recordError(err, failure)
    return null
  }
}

/** Replaces the session's armed set (empty clears it). */
export async function setArmedMoments(sessionId: string, moments: AlertMoment[]): Promise<SessionAlert | null> {
  const alert = await ask(() => api.setSessionAlert(sessionId, sortMoments(moments)), 'Could not change the alert')
  if (alert) hold(sessionId, alert)
  return alert
}

/** Allow on a proposal: its moment joins the armed set, or the proposal folds to `late`. */
export async function allowAlertProposal(sessionId: string, proposalId: string): Promise<AlertProposal | null> {
  const answer = await ask(() => api.allowAlertProposal(sessionId, proposalId), 'Could not allow the alert')
  if (answer) hold(sessionId, answer.alert)
  return answer?.proposal ?? null
}

/** No on a proposal. */
export async function declineAlertProposal(sessionId: string, proposalId: string): Promise<AlertProposal | null> {
  const answer = await ask(() => api.declineAlertProposal(sessionId, proposalId), 'Could not decline the alert')
  if (answer) {
    const held = useOrbital.getState().sessions[sessionId]?.alert
    if (held) hold(sessionId, { ...held, proposals: held.proposals.map((p) => (p.id === proposalId ? answer.proposal : p)) })
  }
  return answer?.proposal ?? null
}

/** The steps of a template marked to ring (the whole set). Answers the template as saved, or null when refused. */
export async function setTemplateRingSteps(templateId: number, stepIds: string[]): Promise<HarnessTemplate | null> {
  return ask(() => api.setTemplateRingSteps(templateId, stepIds), 'Could not change which steps ring')
}

/** The ids of a template's steps marked to ring, in step order; none from a Mac older than the feature. */
export function ringStepsOf(template: Pick<HarnessTemplate, 'steps' | 'ringSteps'>): string[] {
  const marked = new Set(template.ringSteps ?? [])
  return template.steps.map((s) => s.id).filter((id) => marked.has(id))
}

/** The last write queued for each session; a new one runs after it, whether it held or failed. */
const turns = new Map<string, Promise<unknown>>()

/** Runs `change` once every earlier change to this session's armed set has been answered. */
function inTurn<T>(sessionId: string, change: () => Promise<T>): Promise<T> {
  const next = (turns.get(sessionId) ?? Promise.resolve()).then(change, change)
  turns.set(sessionId, next)
  void next.finally(() => {
    if (turns.get(sessionId) === next) turns.delete(sessionId)
  })
  return next
}

const NO_MOMENTS: AlertMoment[] = []
const NO_PROPOSALS: AlertProposal[] = []

export interface SessionAlertHook {
  /** Whether the session has a bell at all: Labs on, and a session Orbital runs. */
  shown: boolean
  /** The armed moments, in the bell's order. */
  armed: AlertMoment[]
  /** Every proposal of the session, oldest first. */
  proposals: AlertProposal[]
  /** The session's checklist steps numbered, when it follows one. */
  steps: StepNumbers | undefined
  /** A change is out to the Mac. */
  busy: boolean
  isArmed: (moment: AlertMoment) => boolean
  /** Replaces the whole set. */
  set: (moments: AlertMoment[]) => Promise<void>
  /** Arms or disarms one moment, keeping the rest. */
  toggle: (moment: AlertMoment) => Promise<void>
  /** Clears the set. */
  clear: () => Promise<void>
  allow: (proposalId: string) => Promise<void>
  decline: (proposalId: string) => Promise<void>
}

/**
 * The session's bell. `sessionId` undefined reads nothing. The checklist's
 * steps come from the session's harness when the caller has it (the panel
 * and the phone hold it already); without them, steps are named "a step".
 */
export function useSessionAlert(sessionId: string | undefined, checklist?: readonly { id: string }[] | null): SessionAlertHook {
  const alert = useOrbital((s) => (sessionId ? (s.sessions[sessionId]?.alert ?? null) : null))
  const shown = useOrbital((s) => armedAlertShown(s.settings, alert))
  const [busy, setBusy] = useState(false)
  useEffect(() => setBusy(false), [sessionId])

  const armed = shown && alert ? alert.armed.map((a) => a.moment) : NO_MOMENTS
  const proposals = shown && alert ? alert.proposals : NO_PROPOSALS
  const steps = checklist ? stepNumbersOf(checklist) : undefined

  const run = useCallback(async (change: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await change()
    } finally {
      setBusy(false)
    }
  }, [])

  const set = useCallback(async (moments: AlertMoment[]) => {
    if (sessionId) await run(() => setArmedMoments(sessionId, moments))
  }, [sessionId, run])

  const isArmed = useCallback((moment: AlertMoment) => armed.some((m) => momentKey(m) === momentKey(moment)), [armed])

  // Every write carries the whole set, so two toggles in a row must not both
  // start from the set as it was before the first: each waits for the one
  // before it and reads what the Mac answered (`inTurn`).
  const toggle = useCallback(async (moment: AlertMoment) => {
    if (!sessionId) return
    const key = momentKey(moment)
    await run(() => inTurn(sessionId, () => {
      const held = useOrbital.getState().sessions[sessionId]?.alert?.armed.map((a) => a.moment) ?? []
      const next = held.some((m) => momentKey(m) === key) ? held.filter((m) => momentKey(m) !== key) : [...held, moment]
      return setArmedMoments(sessionId, next)
    }))
  }, [sessionId, run])

  const clear = useCallback(() => set([]), [set])

  const allow = useCallback(async (proposalId: string) => {
    if (sessionId) await run(() => allowAlertProposal(sessionId, proposalId))
  }, [sessionId, run])

  const decline = useCallback(async (proposalId: string) => {
    if (sessionId) await run(() => declineAlertProposal(sessionId, proposalId))
  }, [sessionId, run])

  return { shown, armed, proposals, steps, busy, isArmed, set, toggle, clear, allow, decline }
}
