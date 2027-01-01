import { useState, type ReactNode } from 'react'
import { CREW_LIMIT_MAX, CREW_ROLES_MAX, type CrewProposal, type CrewRole } from '@orbital/shared/crew'
import { markedMode, roleLine, type Crew } from '../../lib/crew'
import { isPhone } from '../../lib/platform'
import { answerProposal, newRole } from '../../store/crew'
import { useOrbital } from '../../store/store'
import { Button } from '../../ui/Button'
import { Checkbox } from '../../ui/Checkbox'
import { Input } from '../../ui/Input'
import { ModeDot } from '../../ui/ModeDot'
import { Segmented } from '../../ui/Segmented'
import { Stepper } from '../../ui/Stepper'
import { CloseGlyph } from '../../ui/UtilityButton'
import { answerSize, useCrewTalk } from './parts'
import { RoleForm, withAccess } from './RoleForm'

/** One role of a proposal or a template (86d, 86e ROLES). `end` is what stands at its right. */
export function RoleRow({ role, leadMode, name, foot, end }: { role: CrewRole; leadMode: string; name?: ReactNode; foot?: ReactNode; end?: ReactNode }) {
  const dot = markedMode(role, leadMode)
  return (
    <div className="flex items-start gap-2.5 border-t border-line/8 py-[9px]">
      <span className="w-2 flex-none pt-1.5">{dot && <ModeDot mode={dot} size={8} />}</span>
      <div className="min-w-0 flex-1">
        {name ?? <div className="fs-13 leading-[1.35] font-semibold text-ink-100">{role.name}</div>}
        <div className="mt-1 font-mono fs-10.5 leading-[1.5] text-ink-900/80 [overflow-wrap:anywhere]">{roleLine(role, leadMode)}</div>
        {foot ?? <div className="mt-[3px] fs-12 text-ink-600/85">{role.startsMembers ? 'may start its own members' : 'starts no members'}</div>}
      </div>
      {end ?? <span className="flex-none font-mono fs-10.5 whitespace-nowrap text-ink-500/85">{role.access === 'write' ? 'writes' : 'only reads'}</span>}
    </div>
  )
}

/** The mode the lead is in, which a role without one of its own takes. */
function useLeadMode(): string {
  const leadId = useCrewTalk()?.leadId
  return useOrbital((s) => (leadId ? s.sessions[leadId]?.permissionMode : null)) ?? 'acceptEdits'
}

const atMost = (limit: number): string => `At most ${limit} ${limit === 1 ? 'member' : 'members'}, on both levels`

/** The proposal as it reads: why, who, and how many. */
export function ProposalBody({ proposal }: { proposal: CrewProposal }) {
  const leadMode = useLeadMode()
  return (
    <>
      {proposal.said && <div data-selectable className="fs-12.5 leading-[1.5] text-pretty text-ink-600/90">{proposal.said}</div>}
      <div>
        {proposal.roles.map((role) => <RoleRow key={role.id} role={role} leadMode={leadMode} />)}
        <div className="border-t border-line/8 pt-[9px] fs-12.5 text-ink-100">{atMost(proposal.limit)}</div>
      </div>
    </>
  )
}

/**
 * What the lead asks to be approved before anyone starts (86d): a crew, or
 * more of it than was allowed. Edited in place; a role's name opens the rest
 * of it. The phone only approves or refuses: editing roles and keeping them as
 * a template stay on the computer.
 */
