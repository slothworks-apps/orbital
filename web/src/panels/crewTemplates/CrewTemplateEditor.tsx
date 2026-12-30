import { useState } from 'react'
import { CREW_LIMIT_MAX, CREW_NAME_MAX, CREW_ROLES_MAX, type CrewRole } from '@orbital/shared/crew'
import { shortenPath } from '../../lib/format'
import { newRole } from '../../store/crew'
import { Input, TextArea } from '../../ui/Input'
import { ModeDot } from '../../ui/ModeDot'
import { Segmented } from '../../ui/Segmented'
import { Select } from '../../ui/Select'
import { Stepper } from '../../ui/Stepper'
import { Field, RoleForm } from '../crew/RoleForm'
import { FieldLabel } from '../FieldLabel'
import { AgentFileDialog } from './AgentFileDialog'
import { roleFromAgent, type CrewDraft } from './logic'

export interface ProjectChoice {
  root: string
  name: string
}

const ADD = 'px-[11px] text-left fs-12.5 text-sky hover:brightness-110'

/** `Feature - Crew` 86f THE EDITOR: the crew on the left, its roles in the middle, the picked one's form on the right. */
export function CrewTemplateEditor({ draft, onChange, projects, startProject }: {
  draft: CrewDraft
  onChange: (draft: CrewDraft) => void
  projects: readonly ProjectChoice[]
  /** What *One project* starts at. */
  startProject: ProjectChoice | undefined
}) {
  const [openId, setOpenId] = useState(draft.roles[0]?.id)
  const [fromFile, setFromFile] = useState(false)
  const role = draft.roles.find((r) => r.id === openId) ?? draft.roles[0]
  const set = (change: Partial<CrewDraft>) => onChange({ ...draft, ...change })
  const { scope } = draft
  // The template's own project may have no session left, and so not be listed.
  const offered = scope.kind === 'project' && !projects.some((p) => p.root === scope.root) ? [scope, ...projects] : projects
  const inProject = (project: ProjectChoice | undefined) => project && set({ scope: { kind: 'project', root: project.root, name: project.name } })
  const add = (added: CrewRole) => {
    set({ roles: [...draft.roles, added] })
    setOpenId(added.id)
  }
  const remove = (id: string) => {
    const at = draft.roles.findIndex((r) => r.id === id)
    const roles = draft.roles.filter((r) => r.id !== id)
    set({ roles })
    setOpenId(roles[Math.min(at, roles.length - 1)]?.id)
  }

  return (
    <div className="grid min-h-0 grid-cols-[236px_minmax(0,1fr)] gap-[22px]">
      <div className="flex flex-col gap-[15px]">
        <Field label="NAME">
          <Input size="sm" aria-label="Name" autoFocus={!draft.name} maxLength={CREW_NAME_MAX} placeholder="Large feature" value={draft.name} onChange={(e) => set({ name: e.target.value })} />
        </Field>
        <Field label="DESCRIPTION">
          <Input size="sm" aria-label="Description" maxLength={1000} value={draft.description} onChange={(e) => set({ description: e.target.value })} />
        </Field>
        <Field label="FOR">
          <Segmented
            size="halves"
            label="For"
            value={scope.kind}
            options={[
              { value: 'global', label: 'Every project' },
              { value: 'project', label: 'One project', disabled: offered.length === 0, title: offered.length === 0 ? 'No project has run a session yet' : undefined },
            ]}
            onChange={(kind) => (kind === 'global' ? set({ scope: { kind } }) : inProject(startProject ?? offered[0]))}
          />
          {scope.kind === 'project' && (
            <Select
              aria-label="Project"
              value={scope.root}
              options={offered.map((p) => ({ value: p.root, label: shortenPath(p.root) }))}
              onChange={(root) => inProject(offered.find((p) => p.root === root))}
            />
          )}
        </Field>
        <Field label="AT MOST" note="both levels">
          <Stepper label="Members at most" unit={draft.limit === 1 ? 'member' : 'members'} value={draft.limit} min={1} max={CREW_LIMIT_MAX} onChange={(limit) => set({ limit })} />
        </Field>
        <Field label="INSTRUCTIONS FOR THE LEAD">
          <TextArea size="sm" rows={7} aria-label="Instructions for the lead" value={draft.leadInstructions} onChange={(e) => set({ leadInstructions: e.target.value })} />
        </Field>
      </div>

      <div className="flex min-w-0 gap-5">
        <div className="flex w-[178px] flex-none flex-col gap-[7px]">
          <FieldLabel>ROLES</FieldLabel>
          {draft.roles.map((r) => (
            <button
              key={r.id}
              type="button"
              aria-pressed={r.id === role?.id}
              onClick={() => setOpenId(r.id)}
              className={`flex items-center gap-[9px] rounded-[9px] border px-[11px] py-[9px] text-left ${r.id === role?.id ? 'border-accent/70 bg-accent/8' : 'border-line/14 bg-space/40 hover:border-line/26'}`}
            >
              <span className="w-2 flex-none">{r.access === 'write' && <ModeDot mode={r.mode ?? 'acceptEdits'} size={8} />}</span>
              <span className="min-w-0 flex-1 truncate fs-13 font-semibold text-ink-100">{r.name || 'New role'}</span>
              <span className="flex-none font-mono fs-10 text-ink-900/60">{r.access === 'write' ? 'writes' : 'reads'}</span>
            </button>
          ))}
          {draft.roles.length < CREW_ROLES_MAX && (
            <>
              <button type="button" className={`${ADD} py-[9px]`} onClick={() => add(newRole(''))}>+ Add role</button>
              <button type="button" className={ADD} onClick={() => setFromFile(true)}>+ From an agent file…</button>
            </>
          )}
        </div>
        {role && (
          <div className="flex min-w-0 flex-1 flex-col gap-3.5 border-l border-line/10 pl-5">
            {/* Keyed: the form keeps the paths as they are typed, which are one role's. */}
            <RoleForm key={role.id} role={role} onChange={(next) => set({ roles: draft.roles.map((r) => (r.id === next.id ? next : r)) })} />
            {/* A crew without a role cannot be saved, so the last one is only edited. */}
            {draft.roles.length > 1 && (
              <button type="button" onClick={() => remove(role.id)} className="self-start fs-12.5 text-ink-900/80 hover:text-ink-100">Remove role</button>
            )}
          </div>
        )}
      </div>
      <AgentFileDialog
        open={fromFile}
        cwd={scope.kind === 'project' ? scope.root : undefined}
        onClose={() => setFromFile(false)}
        onPick={(agent) => {
          setFromFile(false)
          const copy = roleFromAgent(agent, draft.roles)
          // The nameless role a new template opens with is replaced, not left behind to be named.
          const blank = draft.roles.length === 1 && !draft.roles[0].name.trim() && !draft.roles[0].instructions.trim()
          if (!blank) return add(copy)
          set({ roles: [copy] })
          setOpenId(copy.id)
        }}
      />
    </div>
  )
}
