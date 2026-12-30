import { useEffect } from 'react'
import { CREW_ROUNDS_CAP } from '@orbital/shared/crew'
import { api } from '../../lib/api'
import { canPauseCrew, crewRequests, limitWaiters, requestShort, type Crew, type CrewRequest } from '../../lib/crew'
import { reportError } from '../../lib/errors'
import { formatResetAt } from '../../lib/limits'
import { isPhone } from '../../lib/platform'
import type { ApiSession, ChatMessage, PendingDecision } from '../../lib/types'
import { holdRequest, noteAnswer, openRequest, pauseCrew, useCrewStore } from '../../store/crew'
import { useOrbital } from '../../store/store'
import { Button } from '../../ui/Button'
import { AskCard } from '../AskCard'
import { QuestionCard } from '../QuestionCard'
import { answerSize, CrewCard, StopAskCard } from './parts'

/** The call a request is about, as the decision cards take one: a member's transcript is not here. */
function askedCall(decision: PendingDecision): ChatMessage {
  return {
    id: decision.id,
    role: 'tool_use',
    toolUseId: decision.id,
    toolInput: decision.input,
    ...('toolName' in decision && decision.toolName ? { toolName: decision.toolName } : {}),
    ...('action' in decision && decision.action ? { action: decision.action } : {}),
  }
}

