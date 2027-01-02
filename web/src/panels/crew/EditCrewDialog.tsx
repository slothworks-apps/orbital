import { useEffect, useState } from 'react'
import { CREW_LIMIT_MAX, type CrewSetup } from '@orbital/shared/crew'
import { api } from '../../lib/api'
import { setupProblem } from '../../lib/crew'
import { reportError } from '../../lib/errors'
import { changeCrew, useCrewStore } from '../../store/crew'
import { useOrbital } from '../../store/store'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { TextArea } from '../../ui/Input'
import { Stepper } from '../../ui/Stepper'
import { RolesEditor } from '../crewTemplates/RolesEditor'
import { MemberWindow } from './MemberWindow'
import { Field } from './RoleForm'

const close = () => useCrewStore.setState({ editingId: null })

/**
 * *Edit crew…* of a crew that runs: its roles, how many may be in it and what
 * the lead is told. Open while the crew store's `editingId` names the lead.
 */
export function EditCrewDialog() {
  const editingId = useCrewStore((s) => s.editingId)
  // Kept through the closing, so the dialog does not empty as it fades.
  const [shownId, setShownId] = useState<string | null>(null)
  if (editingId !== null && editingId !== shownId) setShownId(editingId)
  const session = useOrbital((s) => (shownId ? s.sessions[shownId] : undefined))
  const [draft, setDraft] = useState<CrewSetup | null>(null)
  const [saving, setSaving] = useState(false)
  const open = editingId !== null && draft !== null && session !== undefined

  useEffect(() => {
    if (editingId === null) return
    let live = true
    setDraft(null)
    api.crewSetup(editingId).then(
      (setup) => { if (live) setDraft(setup) },
      (err: unknown) => {
        if (!live) return
        reportError(err, 'Could not read the crew')
        close()
      },
    )
    return () => { live = false }
  }, [editingId])

  const problem = draft && setupProblem(draft)
  const save = async () => {
    if (!editingId || !draft || problem || saving) return
    setSaving(true)
    const saved = await changeCrew(editingId, draft)
    setSaving(false)
    if (saved) close()
  }

  return (
    <Dialog
      open={open}
      size="2xl"
      eyebrow="CREW"
      title={`Edit the crew of ${session?.title || 'this session'}`}
      onClose={saving ? () => {} : close}
      footerCaption={problem ? `not saved · ${problem}` : 'The lead is told of what concerns it. A new agent, model or place holds for new members only; when they sum up, from a member’s next start.'}
      footer={
        <>
          <Button variant="ghost" size="lg" onClick={close} disabled={saving}>Cancel</Button>
          <Button variant="primary" size="lg" onClick={() => void save()} disabled={saving || problem !== null}>{saving ? 'Saving…' : 'Save'}</Button>
        </>
      }
    >
      {draft && (
        <div className="grid min-h-0 grid-cols-[236px_minmax(0,1fr)] gap-[22px]">
          <div className="flex flex-col gap-[15px]">
            <Field label="AT MOST" note="both levels">
              <Stepper label="Members at most" unit={draft.limit === 1 ? 'member' : 'members'} value={draft.limit} min={1} max={CREW_LIMIT_MAX} onChange={(limit) => setDraft({ ...draft, limit })} />
            </Field>
            <MemberWindow value={draft.memberWindow} onChange={(memberWindow) => setDraft({ ...draft, memberWindow })} />
            <Field label="INSTRUCTIONS FOR THE LEAD">
              <TextArea size="sm" rows={9} aria-label="Instructions for the lead" value={draft.leadInstructions} onChange={(e) => setDraft({ ...draft, leadInstructions: e.target.value })} />
            </Field>
          </div>
          <RolesEditor roles={draft.roles} leadMode={session?.permissionMode ?? undefined} machine={session?.machine?.id} cwd={session?.machine ? undefined : session?.cwd} onChange={(roles) => setDraft({ ...draft, roles })} />
        </div>
      )}
    </Dialog>
  )
}
