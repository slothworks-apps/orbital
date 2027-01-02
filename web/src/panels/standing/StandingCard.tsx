import { useState, type ReactNode } from 'react'
import { checkDraft, type StandingDraft, type StandingProposal } from '@orbital/shared/standing'
import { changedRows, draftRows } from '../../lib/standing'
import { answerProposal, useProposal } from '../../store/standing'
import { useOrbital } from '../../store/store'
import { Button } from '../../ui/Button'
import { Mission, Row, useDraftNames } from './parts'
import { StandingEditor } from './StandingEditor'

function Shown({ draft }: { draft: StandingDraft }) {
  const [all, setAll] = useState(false)
  const rows = draftRows(draft, useDraftNames())
  const folded = rows.filter((row) => !row.shown)
  return (
    <>
      <Mission draft={draft} />
      <div className="border-t border-line/8 pt-2">
        {rows.filter((row) => row.shown || all).map((row) => <Row key={row.key} label={row.label}>{row.value}</Row>)}
        {folded.length > 0 && (
          <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className="mt-1 fs-12 text-ink-900/80 hover:text-ink-100">
            {all ? 'Show less' : `+ ${folded.length} more at their defaults`}
          </button>
        )}
      </div>
    </>
  )
}

function Changes({ was, draft }: { was: StandingDraft; draft: StandingDraft }) {
  const rows = changedRows(was, draft, useDraftNames())
  if (rows.length === 0) return <div className="fs-12.5 text-ink-600/88">Nothing would change.</div>
  return rows.map((row) => (
    <Row key={row.key} label={row.label}>
      <span className="whitespace-pre-wrap">{row.value}</span>
      <span className="mt-0.5 block whitespace-pre-wrap text-ink-900/80">was: {row.was}</span>
    </Row>
  ))
}

const ANSWERED: Record<Exclude<StandingProposal['state'], 'pending'>, (changes: boolean) => string> = {
  approved: (changes) => (changes ? 'changed' : 'started'),
  declined: () => 'not wanted',
  superseded: () => 'replaced by a newer one',
}

function Line({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="box-border flex min-h-9 items-center gap-[9px] overflow-hidden whitespace-nowrap rounded-[9px] border border-line/10 px-3">
      <span className="shrink-0 font-mono fs-10.5 text-ink-900/80">Standing agent</span>
      <span className="min-w-0 truncate fs-12.5 font-semibold text-ink-100">{name}</span>
      <span aria-hidden className="flex-1" />
      <span className="shrink-0 font-mono fs-10 text-ink-900/80">{children}</span>
    </div>
  )
}

/**
 * A standing agent a session proposes, or a change of one (spec
 * 2027-01-02-standing-agents-design § Making one). What is at its default is
 * folded, so what was decided stands out. Nothing exists before Start.
 */
export function StandingCard({ sessionId, proposalId, name, readOnly }: { sessionId: string; proposalId: string; name: string; readOnly: boolean }) {
  const proposal = useProposal(proposalId)
  const elsewhere = useOrbital((s) => s.sessions[sessionId]?.machine?.name)
  const [draft, setDraft] = useState<StandingDraft | null>(null)
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)
  if (!proposal) return <Line name={name || 'proposed'}>{proposal === null && elsewhere ? `answered on ${elsewhere}` : ''}</Line>
  const changes = proposal.was !== null
  if (proposal.state !== 'pending') return <Line name={proposal.draft.name}>{ANSWERED[proposal.state](changes)}</Line>

  const wrong = draft && checkDraft(draft)
  const answer = async (approved: boolean) => {
    setBusy(true)
    setRefused(await answerProposal(proposalId, { approved, ...(approved && draft ? { draft } : {}) }))
    setBusy(false)
  }
  return (
    <div role="group" aria-label="Standing agent" className="flex flex-col gap-[11px] rounded-[11px] border border-warning/45 bg-panel/60 p-3.5 text-ink-100">
      <div className="flex items-center font-mono fs-10 tracking-[0.14em] text-ink-900/80">
        {changes ? 'CHANGE A STANDING AGENT' : 'STANDING AGENT'}
        <span className="flex-1" />
        {draft && <span className="tracking-normal">editing</span>}
      </div>
      {draft ? <StandingEditor draft={draft} onChange={setDraft} /> : (
        <>
          <div className="fs-15 leading-[1.35] font-semibold">{(proposal.was ?? proposal.draft).name}</div>
          {proposal.said && <div data-selectable className="fs-12.5 leading-[1.5] text-pretty text-ink-600/90">{proposal.said}</div>}
          {proposal.was ? <Changes was={proposal.was} draft={proposal.draft} /> : <Shown draft={proposal.draft} />}
        </>
      )}
      {!changes && <p className="border-t border-line/8 pt-[9px] fs-12 leading-[1.5] text-pretty text-ink-600/90">It works without asking you. What it can reach is what this computer is signed in to.</p>}
      {(wrong ?? refused) && <p role="alert" className="fs-12.5 leading-[1.5] text-ink-100">{wrong ?? refused}</p>}
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="lit" size="answer" disabled={busy || wrong !== null} onClick={() => void answer(true)}>{changes ? 'Change it' : 'Start'}</Button>
          {draft ? (
            <Button variant="outline" size="answer" disabled={busy} onClick={() => { setDraft(null); setRefused(null) }}>Cancel</Button>
          ) : (
            <>
              <Button variant="outline" size="answer" disabled={busy} onClick={() => setDraft(proposal.draft)}>Edit…</Button>
              <Button variant="outline" size="answer" disabled={busy} onClick={() => void answer(false)}>No</Button>
            </>
          )}
        </div>
      )}
    </div>
  )
}
