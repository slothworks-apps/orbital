import type { ReactNode } from 'react'
import { crewTree } from '@orbital/shared/crew'
import {
  afterLine, assignmentOf, assignmentPlace, crewBoard, memberPlace, memberWord, workedFor,
  type BoardRow, type Crew, type Member,
} from '../../lib/crew'
import { formatTokens } from '../../lib/format'
import { modelNameForId } from '../../lib/models'
import { continueMember, openRequest, pauseCrew, stopMember, useCrew, useCrewStore, useMemberMessages } from '../../store/crew'
import { askToRename } from '../../store/sessionActions'
import { useOrbital } from '../../store/store'
import { Button } from '../../ui/Button'
import { MenuButton } from '../../ui/Menu'
import { Panel } from '../../ui/Panel'
import { useEscapeLayer } from '../../ui/escapeLayer'
import { CloseGlyph } from '../../ui/UtilityButton'
import { slotChrome } from '../HarnessPanel'
import { DashedSeam, HeadButton, Kicker, type Chrome } from '../harness/parts'
import { BackToSession, type SubagentPanelProps } from '../SubagentPanel'
import { TranscriptView } from '../TranscriptView'
import { CrewTalkProvider, MemberGlyph, StateMark, StopAskCard, useCrewColor } from './parts'

const money = (dollars: number): string => `$${dollars.toFixed(2)}`

/** One line down the side of those a member started: they hang on it (86b). */
function Under({ last, children }: { last: boolean; children: ReactNode }) {
  return (
    <div className="relative">
      <span aria-hidden className={`absolute top-0 left-[26px] border-l border-dashed border-line/30 ${last ? 'h-[18px]' : 'h-full'}`} />
      <span aria-hidden className="absolute top-[18px] left-[26px] w-4 border-t border-dashed border-line/30" />
      {children}
    </div>
  )
}

/** The rows a member's or an assignment's own ones follow, with the hairline after the last of them. */
function Tree<T>({ rows, depthOf, keyOf, children }: { rows: readonly T[]; depthOf: (row: T) => number; keyOf: (row: T) => string | number; children: (row: T, small: boolean) => ReactNode }) {
  return rows.map((row, i) => {
    const small = depthOf(row) > 1
    const follows = rows[i + 1] !== undefined && depthOf(rows[i + 1]) > 1
    return (
      <div key={keyOf(row)} className={follows ? '' : `border-b border-line/8 ${small ? 'pb-1.5' : ''}`}>
        {small ? <Under last={!follows}>{children(row, true)}</Under> : children(row, false)}
      </div>
    )
  })
}

function Members({ crew, color, onOpen }: { crew: Crew; color: string; onOpen: (memberId: string) => void }) {
  const members = crewTree(crew.members, crew.leadId)
  if (members.length === 0) {
    return <p className="px-5 py-4 fs-12.5 leading-[1.55] text-pretty text-ink-600/85">Nobody works for the lead yet. It starts members when it hands out the first assignment.</p>
  }
  return (
    <Tree rows={members} depthOf={(m) => m.depth} keyOf={(m) => m.session.id}>
      {(member, small) => {
        const assignment = assignmentOf(crew, member)
        return (
          <button
            type="button"
            onClick={() => onOpen(member.session.id)}
            className={`flex w-full items-start text-left hover:bg-line/5 ${small ? 'gap-2.5 py-2 pr-5 pl-[50px]' : 'gap-3 px-5 py-[13px]'}`}
          >
            <span className={small ? 'pt-px' : 'pt-[2px]'}><MemberGlyph state={member.state} color={color} small={small} /></span>
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline gap-2.5">
                <span className={`flex-1 leading-[1.35] font-semibold text-pretty text-ink-100 ${small ? 'fs-12.5' : 'fs-13.5'}`}>{member.label}</span>
                <StateMark word={memberWord(member, assignment)} />
              </span>
              <span className={`block text-pretty text-ink-600/88 ${small ? 'mt-0.5 fs-12 leading-[1.4]' : 'mt-1 fs-12.5 leading-[1.45]'}`}>{assignment?.title ?? 'Nothing yet'}</span>
              {!small && <span className="mt-1 block font-mono fs-10.5 text-ink-900/70">{memberPlace(member)}</span>}
            </span>
          </button>
        )
      }}
    </Tree>
  )
}