/** Leaves the answer as a line in the lead's transcript, and takes it back if it did not land. */
function useNotedAnswer(leadId: string, { decision, who }: CrewRequest): boolean {
  const verdict = useOrbital((s) => s.decisionVerdicts[decision.id])
  const answers = useOrbital((s) => s.decisionAnswers[decision.id])
  const answered = verdict !== undefined || answers !== undefined
  const allowed = verdict?.approved ?? true
  useEffect(() => {
    if (!answered) return
    const what = requestShort(decision)
    noteAnswer(leadId, decision.id, { id: decision.id, at: Date.now(), allowed, asked: decision.kind === 'question', who, what })
    return () => {
      // Taken back only while the request still stands: unmounting is how an answered one leaves.
      const { decisionVerdicts, decisionAnswers } = useOrbital.getState()
      if (!(decision.id in decisionVerdicts) && !(decision.id in decisionAnswers)) noteAnswer(leadId, decision.id, null)
    }
    // The decision's object is a new one with every read of the crew.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answered, allowed, leadId, decision.id, who])
  return answered
}

function Request({ leadId, request, open, offline }: { leadId: string; request: CrewRequest; open: boolean; offline: boolean }) {
  const { member, decision, who, forWhat } = request
  const answered = useNotedAnswer(leadId, request)
  if (answered) return null
  if (!open) {
    return (
      <button
        type="button"
        disabled={offline}
        onClick={() => openRequest(leadId, decision.id)}
        className={`flex w-full flex-none items-center gap-2.5 border border-line/16 bg-panel/50 text-left text-ink-100 hover:border-line/35 ${isPhone() ? 'min-h-12 rounded-[12px] px-3.5 fs-13.5' : 'h-[38px] rounded-[9px] px-[13px] fs-12.5'}`}
      >
        <span className="flex-none font-semibold whitespace-nowrap">{who}</span>
        <span className="min-w-0 flex-1 truncate text-ink-600/85">{requestShort(decision)}</span>
        {!offline && <span aria-hidden className="fs-9 text-ink-900/60">▸</span>}
      </button>
    )
  }
  const card = { sessionId: member.session.id, toolUse: askedCall(decision) }
  const hold = () => holdRequest(leadId, decision.id)
  return (
    <div data-crew-request={decision.id} onClickCapture={hold} onInputCapture={hold} className="flex flex-col gap-1.5">
      <div className="flex items-baseline gap-2.5 px-[7px]">
        <span className="flex-none fs-12.5 font-semibold text-ink-100">{who}</span>
        {forWhat && <span className="min-w-0 truncate fs-12 text-ink-600/85">{forWhat}</span>}
      </div>
      {decision.kind === 'question' ? <QuestionCard {...card} /> : <AskCard {...card} />}
    </div>
  )
}

/**
 * What of the crew waits for the user, above the lead's composer (86c): the
 * first request open and the others a line each, in the order they asked, so
 * a new message does not push them away. The lead's own question is in its
 * conversation and comes first: while it stands, none of these is open but
 * the one the user picked or has begun on.
 * Under them what the crew says about itself: a limit, a pause, and whom a
 * Stop left working (86g, 86j). `offline`: the Mac it runs on is out of a
 * phone's reach, so what waits is only told.
 */
export function CrewQueue({ session, crew, offline = false, className = '' }: { session: ApiSession; crew: Crew; offline?: boolean; className?: string }) {
  const leadAsks = useOrbital((s) => s.pendingDecisions[session.id] !== undefined)
  const picked = useCrewStore((s) => s.openRequest[session.id])
  const ask = useCrewStore((s) => (!offline && s.stopAsk?.leadId === session.id && s.stopAsk.memberId === null ? s.stopAsk : null))
  const requests = crewRequests(crew)
  // A string, so an unrelated write to the store does not draw the queue again.
  const settled = useOrbital((s) => requests.map((r) => (r.decision.id in s.decisionVerdicts || r.decision.id in s.decisionAnswers ? '1' : '0')).join(''))
  const standing = requests.filter((_, i) => settled[i] === '0')
  const openId = offline ? undefined : (standing.find((r) => r.decision.id === picked) ?? (leadAsks ? undefined : standing[0]))?.decision.id
  const limit = limitWaiters(crew, session)
  const paused = session.status === 'ended' ? null : (crew.crew?.paused ?? null)
  if (requests.length === 0 && !limit && !paused && !ask) return null
  return (
    <div data-crew-queue className={`flex max-h-[55vh] flex-col gap-[7px] overflow-y-auto border-t border-line/10 px-[15px] pt-3 ${className}`}>
      {standing.length > 0 && <div className="px-[7px] font-mono fs-10 tracking-[0.14em] text-ink-900/60">WAITING FOR YOU</div>}
      {/* An answered one stays mounted, drawn as nothing, until the crew is read without it: it is what notes the answer. */}
      {requests.map((r) => <Request key={r.decision.id} leadId={session.id} request={r} open={r.decision.id === openId} offline={offline} />)}
      {limit && (
        <div className="flex items-center gap-3 rounded-[11px] border border-line/20 bg-panel/60 px-3.5 py-[11px]">
          <div className="flex-1">
            <div className="fs-13.5 font-semibold text-ink-100">Limit reached, the crew continues at {formatResetAt(limit.resetsAt)}</div>
            <div className="mt-[3px] fs-12 leading-[1.5] text-ink-600/88">{limit.line}</div>
          </div>
          {!offline && (
            <Button variant="outline" size={answerSize()} onClick={() => void api.cancelLimitWait(session.id).catch((err) => reportError(err, 'Could not cancel the auto-continue'))}>
              Cancel
            </Button>
          )}
        </div>
      )}
      {paused && (
        <CrewCard
          title={paused === 'rounds' ? `Paused after ${CREW_ROUNDS_CAP} rounds without you` : 'The crew is paused'}
          actions={!offline && (
            <>
              {canPauseCrew(session) && <Button variant="lit" size={answerSize()} onClick={() => void pauseCrew(session.id, false)}>Continue</Button>}
              {/* The phone has no board to open. */}
              {!isPhone() && (
                <Button variant="outline" size={answerSize()} onClick={() => useOrbital.getState().openCrew(session.id, { tab: 'board' })}>Open the board</Button>
              )}
            </>
          )}
        >
          {paused === 'rounds'
            ? `Since your last message the lead and its members handed work back and forth ${CREW_ROUNDS_CAP} times. Continue lets them go on and counts from zero; so does any message to the lead.`
            : 'Everyone has stopped, and nothing is lost. Continue lets them go on; so does any message to the lead.'}
        </CrewCard>
      )}
      {ask && <StopAskCard ask={ask} members={crew.members.filter((m) => m.state !== 'ended').length} who="The lead" />}
    </div>
  )
}
