import { readMoment, type AlertMoment } from '@orbital/shared/alerts'
import {
  answerableProposalId, momentClause, proposalAddsText, proposalDetail, proposalStillArmed, proposalTail,
} from '../lib/alertWords'
import { stampTime } from '../lib/format'
import type { ChatMessage } from '../lib/types'
import { useSessionAlert } from '../lib/useSessionAlert'
import { useOrbital } from '../store/store'
import { BellGlyph } from '../ui/BellGlyph'
import { Button } from '../ui/Button'
import { useSessionHarness } from './HarnessPill'

/**
 * The armed alert in the transcript (spec 2026-12-21-armed-alert-design
 * § 7 and § 10, canvas `Feature - Armed alert` 81e, the phone's 81f): the
 * agent's proposal as a card, and Orbital's row for each ring or drop. The
 * Mac and the phone draw both through `TranscriptView`; `phone` is the
 * phone's sizes.
 */

/** The proposal's moment as the call wrote it, for a card whose proposal the session no longer lists. */
function momentOfCall(toolUse: ChatMessage): AlertMoment | null {
  const input = toolUse.toolInput as { moment?: unknown; step_id?: unknown } | null
  if (!input) return null
  return readMoment({ kind: input.moment, stepId: input.step_id })
}

/**
 * A `propose_alert` call (81e): pending, the question card's smaller
 * sibling with Allow and No — only the newest pending proposal has them, and
 * nothing but those two answers it. Answered, one line: what would ring, and
 * how it ended.
 */
export function AlertProposalCard({
  sessionId, toolUse, proposalId, readOnly, phone,
}: { sessionId: string; toolUse: ChatMessage; proposalId: string; readOnly: boolean; phone: boolean }) {
  const source = useOrbital((s) => s.sessions[sessionId]?.source ?? 'web')
  const harness = useSessionHarness({ id: sessionId, source })
  const checklist = harness && harness.removedAt === null ? harness.steps : undefined
  const alert = useSessionAlert(sessionId, checklist)
  const proposal = alert.proposals.find((p) => p.id === proposalId)
  const moment = proposal?.moment ?? momentOfCall(toolUse)
  if (!moment) return null
  const clause = momentClause(moment, alert.steps)

  if (proposal && proposal.state === 'pending' && answerableProposalId(alert.proposals) === proposal.id) {
    const adds = proposalAddsText(moment, alert.armed, alert.steps)
    return (
      <div
        data-alert-proposal="pending"
        className={[
          'flex flex-col gap-[7px] rounded-xl border border-line/16 bg-space/45 py-3 pl-3.5',
          phone ? 'pr-3' : 'pr-3.5',
        ].join(' ')}
      >
        <div className="flex items-center gap-[7px] font-mono fs-9.5 tracking-[.16em] text-ink-900/60">
          <BellGlyph armed={false} size={10} />
          RING ONCE
          <span className="tracking-[.04em] text-ink-900/45">· suggested by the agent</span>
        </div>
        <div className={['font-semibold leading-[1.35] text-ink-100', phone ? 'fs-15' : 'fs-13.5'].join(' ')}>
          Ring when: {clause}
        </div>
        <div className="truncate font-mono fs-10.5 text-ink-900/60">{proposalDetail(moment, checklist)}</div>
        {proposal.reason && (
          <div data-selectable className={['text-pretty leading-[1.5] text-ink-500/82', phone ? 'fs-13.5' : 'fs-12.5'].join(' ')}>
            {proposal.reason}
          </div>
        )}
        <div className="mt-[3px] flex items-center gap-2">
          {!readOnly && (
            <>
              {/* 81e: Allow is the only accent fill. */}
              <Button
                variant="primary-plain"
                size={phone ? 'answer-touch' : 'answer'}
                disabled={alert.busy}
                onClick={() => void alert.allow(proposal.id)}
              >
                Allow
              </Button>
              <Button
                variant="outline"
                size={phone ? 'answer-touch' : 'answer'}
                disabled={alert.busy}
                onClick={() => void alert.decline(proposal.id)}
              >
                No
              </Button>
            </>
          )}
          <span aria-hidden className="flex-1" />
          {adds && <span className="min-w-0 truncate font-mono fs-10 text-ink-900/45">{adds}</span>}
        </div>
      </div>
    )
  }

  const armed = proposal ? proposalStillArmed(proposal) : false
  const bright = armed || proposal?.outcome?.kind === 'rang'
  const tail = proposal ? proposalTail(proposal, (at) => stampTime(at)) : ''
  return (
    <div
      data-alert-proposal={proposal?.state ?? 'unknown'}
      className={[
        'box-border flex items-center gap-[9px] overflow-hidden whitespace-nowrap rounded-[9px] border border-line/10 px-3',
        phone ? 'min-h-11' : 'min-h-9',
      ].join(' ')}
    >
      <span className={bright ? 'text-ink-100' : 'text-ink-900/60'}>
        <BellGlyph armed={armed} size={10} />
      </span>
      <span className="shrink-0 font-mono fs-10.5 text-ink-900/60">Ring when</span>
      <span className={['min-w-0 truncate fs-12.5 font-semibold', bright ? 'text-ink-100' : 'text-ink-900/60'].join(' ')}>
        {clause}
      </span>
      <span aria-hidden className="flex-1" />
      {tail && <span className="shrink-0 font-mono fs-10 text-ink-900/45">{tail}</span>}
    </div>
  )
}

/**
 * Orbital's row for a ring, or for moments dropped without one (spec § 10,
 * canvas 81b's THE RING): ORBITAL, the bell, the line, the time.
 */
export function AlertNoticeRow({ message }: { message: ChatMessage }) {
  const entry = message.notice?.alert
  const text = entry?.text ?? message.text ?? ''
  const at = entry?.at ?? (message.timestamp ? Date.parse(message.timestamp) : null)
  return (
    <div
      data-alert-row={entry?.kind ?? 'rang'}
      className="flex items-center gap-2 overflow-hidden whitespace-nowrap border-y border-dashed border-line/16 px-[2px] py-[7px] font-mono fs-10.5 text-ink-500/82"
    >
      <span className="shrink-0 fs-9.5 tracking-[.14em] text-ink-900/60">ORBITAL</span>
      <BellGlyph armed={false} size={10} />
      <span data-selectable className="min-w-0 truncate">{text}</span>
      <span aria-hidden className="flex-1" />
      {at !== null && Number.isFinite(at) && <span className="shrink-0 text-ink-900/45">{stampTime(at)}</span>}
    </div>
  )
}
