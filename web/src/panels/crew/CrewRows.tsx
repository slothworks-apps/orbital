import type { ReactNode } from 'react'
import { CREW_ORBITAL, type CrewMessagePart } from '@orbital/shared/crew'
import { proposalLine, type CrewCall } from '../../lib/crew'
import { isPhone } from '../../lib/platform'
import type { CrewLine } from '../../lib/types'
import { useCrewStore } from '../../store/crew'
import { openSettingsSection } from '../../store/store'
import { useState } from 'react'
import { QuietRow } from '../QuietRow'
import { ProposalBody } from './ProposalCard'
import { useCrewTalk } from './parts'

const LINK = 'cursor-pointer text-ink-900/75 hover:text-ink-100'

/** A line about the crew where it happened (86c after an answer, 86d AFTERWARDS). */
export function CrewLineRow({ line }: { line: CrewLine }) {
  if (line.kind === 'proposal') return <ProposalLineRow proposalId={line.proposalId} />
  if (line.kind === 'saved') {
    return (
      <QuietRow
        glyph="✓"
        title="Saved as template"
        label={`Saved as template: ${line.name}`}
        action={isPhone() ? undefined : <button type="button" className={LINK} onClick={() => openSettingsSection('crewTemplates')}>Settings ›</button>}
      >
        <span className="min-w-0 truncate">{line.name}</span>
      </QuietRow>
    )
  }
  const title = line.asked ? 'Answered' : line.allowed ? 'Allowed' : 'Denied'
  return (
    <QuietRow glyph={line.allowed ? '✓' : '✕'} title={title} label={`${title}: ${line.who}`} body={line.what} mono={!line.asked}>
      <span className="min-w-0 truncate">{line.who} · {line.what}</span>
    </QuietRow>
  )
}

/** An answered proposal: one line that unfolds to the card as it was approved. */
function ProposalLineRow({ proposalId }: { proposalId: number }) {
  const talk = useCrewTalk()
  const proposal = useCrewStore((s) => (talk ? s.views[talk.leadId]?.proposals.find((p) => p.id === proposalId) : undefined))
  const [open, setOpen] = useState(false)
  if (!proposal) return null
  const { glyph, title, rest } = proposalLine(proposal)
  return (
    <div className="flex flex-col gap-2">
      <QuietRow
        glyph={glyph}
        title={title}
        label={`${title}: ${rest}`}
        action={<button type="button" className={LINK} aria-expanded={open} onClick={() => setOpen((v) => !v)}>{open ? 'close ⌄' : 'open ›'}</button>}
      >
        <span className="min-w-0 truncate">{rest}</span>
      </QuietRow>
      {open && (
        <div className="flex flex-col gap-[11px] rounded-[11px] border border-line/16 bg-panel/60 p-3.5">
          <ProposalBody proposal={proposal} />
        </div>
      )}
    </div>
  )
}

/** `from Reviewer result open ↗` over what was said (86b), and turned around as `to Developer answer` (86j). */
export function CrewBlock({ way, who, what, open, children }: {
  way: 'from' | 'to'; who: string; what: string; open?: () => void; children: ReactNode
}) {
  const head = (
    <>
      <span className="flex-none">{way}</span>
      <span className="min-w-0 truncate text-ink-100">{who}</span>
      <span className="flex-none">{what}</span>
      <span aria-hidden className="flex-1" />
      {open && <span className="flex-none text-sky">open ↗</span>}
    </>
  )
  const box = `flex w-full items-center gap-2 border-b border-line/12 px-3 text-left font-mono fs-10.5 text-ink-900/85 ${isPhone() && open ? 'min-h-11' : 'py-[7px]'}`
  return (
    <div data-crew-block={way} className="w-full overflow-hidden rounded-[10px] border border-line/20 bg-line/7">
      {open ? (
        <button type="button" title={`Open ${who}`} onClick={open} className={`${box} cursor-pointer hover:bg-line/6`}>{head}</button>
      ) : (
        <div className={box}>{head}</div>
      )}
      <div data-selectable className="px-3 pb-[11px] pt-[9px] fs-13 leading-[1.5] whitespace-pre-wrap text-pretty text-ink-100 [overflow-wrap:anywhere]">{children}</div>
    </div>
  )
}

/** What Orbital itself told a session of the crew, such as a change the user made: the text is for the agent, so one line stands for it. */
function OrbitalLine({ part }: { part: CrewMessagePart }) {
  return (
    <QuietRow glyph="◇" title={part.title} label={part.title} body={part.text}>
      <span className="min-w-0 truncate">{part.brief || part.text}</span>
    </QuietRow>
  )
}

/** What members reported to the one above, or what came down from it: a block per sender. */
export function CrewMessageBlocks({ parts }: { parts: readonly CrewMessagePart[] }) {
  const talk = useCrewTalk()
  return (
    <div className="flex w-full flex-col gap-3">
      {parts.map((part, i) => part.role === CREW_ORBITAL ? <OrbitalLine key={i} part={part} /> : (
        <CrewBlock
          key={i}
          way="from"
          who={part.role}
          what={part.kind === 'note' ? 'message' : part.kind}
          // The one above is read in its own panel, a member in the crew's.
          open={talk?.openMember && part.sessionId !== talk.leadId && part.role !== talk.parent ? () => talk.openMember!(part.sessionId) : undefined}
        >
          {part.kind === 'assignment' && part.title && <span className="mb-1 block font-semibold">{part.title}</span>}
          {part.text}
          {part.unreported && <span className="mt-1.5 block fs-12 text-ink-900/75">It ended without a report. This is the end of what it said.</span>}
        </CrewBlock>
      ))}
    </div>
  )
}

/** The crew's own calls (86b `→ Assignment sent`, 86j `to Developer answer`). */
export function CrewCallRow({ call }: { call: CrewCall }) {
  const talk = useCrewTalk()
  if (call.kind === 'assigned') {
    const title = call.planned ? 'Put on the board' : 'Assignment sent'
    return (
      <QuietRow glyph="→" title={title} label={`${title}: ${call.title}`} body={call.text || undefined}>
        <span className="min-w-0 truncate">{[call.to, call.title].filter(Boolean).join(' · ')}</span>
      </QuietRow>
    )
  }
  return <CrewBlock way="to" who={call.to ?? talk?.parent ?? 'Lead'} what={call.what}>{call.text}</CrewBlock>
}
