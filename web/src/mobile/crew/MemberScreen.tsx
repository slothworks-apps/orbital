import { useEffect, useMemo } from 'react'
import { assignmentOf, assignmentPlace, memberWord, type Crew, type Member } from '../../lib/crew'
import { LoginNoticeContext } from '../../panels/LoginNotice'
import { QuestionCardPhoneContext } from '../../panels/QuestionCard'
import { PhoneToolRowContext } from '../../panels/ToolRow'
import { TranscriptView } from '../../panels/TranscriptView'
import { CrewTalkProvider, MemberGlyph, StateMark, StopAskCard, useCrewColor, type CrewTalk } from '../../panels/crew/parts'
import { continueMember, openRequest, stopMember, useCrewStore, useMemberMessages } from '../../store/crew'
import { useOrbital } from '../../store/store'
import { useSessionModels } from '../../store/useProviders'
import { Button } from '../../ui/Button'
import { humanizeError, phoneError } from '../composer'
import { phoneLoginSurface } from '../session/loginSurface'
import { usePhoneToolRow } from '../session/TranscriptChip'
import { pushedTop, useMobile } from '../state'
import { MobileScreen } from '../ui'
import { useSessionAsleep, useSessionDeviceName } from '../useDevice'
import { CrewHeader } from './CrewHeader'
import { usePhoneCrew } from './usePhoneCrew'

/**
 * One member of a crew, to read (canvas `Feature - Crew` 86h A MEMBER, FOR
 * READING; spec 2026-12-29-crew-design § Phone). Nobody writes to it but the
 * one above, so there is no composer; it can be stopped, and what it asks is
 * answered at the lead.
 */
export function MemberScreen() {
  const item = useMobile((s) => pushedTop(s, 'member'))
  return item ? <OpenMember key={item.memberId} leadId={item.sessionId} memberId={item.memberId} /> : null
}

function OpenMember({ leadId, memberId }: { leadId: string; memberId: string }) {
  const lead = useOrbital((s) => s.sessions[leadId])
  const crew = usePhoneCrew(lead)
  const member = crew?.members.find((m) => m.session.id === memberId)
  if (crew && member) return <MemberView crew={crew} member={member} />
  return (
    <MobileScreen header={<CrewHeader title="Member" under={lead?.title || 'Untitled session'} />}>
      {crew && <p className="px-[18px] py-4 fs-12.5 leading-[1.55] text-ink-600/85">This member is not in the crew any more.</p>}
    </MobileScreen>
  )
}

function MemberView({ crew, member }: { crew: Crew; member: Member }) {
  const { leadId } = crew
  const { session, state } = member
  const id = session.id
  const offline = useSessionAsleep(leadId)
  const macName = useSessionDeviceName(leadId)
  const models = useSessionModels(session)
  const color = useCrewColor(leadId)
  const working = state === 'working' || state === 'waiting'
  // Asleep, its Mac answers nothing: what was read stays, and it is read again once it is back.
  const messages = useMemberMessages(leadId, id, working && !offline)
  const ask = useCrewStore((s) => (s.stopAsk?.memberId === id ? s.stopAsk : null))
  const error = useOrbital((s) => phoneError(s.toast))
  const openMember = useMobile((s) => s.openMember)
  const openSession = useMobile((s) => s.openSession)
  const loginSurface = useMemo(() => phoneLoginSurface(), [])
  const phoneRows = usePhoneToolRow(leadId, color, offline)
  const assignment = assignmentOf(crew, member)
  const above = member.path.at(-2) ?? 'Lead'
  const talk = useMemo<CrewTalk>(
    () => ({ leadId, parent: above, openMember: (memberId) => openMember({ leadId, memberId }) }),
    [leadId, above, openMember],
  )
  // Said here, where it was asked; the lead's composer would say it again on the way back.
  useEffect(() => () => {
    if (phoneError(useOrbital.getState().toast)) useOrbital.setState({ toast: null })
  }, [])
  const request = state === 'waiting' ? session.pendingDecision : null
  const stopped = !working && assignment?.state === 'stopped' && state !== 'ended'
  const through = member.path.slice(0, -1)

  const row = (
    <div className="flex h-[46px] items-center gap-2 border-t border-line/8 pl-[18px] pr-3.5 font-mono fs-10.5">
      <MemberGlyph small state={state} color={color} />
      <StateMark word={memberWord(member, assignment)} />
      <span className="min-w-0 flex-1 truncate text-right text-ink-900/60">
        {assignment && assignmentPlace(assignment, member.role.access === 'read')}
      </span>
    </div>
  )

  const footer = (
    <div className="border-t border-line/10 bg-space/94 px-4 pb-2 pt-3">
      {ask && !offline && <div className="pb-3"><StopAskCard ask={ask} members={ask.labels.length} who={member.label} /></div>}
      <div className="flex min-h-11 items-center gap-3">
        <span className="flex-1 text-pretty fs-13 leading-[1.45] text-ink-600/88">
          {offline
            ? `${macName ?? 'Its Mac'} is asleep. Read only.`
            : request
              ? 'Its request is above the lead’s composer.'
              : `You write to the lead, who passes it on${through.length > 0 ? ` through ${through.join(' and ')}` : ''}.`}
        </span>
        {!offline && request && (
          <Button
            variant="lit"
            size="answer-touch"
            onClick={() => {
              openRequest(leadId, request.id)
              openSession(leadId)
            }}
          >
            Open it
          </Button>
        )}
        {!offline && working && (
          <Button variant="outline" size="answer-touch" onClick={() => void stopMember(leadId, id)}>
            <span aria-hidden className="mr-2 inline-block size-2 rounded-[1px] bg-current" />
            Stop
          </Button>
        )}
        {!offline && stopped && (
          <Button variant="outline" size="answer-touch" onClick={() => void continueMember(leadId, id)}>Let it continue</Button>
        )}
      </div>
      {error && <div role="alert" className="mt-2 font-mono fs-11 text-[var(--state-input)]">{humanizeError(error, macName)}</div>}
    </div>
  )

  return (
    <MobileScreen header={<CrewHeader title={member.label} under={assignment?.title ?? 'Nothing yet'} row={row} />} footer={footer} scroll={false}>
      <CrewTalkProvider value={talk}>
      <LoginNoticeContext.Provider value={loginSurface}>
      <PhoneToolRowContext.Provider value={phoneRows}>
      <QuestionCardPhoneContext.Provider value>
        {messages && (
          <TranscriptView
            messages={messages}
            isWorking={state === 'working' && !offline}
            models={models}
            resetKey={id}
            sessionId={id}
            surface="phone"
            // What it asks is answered at the lead, above the composer.
            readOnly
            offline={offline}
          />
        )}
      </QuestionCardPhoneContext.Provider>
      </PhoneToolRowContext.Provider>
      </LoginNoticeContext.Provider>
      </CrewTalkProvider>
    </MobileScreen>
  )
}