function Board({ crew, color, onOpen }: { crew: Crew; color: string; onOpen: (memberId: string) => void }) {
  const { now, next, done } = crewBoard(crew)
  if (now.length + next.length + done.length === 0) {
    return <p className="px-5 py-4 fs-12.5 leading-[1.55] text-pretty text-ink-600/85">Nothing is handed out yet. The lead’s assignments and their results stand here.</p>
  }
  const heading = (text: string) => <div className="px-5 pt-3.5 pb-1 font-mono fs-10 tracking-[0.16em] text-ink-900/60">{text}</div>
  const part = (rows: BoardRow[], planned = false) => (
    <Tree rows={rows} depthOf={(r) => r.depth} keyOf={(r) => r.assignment.id}>
      {({ assignment, member }, small) => {
        const place = planned
          ? afterLine(crew, assignment)
          : assignmentPlace(assignment, member?.role.access === 'read')
        // The member's own state is what its newest assignment is in; an older one says its own.
        const word = member && member.assignmentId === assignment.id
          ? memberWord(member, assignment)
          : ({ word: planned ? 'PLANNED' : assignment.state === 'done' ? 'DONE' : assignment.state.toUpperCase(), tone: assignment.state === 'done' ? 'done' : 'quiet' } as const)
        const row = (
          <>
            {planned ? (
              <span aria-hidden className="grid size-3.5 flex-none place-items-center pt-[2px]"><span className="block size-2 rounded-[2px] border border-dashed border-ink-900/60" /></span>
            ) : (
              <span className="pt-[2px]"><MemberGlyph small={small} color={color} state={member && member.assignmentId === assignment.id ? member.state : assignment.state === 'done' ? 'done' : 'idle'} /></span>
            )}
            <span className="min-w-0 flex-1">
              <span className={`block leading-[1.4] font-semibold text-pretty text-ink-100 ${small ? 'fs-12.5' : 'fs-13'}`}>{assignment.title}</span>
              <span className="mt-[3px] block fs-12 text-ink-600/88">{planned && assignment.role ? `for ${assignment.role}` : (member?.label ?? assignment.role)}</span>
              {place && <span className="mt-1 block truncate font-mono fs-10.5 text-ink-900/75">{place}</span>}
              {!planned && assignment.report && (
                <span className="mt-[5px] line-clamp-3 fs-12 leading-[1.45] text-pretty text-ink-600/88">{assignment.report}</span>
              )}
            </span>
            <StateMark word={word} />
          </>
        )
        const box = `flex w-full items-start text-left ${small ? 'gap-2.5 py-2 pr-5 pl-[50px]' : 'gap-3 px-5 pt-[9px] pb-[11px]'}`
        return member ? (
          <button type="button" onClick={() => onOpen(member.session.id)} className={`${box} hover:bg-line/5`}>{row}</button>
        ) : (
          <div className={box}>{row}</div>
        )
      }}
    </Tree>
  )
  return (
    <>
      {now.length > 0 && <>{heading('NOW')}{part(now)}</>}
      {next.length > 0 && (
        <>
          {heading('NEXT · THE LEAD’S PLANS')}
          <p className="px-5 pt-0.5 pb-[5px] fs-12 leading-[1.45] text-ink-900/85">The lead gives these out when it decides to. Orbital doesn’t start them.</p>
          {part(next, true)}
        </>
      )}
      {done.length > 0 && <>{heading('DONE')}{part(done)}</>}
    </>
  )
}

/** What the crew took so far, the lead's share and the members' (86b's foot). */
function Usage({ usage }: { usage: Crew['usage'] }) {
  const { lead, members } = usage
  const ms = lead.ms + members.ms
  const cost = lead.cost + members.cost
  if (ms === 0 && cost === 0) return null
  // By time where nothing says what it cost.
  const [a, b] = cost > 0 ? [lead.cost, members.cost] : [lead.ms, members.ms]
  return (
    <div className="flex-none border-t border-line/10 px-5 py-[13px] font-mono">
      <div className="flex fs-11 text-ink-100"><span>whole crew</span><span className="flex-1" /><span>{workedFor(ms)}{cost > 0 && ` · ${money(cost)}`}</span></div>
      <div aria-hidden className="mt-2 flex h-1 gap-0.5">
        <span className="rounded-[2px] bg-ink-500/85" style={{ flex: a }} />
        <span className="rounded-[2px] bg-ink-500/35" style={{ flex: b }} />
      </div>
      <div className="mt-[7px] flex fs-10.5 text-ink-900/80">
        <span>lead {cost > 0 ? money(lead.cost) : workedFor(lead.ms)}</span>
        <span className="flex-1" />
        <span>members {cost > 0 ? money(members.cost) : workedFor(members.ms)}</span>
      </div>
    </div>
  )
}

