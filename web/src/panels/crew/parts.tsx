import { createContext, useContext, type ReactNode } from 'react'
import type { CrewMemberState } from '@orbital/shared/crew'
import {
  assignmentOf, crewChip, crewEnabled, memberPlace, memberWord, TONE_INK, workedFor, workingLine, type Crew, type Member, type StateWord,
} from '../../lib/crew'
import { capital, numberWord } from '../../lib/galaxies'
import { primaryTag } from '../../lib/primaryTag'
import { tagColor, type ApiSession } from '../../lib/types'
import type { StopAsk } from '../../store/crew'
import { letThemFinish, stopThemToo } from '../../store/crew'
import { useOrbital } from '../../store/store'
import { isPhone } from '../../lib/platform'
import { formatCostReading } from '../../stats/format'
import { Button, type ButtonProps } from '../../ui/Button'
import { headerChipClass } from '../../ui/Chip'

/** The crew's colour is its lead's tag: a member has no tag of its own to show. */
export function useCrewColor(leadId: string): string {
  return useOrbital((s) => tagColor((primaryTag(s.sessions[leadId]?.tagIds ?? [], s.tags) ?? s.tags.find((t) => t.is_default === 1))?.hue ?? 205))
}

const faded = (color: string): string => `color-mix(in oklab, ${color} 75%, transparent)`

/**
 * What a member is doing, as a mark (canvas `Feature - Crew` 86b): a core
 * with a ring while it works, the same in bright ink while it waits for the
 * user, a disc when it is done, a hollow one at rest. `small` stands on the
 * third level.
 */
export function MemberGlyph({ state, color, small = false }: { state: CrewMemberState; color: string; small?: boolean }) {
  const box = small ? 12 : 14
  const rings = (ink: string, gap: number, edge: number) => `0 0 0 ${gap}px var(--color-space), 0 0 0 ${edge}px ${ink}`
  const look =
    state === 'waiting'
      ? { size: small ? 4.5 : 6.5, background: 'var(--color-ink-100)', boxShadow: rings('var(--color-ink-100)', small ? 1.4 : 1.8, small ? 2.6 : 3.2) }
      : state === 'working'
        ? { size: small ? 4.5 : 6.5, background: color, boxShadow: rings(faded(color), small ? 1 : 1.4, small ? 2.2 : 2.6) }
        : state === 'done'
          ? { size: small ? 6 : 8, background: faded(color) }
          : { size: small ? 6 : 8, background: 'var(--color-space)', border: `1.4px solid ${faded(color)}`, opacity: state === 'ended' ? 0.5 : 1 }
  const { size, ...style } = look
  return (
    <span aria-hidden className="grid flex-none place-items-center" style={{ width: box, height: box }}>
      <span className="box-border block rounded-full" style={{ width: size, height: size, ...style }} />
    </span>
  )
}

export function StateMark({ word }: { word: StateWord }) {
  return <span className={`flex-none whitespace-nowrap font-mono fs-9.5 tracking-[0.08em] ${TONE_INK[word.tone]}`}>{word.word}</span>
}

/**
 * The crew's way in (86b): a chip in the lead's state row, after the
 * session's own chips. Lit while the crew is in the side slot, and a second
 * press closes it. `compact` says only how many there are: what waits is in
 * the badge and above the composer too.
 */
export function CrewChip({ session, compact }: { session: ApiSession; compact: boolean }) {
  const on = useOrbital((s) => crewEnabled(s.settings))
  const open = useOrbital((s) => s.crewPanel?.sessionId === session.id)
  const crew = session.crew
  // A proposal alone is no crew yet: its card is in the conversation.
  if (!on || !crew || crew.proposed || crew.members === 0) return null
  return (
    <button
      type="button"
      data-crew-chip
      aria-pressed={open}
      onClick={() => useOrbital.getState().openCrew(session.id)}
      className={`${headerChipClass(open)} whitespace-nowrap`}
    >
      {crewChip(compact ? { members: crew.members, waiting: 0, paused: null } : crew)}
    </button>
  )
}