export function ProposalCard({ leadId, crew, proposal, readOnly = false }: { leadId: string; crew: Crew; proposal: CrewProposal; readOnly?: boolean }) {
  const leadMode = useLeadMode()
  const [draft, setDraft] = useState<{ roles: CrewRole[]; limit: number } | null>(null)
  const [opened, setOpened] = useState<string | null>(null)
  const [saving, setSaving] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const machine = useOrbital((s) => s.sessions[leadId]?.machine?.id)
  const more = proposal.kind === 'more'
  const inUse = crew.members.filter((m) => m.state !== 'ended').length
  const limitNow = crew.crew?.limit ?? 0

  const answer = async (approve: boolean) => {
    if (busy) return
    setBusy(true)
    const name = saving?.trim()
    await answerProposal(leadId, proposal.id, {
      approve,
      ...(approve && draft ? draft : {}),
      ...(approve && name ? { saveAs: { name } } : {}),
    })
    setBusy(false)
  }
  const change = (role: CrewRole) => setDraft((d) => d && { ...d, roles: d.roles.map((r) => (r.id === role.id ? role : r)) })
  const ready = !draft || (draft.roles.every((r) => r.name.trim() !== '') && (more || draft.roles.length > 0))

  return (
    <div data-crew-proposal={proposal.id} role="group" aria-label={more ? 'More members' : 'Crew proposal'} className="flex flex-col gap-[11px] rounded-[11px] border border-warning/45 bg-panel/60 p-3.5 text-ink-100">
      <div className="flex items-center font-mono fs-10 tracking-[0.14em] text-ink-500/85">
        {more ? 'MORE MEMBERS' : 'CREW PROPOSAL'}
        <span className="flex-1" />
        <span className="tracking-normal text-ink-900/60">
          {[
            proposal.forRole ? `for ${proposal.forRole}` : null,
            draft ? 'editing' : more ? `${inUse} of ${limitNow} in use` : null,
          ].filter(Boolean).join(' · ')}
        </span>
      </div>
      {!draft && proposal.said && <div data-selectable className="fs-12.5 leading-[1.5] text-pretty text-ink-600/90">{proposal.said}</div>}
      <div>
        {!draft && proposal.roles.map((role) => <RoleRow key={role.id} role={role} leadMode={leadMode} />)}
        {draft?.roles.map((role) => (
          <div key={role.id}>
            <RoleRow
              role={role}
              leadMode={leadMode}
              name={
                <button type="button" aria-expanded={opened === role.id} onClick={() => setOpened((id) => (id === role.id ? null : role.id))} className="text-left fs-13 leading-[1.35] font-semibold text-ink-100">
                  {role.name || 'New role'} <span aria-hidden className="fs-9 text-ink-900/60">{opened === role.id ? '▾' : '▸'}</span>
                </button>
              }
              foot={
                opened === role.id ? <></> : (
                  <div className="mt-[7px]">
                    <Checkbox checked={role.startsMembers} onChange={(startsMembers) => change({ ...role, startsMembers })} label="may start its own members" />
                  </div>
                )
              }
              end={
                <span className="flex flex-none items-center gap-1">
                  {opened !== role.id && (
                    <Segmented
                      size="inline"
                      label={`${role.name}: files`}
                      value={role.access}
                      options={[{ value: 'write', label: 'writes' }, { value: 'read', label: 'only reads' }]}
                      onChange={(access) => change(withAccess(role, access))}
                    />
                  )}
                  <button type="button" aria-label={`Remove ${role.name || 'the role'}`} onClick={() => setDraft({ ...draft, roles: draft.roles.filter((r) => r.id !== role.id) })} className="grid size-6 place-items-center rounded-md text-ink-900/60 hover:bg-line/10 hover:text-ink-100">
                    <CloseGlyph />
                  </button>
                </span>
              }
            />
            {opened === role.id && <div className="pb-3.5 pl-[18px]"><RoleForm role={role} machine={machine} onChange={change} /></div>}
          </div>
        ))}
        <div className="flex items-center gap-1.5 border-t border-line/8 pt-[9px] fs-12.5">
          {draft ? (
            <>
              At most
              <Stepper size="inline" label="Members at most" value={draft.limit} min={Math.max(1, more ? inUse : 1)} max={CREW_LIMIT_MAX} onChange={(limit) => setDraft({ ...draft, limit })} />
              members
              <span className="flex-1" />
              {draft.roles.length < CREW_ROLES_MAX && (
                <button
                  type="button"
                  className="fs-12 text-sky"
                  onClick={() => {
                    const role = newRole('')
                    setDraft({ ...draft, roles: [...draft.roles, role] })
                    setOpened(role.id)
                  }}
                >
                  + Add role
                </button>
              )}
            </>
          ) : more ? (
            proposal.limit > limitNow ? `Raises the limit from ${limitNow} to ${proposal.limit}.` : `The limit stays at ${limitNow}.`
          ) : (
            atMost(proposal.limit)
          )}
        </div>
      </div>
      {saving !== null && !readOnly && (
        <Input size="sm" autoFocus aria-label="Template name" placeholder="Name of the template" value={saving} onChange={(e) => setSaving(e.target.value)} />
      )}
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="lit" size={answerSize()} disabled={busy || !ready} onClick={() => void answer(true)}>Approve</Button>
          {draft ? (
            <Button variant="outline" size={answerSize()} disabled={busy} onClick={() => { setDraft(null); setOpened(null) }}>Cancel</Button>
          ) : (
            <>
              {!isPhone() && (
                <Button variant="outline" size={answerSize()} disabled={busy} onClick={() => setDraft({ roles: proposal.roles, limit: proposal.limit })}>Edit…</Button>
              )}
              <Button variant="outline" size={answerSize()} disabled={busy} onClick={() => void answer(false)}>Refuse</Button>
            </>
          )}
          <span className="flex-1" />
          {!more && !isPhone() && (
            <button type="button" className="fs-12 text-sky" onClick={() => setSaving((s) => (s === null ? '' : null))}>
              {saving === null ? 'save as template' : 'don’t save'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