/** One member, to read: its state, its assignment and its conversation. Nobody writes to it but the one above (86b). */
function MemberView({ crew, member, color, chrome, onBack }: { crew: Crew; member: Member; color: string; chrome: Chrome; onBack: () => void }) {
  const { session } = member
  const models = useOrbital((s) => s.models)
  const working = member.state === 'working' || member.state === 'waiting'
  const messages = useMemberMessages(crew.leadId, session.id, working)
  const ask = useCrewStore((s) => (s.stopAsk?.memberId === session.id ? s.stopAsk : null))
  const assignment = assignmentOf(crew, member)
  const word = memberWord(member, assignment)
  const above = member.path.at(-2) ?? null
  const stopped = !working && assignment?.state === 'stopped' && member.state !== 'ended'
  const model = session.resolvedModel ?? session.model
  return (
    <CrewTalkProvider value={{ leadId: crew.leadId, parent: above ?? 'Lead', openMember: (memberId) => useOrbital.getState().openCrew(crew.leadId, { memberId }) }}>
      <div className="orbital-band-controls relative flex-none border-b border-line/10 px-5 pt-3 pb-3.5">
        {chrome.swapStrip}
        {chrome.row(
          <>
            <button type="button" onClick={onBack} className="-ml-[7px] rounded-md px-[7px] py-1 font-mono fs-11 text-sky hover:bg-line/10">‹ Crew</button>
            <span className="flex-1" />
            {chrome.close}
          </>,
        )}
        {above && <div className="mt-1 fs-12 text-ink-600/88">Started by {above}</div>}
        <div className="mt-0.5 fs-18 leading-[1.3] font-bold text-ink-100">{member.label}</div>
        <div className="mt-[9px] flex items-center gap-1.5 font-mono fs-10.5">
          <MemberGlyph small state={member.state} color={color} />
          <StateMark word={word} />
          <span className="flex-1" />
          <span className="text-ink-900/80">
            {[model ? modelNameForId(model, models) : null, session.contextUsedTokens ? formatTokens(session.contextUsedTokens) : null].filter(Boolean).join(' · ')}
          </span>
        </div>
        {assignment && (
          <div className="mt-3 rounded-[9px] border border-line/14 bg-space/45 px-3 py-2.5">
            <div className="font-mono fs-9.5 tracking-[0.14em] text-ink-900/60">ASSIGNMENT</div>
            <div className="mt-[5px] fs-13 font-semibold text-ink-100">{assignment.title}</div>
            <div className="mt-1 truncate font-mono fs-10.5 text-ink-900/75">{assignmentPlace(assignment, member.role.access === 'read')}</div>
          </div>
        )}
      </div>
      <div className="min-h-0 flex-1">
        {messages && (
          <TranscriptView
            messages={messages}
            isWorking={member.state === 'working'}
            models={models}
            resetKey={session.id}
            surface="subagent"
            sessionId={session.id}
            // What it asks is answered at the lead, above the composer.
            readOnly
          />
        )}
      </div>
      {ask && <div className="flex-none px-4 pb-3"><StopAskCard ask={ask} members={ask.labels.length} who={member.label} /></div>}
      <div className="flex flex-none items-center gap-3.5 border-t border-line/10 px-5 pt-[13px] pb-[15px]">
        <span className="flex-1 fs-12.5 leading-[1.45] text-pretty text-ink-600/88">
          {member.state === 'waiting' ? 'Its request is above the lead’s composer.' : `You write to the lead, who passes it on${member.path.length > 1 ? ` through ${member.path.slice(0, -1).join(' and ')}` : ''}.`}
        </span>
        {member.state === 'waiting' && session.pendingDecision && (
          <Button variant="lit" size="answer" onClick={() => openRequest(crew.leadId, session.pendingDecision!.id)}>Open it</Button>
        )}
        {working && (
          <Button variant="outline" size="answer" onClick={() => void stopMember(crew.leadId, session.id)}>
            <span aria-hidden className="mr-1.5 inline-block size-2 rounded-[1px] bg-current" />Stop
          </Button>
        )}
        {stopped && <Button variant="outline" size="answer" onClick={() => void continueMember(crew.leadId, session.id)}>Let it continue</Button>}
      </div>
    </CrewTalkProvider>
  )
}