/** The line down the side of those a member started: they hang on it (86b). */
function Under({ last, touch, children }: { last: boolean; touch: boolean; children: ReactNode }) {
  const [left, corner, down] = touch ? ['left-[24px]', 'top-[19px]', 'h-[19px]'] : ['left-[26px]', 'top-[18px]', 'h-[18px]']
  return (
    <div className="relative">
      <span aria-hidden className={`absolute top-0 ${left} border-l border-dashed border-line/30 ${last ? down : 'h-full'}`} />
      <span aria-hidden className={`absolute ${corner} ${left} w-4 border-t border-dashed border-line/30`} />
      {children}
    </div>
  )
}

/** The rows a member's or an assignment's own ones follow, with the hairline after the last of them. `touch`: on the phone. */
export function CrewTree<T>({ rows, depthOf, keyOf, touch = false, children }: {
  rows: readonly T[]
  depthOf: (row: T) => number
  keyOf: (row: T) => string | number
  touch?: boolean
  children: (row: T, small: boolean) => ReactNode
}) {
  return rows.map((row, i) => {
    const small = depthOf(row) > 1
    const follows = rows[i + 1] !== undefined && depthOf(rows[i + 1]) > 1
    return (
      <div key={keyOf(row)} className={follows ? '' : `border-b border-line/8 ${small ? 'pb-1.5' : ''}`}>
        {small ? <Under last={!follows} touch={touch}>{children(row, true)}</Under> : children(row, false)}
      </div>
    )
  })
}

const MEMBER_PAD = {
  desktop: { row: 'gap-3 px-5 py-[13px]', small: 'gap-2.5 py-2 pr-5 pl-[50px]' },
  touch: { row: 'gap-3 px-[18px] py-[15px]', small: 'gap-2.5 py-[9px] pr-[18px] pl-[50px]' },
}

/** Who works for the lead, a row each, in the order given (86b, 86h MEMBERS). */
export function MemberRows({ crew, members, color, touch = false, onOpen }: {
  crew: Crew
  members: readonly (Member & { depth: number })[]
  color: string
  touch?: boolean
  onOpen: (memberId: string) => void
}) {
  const pad = MEMBER_PAD[touch ? 'touch' : 'desktop']
  return (
    <CrewTree rows={members} depthOf={(m) => m.depth} keyOf={(m) => m.session.id} touch={touch}>
      {(member, small) => {
        const assignment = assignmentOf(crew, member)
        return (
          <button
            type="button"
            onClick={() => onOpen(member.session.id)}
            className={`flex w-full items-start text-left ${touch ? '' : 'hover:bg-line/5'} ${small ? pad.small : pad.row}`}
          >
            <span className={small ? 'pt-px' : 'pt-[2px]'}><MemberGlyph state={member.state} color={color} small={small} /></span>
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline gap-2.5">
                <span className={`min-w-0 flex-1 leading-[1.35] font-semibold text-pretty text-ink-100 ${small ? 'fs-12.5' : 'fs-13.5'}`}>{member.label}</span>
                <StateMark word={memberWord(member, assignment)} />
              </span>
              <span className={`block text-pretty text-ink-600/88 ${small ? 'mt-0.5 fs-12 leading-[1.4]' : 'mt-1 fs-12.5 leading-[1.45]'}`}>{assignment?.title ?? 'Nothing yet'}</span>
              {!small && <span className="mt-1 block font-mono fs-10.5 text-ink-900/70">{memberPlace(member)}</span>}
            </span>
          </button>
        )
      }}
    </CrewTree>
  )
}

/**
 * What the crew took so far (86b's foot): the whole, then the lead's share
 * and the members', by time where nothing says what it cost. The phone says
 * only the whole (86h).
 */
