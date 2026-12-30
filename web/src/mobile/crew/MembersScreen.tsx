import { CrewUsageFoot, MemberRows, useCrewColor } from '../../panels/crew/parts'
import { useOrbital } from '../../store/store'
import { pushedTop, useMobile } from '../state'
import { MobileScreen } from '../ui'
import { CrewHeader } from './CrewHeader'
import { listedMembers } from './model'
import { usePhoneCrew } from './usePhoneCrew'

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
    <MobileScreen header={<CrewHeader title="Members" under={lead?.title || 'Untitled session'} />} footer={crew && <CrewUsageFoot usage={crew.usage} touch />}>
      {crew && <MemberRows crew={crew} members={members} color={color} touch onOpen={(memberId) => openMember({ leadId, memberId })} />}
      {members.length === 0 && (
        <p className="px-[18px] py-4 text-pretty fs-12.5 leading-[1.55] text-ink-600/85">
          {crew ? 'Nobody works for the lead. It starts members when it hands out an assignment.' : 'The members are not read yet.'}
        </p>
      )}
    </MobileScreen>
  )
}