function CrewSlot({ leadId, widthPx, inWindow, swap }: { leadId: string; widthPx: number; inWindow: boolean; swap: boolean }) {
  const session = useOrbital((s) => s.sessions[leadId])
  const view = useOrbital((s) => s.crewPanel)
  const crew = useCrew(session)
  const color = useCrewColor(leadId)
  const { openCrew, closeCrew } = useOrbital.getState()
  const member = view?.memberId ? crew?.members.find((m) => m.session.id === view.memberId) : undefined
  const tab = view?.tab ?? 'members'
  const back = () => openCrew(leadId, { tab })
  useEscapeLayer(true, () => (member ? back() : closeCrew()))

  const chrome = slotChrome({
    inWindow,
    swap,
    back: <BackToSession parent={session} onBack={closeCrew} />,
    close: <HeadButton label="Close the crew" onClick={closeCrew}><CloseGlyph /></HeadButton>,
  })
  const paused = crew?.crew?.paused != null
  const live = session !== undefined && session.status !== 'ended'
  const open = (memberId: string) => openCrew(leadId, { memberId })

  return (
    <Panel side={swap ? 'right' : 'subagent'} widthPx={widthPx} fill={inWindow} className="relative flex h-full flex-col overflow-hidden">
      {!swap && <DashedSeam />}
      {crew && member ? (
        <MemberView key={member.session.id} crew={crew} member={member} color={color} chrome={chrome} onBack={back} />
      ) : (
        <>
          <div className="orbital-band-controls relative flex-none border-b border-line/10 px-5 py-3">
            {chrome.swapStrip}
            {chrome.row(
              <>
                <Kicker>CREW</Kicker>
                <span className="flex-1" />
                <MenuButton
                  aria-label="Crew"
                  align="right"
                  entries={[
                    { key: 'rename', label: 'Rename', onSelect: () => askToRename(leadId, (id) => void useOrbital.getState().select(id)) },
                    ...(live
                      ? [
                          { key: 'pause', label: paused ? 'Continue crew' : 'Pause crew', onSelect: () => void pauseCrew(leadId, !paused) },
                          { key: 'end', label: 'End crew…', onSelect: () => useOrbital.getState().setDialog('end') },
                        ]
                      : []),
                  ]}
                  renderTrigger={(props) => <HeadButton label="Crew actions" {...props}>⋯</HeadButton>}
                />
                {chrome.close}
              </>,
            )}
            <div role="tablist" className="mt-2 flex gap-1">
              {(['members', 'board'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  role="tab"
                  aria-selected={tab === t}
                  onClick={() => openCrew(leadId, { tab: t })}
                  className={`h-[30px] rounded-[7px] border px-3 fs-12.5 font-semibold text-ink-100 ${tab === t ? 'border-line/30 bg-line/14' : 'border-transparent hover:bg-line/8'}`}
                >
                  {t === 'members' ? 'Members' : 'Board'}
                </button>
              ))}
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            {crew && (tab === 'members' ? <Members crew={crew} color={color} onOpen={open} /> : <Board crew={crew} color={color} onOpen={open} />)}
          </div>
          {crew && <Usage usage={crew.usage} />}
        </>
      )}
    </Panel>
  )
}

/**
 * The crew of the session open, in the side slot (canvas `Feature - Crew`
 * 86b; spec 2026-12-29-crew-design): who works on what, the board, and one
 * member at a time to read. Renders nothing while `store.crewPanel` is null.
 */
export function CrewPanel({ widthPx, inWindow = false, swap = false }: SubagentPanelProps) {
  const leadId = useOrbital((s) => s.crewPanel?.sessionId)
  if (!leadId) return null
  return <CrewSlot key={leadId} leadId={leadId} widthPx={widthPx} inWindow={inWindow || swap} swap={swap} />
}
