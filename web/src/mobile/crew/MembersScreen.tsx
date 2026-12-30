import { assignmentOf, memberPlace, memberWord, workedFor, type Crew } from '../../lib/crew'
import { MemberGlyph, StateMark, useCrewColor } from '../../panels/crew/parts'
import { useOrbital } from '../../store/store'
import { pushedTop, useMobile } from '../state'
import { MobileScreen } from '../ui'
import { CrewHeader } from './CrewHeader'
import { listedMembers, type ListedMember } from './model'
import { usePhoneCrew } from './usePhoneCrew'

/** The dashed line a third level hangs on, as the desktop's panel draws it (86b). */
function Branch({ last }: { last: boolean }) {
  return (
    <>
      <span aria-hidden className={`absolute left-[24px] top-0 block border-l border-dashed border-line/30 ${last ? 'h-[19px]' : 'h-full'}`} />
      <span aria-hidden className="absolute left-[24px] top-[19px] block w-4 border-t border-dashed border-line/30" />
    </>
  )
}

function MemberRow({ crew, member, last, color, onOpen }: { crew: Crew; member: ListedMember; last: boolean; color: string; onOpen: () => void }) {
  const small = member.depth > 1
  const assignment = assignmentOf(crew, member)
  return (
    <button
      type="button"
      onClick={onOpen}
      className={`relative flex w-full items-start text-left ${small ? 'gap-2.5 py-[9px] pl-[50px] pr-[18px]' : 'gap-3 px-[18px] py-[15px]'}`}
    >
      {small && <Branch last={last} />}
      <span className={small ? 'pt-px' : 'pt-[2px]'}><MemberGlyph state={member.state} color={color} small={small} /></span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2.5">
          <span className={`min-w-0 flex-1 text-pretty font-semibold leading-[1.35] text-ink-100 ${small ? 'fs-12.5' : 'fs-13.5'}`}>{member.label}</span>
          <StateMark word={memberWord(member, assignment)} />
        </span>
        <span className={`block text-pretty ${small ? 'mt-0.5 fs-12 leading-[1.4] text-ink-600/85' : 'mt-1 fs-12.5 leading-[1.45] text-ink-600/88'}`}>
          {assignment?.title ?? 'Nothing yet'}
        </span>
        {!small && <span className="mt-1 block font-mono fs-10.5 text-ink-900/70">{memberPlace(member)}</span>}
      </span>
    </button>
  )
}

/** `whole crew   3h 48m · $31.20`; the shares of the lead and the members stay on the Mac. */
function Usage({ usage: { lead, members } }: Pick<Crew, 'usage'>) {
  const [ms, cost] = [lead.ms + members.ms, lead.cost + members.cost]
  if (ms === 0 && cost === 0) return undefined
  return (
    <div className="flex border-t border-line/10 px-[18px] pb-2 pt-3 font-mono fs-11.5 text-ink-100">
      <span className="flex-1">whole crew</span>
      <span>{workedFor(ms)}{cost > 0 && ` · $${cost.toFixed(2)}`}</span>
    </div>
  )
}

/**
 * Who works for the lead (canvas `Feature - Crew` 86h MEMBERS; spec
 * 2026-12-29-crew-design § Phone), pushed over its session. Whoever waits is
 * on top; each opens for reading. The board stays on the Mac.
 */
export function MembersScreen() {
  const leadId = useMobile((s) => pushedTop(s, 'crew')?.sessionId)
  return leadId ? <Members key={leadId} leadId={leadId} /> : null
}

function Members({ leadId }: { leadId: string }) {
  const lead = useOrbital((s) => s.sessions[leadId])
  const crew = usePhoneCrew(lead)
  const color = useCrewColor(leadId)
  const openMember = useMobile((s) => s.openMember)
  const members = crew ? listedMembers(crew) : []
  return (
    <MobileScreen header={<CrewHeader title="Members" under={lead?.title || 'Untitled session'} />} footer={crew && <Usage usage={crew.usage} />}>
      {members.map((member, i) => {
        const follows = (members[i + 1]?.depth ?? 0) > 1
        return (
          <div key={member.session.id} className={follows ? '' : `border-b border-line/8 ${member.depth > 1 ? 'pb-1.5' : ''}`}>
            <MemberRow crew={crew!} member={member} last={!follows} color={color} onOpen={() => openMember({ leadId, memberId: member.session.id })} />
          </div>
        )
      })}
      {members.length === 0 && (
        <p className="px-[18px] py-4 text-pretty fs-12.5 leading-[1.55] text-ink-600/85">
          {crew ? 'Nobody works for the lead. It starts members when it hands out an assignment.' : 'The members are not read yet.'}
        </p>
      )}
    </MobileScreen>
  )
}
