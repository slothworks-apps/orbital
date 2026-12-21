import {
  momentKey, readProposalResult, sortMoments, type AlertMoment, type AlertProposal, type StepNumbers,
} from '@orbital/shared/alerts'
import type { ChatMessage } from './types'

/**
 * The armed alert's words on the Mac and the phone (canvas `Feature - Armed
 * alert` 81b–81f, the demo's `chipOf`, `tipOf` and `cardVM`): what the chip,
 * the bell's tooltip and the agent's card say. `shared/alerts` holds the
 * words every device and the notification agree on; these are the screen's.
 */

/** A step's number, or null when the checklist no longer has it. */
const numberOf = (moment: AlertMoment, steps?: StepNumbers) =>
  moment.kind === 'step' ? (steps?.numberOf(moment.stepId) ?? null) : null

/** The armed steps' numbers, ascending; a step the checklist lost is left out. */
function stepNumbers(moments: readonly AlertMoment[], steps?: StepNumbers): { known: number[]; unknown: number } {
  const known: number[] = []
  let unknown = 0
  for (const m of moments) {
    if (m.kind !== 'step') continue
    const n = numberOf(m, steps)
    if (n === null) unknown++
    else known.push(n)
  }
  return { known: known.sort((a, b) => a - b), unknown }
}

/**
 * What still waits, as the chip reads it (81b, THE CHIP): "when it stops ·
 * after steps 2, 6 · after the checklist". A readout in the order the moments
 * will most likely come, never a count. Empty for an empty set.
 */
export function armedChipText(moments: readonly AlertMoment[], steps?: StepNumbers): string {
  const parts: string[] = []
  if (moments.some((m) => m.kind === 'stop')) parts.push('when it stops')
  const { known, unknown } = stepNumbers(moments, steps)
  if (known.length === 1 && unknown === 0) parts.push(`after step ${known[0]}`)
  else if (known.length > 0) parts.push(`after steps ${known.join(', ')}${unknown > 0 ? ' and more' : ''}`)
  else if (unknown > 0) parts.push(unknown === 1 ? 'after a step' : 'after some steps')
  if (moments.some((m) => m.kind === 'checklist')) parts.push('after the checklist')
  return parts.join(' · ')
}

/** One moment as the end of "Ring when: …" and of the tooltip's list: "it finishes step 2". */
export function momentClause(moment: AlertMoment, steps?: StepNumbers): string {
  if (moment.kind === 'stop') return 'it stops working'
  if (moment.kind === 'checklist') return 'it finishes the checklist'
  const n = numberOf(moment, steps)
  return n === null ? 'it finishes a step' : `it finishes step ${n}`
}

/**
 * The chip's tooltip (81b, LONG SETS): every moment and where it rings — the
 * chip itself is cut at its width.
 */
export function armedTooltip(moments: readonly AlertMoment[], steps?: StepNumbers): string {
  const sorted = sortMoments(moments)
  const byNumber = sorted
    .filter((m) => m.kind === 'step')
    .sort((a, b) => (numberOf(a, steps) ?? Infinity) - (numberOf(b, steps) ?? Infinity))
  const ordered = [...sorted.filter((m) => m.kind === 'stop'), ...byNumber, ...sorted.filter((m) => m.kind === 'checklist')]
  const list = ordered.map((m) => momentClause(m, steps)).join('; ')
  return `Rings once each time: ${list} · on the Mac and your phones · click to change`
}

/** The strip bell's tooltip (81b, HOVER): what it would do, or what is armed. */
export function bellTooltip(moments: readonly AlertMoment[], steps?: StepNumbers): string {
  return moments.length === 0 ? 'Ring once when…' : `Alert armed · ${armedChipText(moments, steps)}`
}

/**
 * The one proposal that has Allow and No (81e, AFTER: "Only one card has
 * buttons at a time"): the newest still pending. The Mac supersedes an older
 * pending one when a newer comes, so this only guards a card drawn between
 * the two.
 */
export function answerableProposalId(proposals: readonly AlertProposal[]): string | null {
  let newest: AlertProposal | null = null
  for (const p of proposals) {
    if (p.state === 'pending' && (newest === null || p.createdAt >= newest.createdAt)) newest = p
  }
  return newest?.id ?? null
}

/**
 * How a folded card ends (81e, AFTER, the demo's `tails`): "allowed · armed",
 * then "rang 15:42" or "cancelled"; "you said no"; "replaced by a newer
 * suggestion ↓"; "already happened · not armed". A pending card has none.
 */
export function proposalTail(proposal: AlertProposal, clock: (at: number) => string): string {
  switch (proposal.state) {
    case 'pending':
      return ''
    case 'allowed':
      if (proposal.outcome?.kind === 'rang') return `rang ${clock(proposal.outcome.at)}`
      if (proposal.outcome?.kind === 'cancelled') return 'cancelled'
      return 'allowed · armed'
    case 'declined':
      return 'you said no'
    case 'superseded':
      return 'replaced by a newer suggestion ↓'
    case 'late':
      return 'already happened · not armed'
  }
}

/** An allowed proposal whose moment is still waiting: its folded card shows the filled bell (81e). */
export function proposalStillArmed(proposal: AlertProposal): boolean {
  return proposal.state === 'allowed' && proposal.outcome === null
}

/**
 * The quiet line beside Allow and No (81e, PENDING · SOMETHING IS ARMED):
 * Allow adds to the set and never replaces it, so the card says what is there.
 */
export function proposalAddsText(moment: AlertMoment, armed: readonly AlertMoment[], steps?: StepNumbers): string {
  if (armed.length === 0) return ''
  if (armed.some((m) => momentKey(m) === momentKey(moment))) return 'already armed'
  return `adds to: ${armedChipText(armed, steps)}`
}

/** The card's mono line under "Ring when: …" (81e): the step it waits for, or what stopping covers. */
export function proposalDetail(
  moment: AlertMoment,
  checklist: readonly { id: string; title: string }[] | undefined,
): string {
  if (moment.kind === 'stop') return 'idle, needs input or ended'
  if (moment.kind === 'checklist') return 'after the last step is done'
  const i = checklist?.findIndex((s) => s.id === moment.stepId) ?? -1
  return i === -1 || !checklist ? 'a step of the checklist' : `${String(i + 1).padStart(2, '0')} · ${checklist[i].title}`
}

/**
 * A `propose_alert` call the transcript draws as a card: the proposal its
 * result names. Null while it runs, and for a refusal — those stay ordinary
 * tool rows.
 */
export function alertProposalIdOf(toolResult: ChatMessage | undefined): string | null {
  if (!toolResult || toolResult.isError || !toolResult.text) return null
  return readProposalResult(toolResult.text)
}
