import { CREW_LIMIT_MAX, CREW_NAME_MAX } from '@orbital/shared/crew'
import { shortenPath } from '../../lib/format'
import { Input, TextArea } from '../../ui/Input'
import { Segmented } from '../../ui/Segmented'
import { Select } from '../../ui/Select'
import { Stepper } from '../../ui/Stepper'
import { MemberWindow } from '../crew/MemberWindow'
import { Field } from '../crew/RoleForm'
import { type CrewDraft } from './logic'
import { RolesEditor } from './RolesEditor'

export interface ProjectChoice {
  root: string
  name: string
}

/** `Feature - Crew` 86f THE EDITOR: the crew on the left, its roles in the middle, the picked one's form on the right. */
export function CrewTemplateEditor({ draft, onChange, projects, startProject }: {
  draft: CrewDraft
  onChange: (draft: CrewDraft) => void
  projects: readonly ProjectChoice[]
  /** What *One project* starts at. */
  startProject: ProjectChoice | undefined
}) {
  const set = (change: Partial<CrewDraft>) => onChange({ ...draft, ...change })
  const { scope } = draft
  // The template's own project may have no session left, and so not be listed.
  const offered = scope.kind === 'project' && !projects.some((p) => p.root === scope.root) ? [scope, ...projects] : projects
  const inProject = (project: ProjectChoice | undefined) => project && set({ scope: { kind: 'project', root: project.root, name: project.name } })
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
        <MemberWindow value={draft.memberWindow} onChange={(memberWindow) => set({ memberWindow })} />
        <Field label="INSTRUCTIONS FOR THE LEAD">
          <TextArea size="sm" rows={7} aria-label="Instructions for the lead" value={draft.leadInstructions} onChange={(e) => set({ leadInstructions: e.target.value })} />
        </Field>
      </div>

      <RolesEditor roles={draft.roles} onChange={(roles) => set({ roles })} cwd={scope.kind === 'project' ? scope.root : undefined} />
    </div>
  )
}
