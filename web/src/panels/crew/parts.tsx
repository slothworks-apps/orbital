import { createContext, useContext, type ReactNode } from 'react'
import type { CrewMemberState } from '@orbital/shared/crew'
import { crewChip, crewEnabled, TONE_INK, type StateWord } from '../../lib/crew'
import { primaryTag } from '../../lib/primaryTag'
import { tagColor, type ApiSession } from '../../lib/types'
import type { StopAsk } from '../../store/crew'
import { letThemFinish, stopThemToo } from '../../store/crew'
import { useOrbital } from '../../store/store'
import { numberWord, workingLine } from '../../lib/crew'
import { isPhone } from '../../lib/platform'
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
 * press closes it.
 */
export function CrewChip({ session }: { session: ApiSession }) {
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
      {crewChip(crew)}
    </button>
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

const capital = (text: string): string => text[0].toUpperCase() + text.slice(1)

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