export function CrewUsageFoot({ usage: { lead, members }, touch = false }: Pick<Crew, 'usage'> & { touch?: boolean }) {
  const ms = lead.ms + members.ms
  const cost = lead.cost + members.cost
  if (ms === 0 && cost === 0) return null
  const share = (part: Crew['usage']['lead']) => (cost > 0 ? formatCostReading({ total: part.cost, partial: part.partial }) : workedFor(part.ms))
  const [a, b] = cost > 0 ? [lead.cost, members.cost] : [lead.ms, members.ms]
  const whole = cost > 0 ? ` · ${formatCostReading({ total: cost, partial: lead.partial || members.partial })}` : ''
  return (
    <div className={`flex-none border-t border-line/10 font-mono ${touch ? 'px-[18px] pt-3 pb-2' : 'px-5 py-[13px]'}`}>
      <div className={`flex text-ink-100 ${touch ? 'fs-11.5' : 'fs-11'}`}><span>whole crew</span><span className="flex-1" /><span>{workedFor(ms)}{whole}</span></div>
      {!touch && (
        <>
          <div aria-hidden className="mt-2 flex h-1 gap-0.5">
            <span className="rounded-[2px] bg-ink-500/85" style={{ flex: a }} />
            <span className="rounded-[2px] bg-ink-500/35" style={{ flex: b }} />
          </div>
          <div className="mt-[7px] flex fs-10.5 text-ink-900/80">
            <span>lead {share(lead)}</span>
            <span className="flex-1" />
            <span>members {share(members)}</span>
          </div>
        </>
      )}
    </div>
  )
}

/** The size of an answer on the crew's cards: under a finger on the phone. */
export const answerSize = (): ButtonProps['size'] => (isPhone() ? 'answer-touch' : 'answer')

/** The card of the crew's own questions and notes (86g, 86j): no needs-you colour, nothing is blocked on it. */
export function CrewCard({ title, children, actions }: { title: string; children: ReactNode; actions: ReactNode }) {
  return (
    <div data-crew-card className="flex flex-col gap-[9px] rounded-[11px] border border-line/20 bg-panel/60 px-3.5 py-[13px]">
      <div className="fs-13.5 leading-[1.4] font-semibold text-ink-100">{title}</div>
      <div className="fs-12.5 leading-[1.5] text-pretty text-ink-600/90">{children}</div>
      <div className="flex flex-wrap gap-2 pt-0.5">{actions}</div>
    </div>
  )
}

/** After a Stop: those under it still work (86g STOP ON THE LEAD, STOP ON A MEMBER WITH MEMBERS). Unanswered, they finish. */
export function StopAskCard({ ask, members, who }: { ask: StopAsk; members: number; who: string }) {
  const { labels } = ask
  const lead = ask.memberId === null
  return (
    <CrewCard
      title={lead ? 'The lead has stopped. Stop the members too?' : `${who} has stopped. Stop ${labels.length === 1 ? labels[0] : 'its members'} too?`}
      actions={
        <>
          <Button variant="lit" size={answerSize()} onClick={() => void stopThemToo(ask)}>
            {lead ? 'Stop members' : labels.length === 1 ? 'Stop it' : labels.length === 2 ? 'Stop both' : 'Stop them'}
          </Button>
          <Button variant="outline" size={answerSize()} onClick={letThemFinish}>
            {labels.length === 1 ? 'Let it finish' : 'Let them finish'}
          </Button>
        </>
      }
    >
      {lead
        ? `${capital(numberWord(labels.length))} of ${numberWord(members)} ${labels.length === 1 ? 'is' : 'are'} working. They can finish what they have, but nobody gives them more.`
        : `${workingLine(labels)} ${labels.length === 1 ? 'It can finish what it has; its result waits' : 'They can finish what they have; their results wait'} until ${who} goes on.`}
    </CrewCard>
  )
}

/** Which crew's conversation a transcript is, for the lines and blocks about it. Absent outside a crew. */
export interface CrewTalk {
  leadId: string
  /** The one above, for a member's own transcript; null in the lead's. */
  parent: string | null
  /** Opens a member for reading. Absent where there is nowhere to open it. */
  openMember?: (memberId: string) => void
}

const CrewTalkContext = createContext<CrewTalk | null>(null)
export const CrewTalkProvider = CrewTalkContext.Provider
export const useCrewTalk = (): CrewTalk | null => useContext(CrewTalkContext)
