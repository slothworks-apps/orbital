import { useState, type ReactNode } from 'react'
import type { CrewRole } from '@orbital/shared/crew'
import { memberProviders, takesMode, WHOLE_PATHS, withProvider } from '../../lib/crew'
import { BUILT_IN_MODES, providerCatalog, providerModes } from '../../lib/providers'
import { permissionMode } from '../../lib/permissionModes'
import { useOrbital } from '../../store/store'
import { useProviders } from '../../store/useProviders'
import { Input, TextArea } from '../../ui/Input'
import { Segmented } from '../../ui/Segmented'
import { Select } from '../../ui/Select'
import { SwitchButton } from '../../ui/Switch'
import { FieldLabel } from '../FieldLabel'

const LEADS = ''

export function Field({ label, note, children }: { label: string; note?: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center gap-2">
        <FieldLabel>{label}</FieldLabel>
        <span className="flex-1" />
        {note && <span className="font-mono fs-10 tracking-[0.04em] text-ink-900/55">{note}</span>}
      </div>
      {children}
    </div>
  )
}

/** Switched to only reading, a role has no mode and no path: there is nothing to allow. */
export function withAccess(role: CrewRole, access: CrewRole['access']): CrewRole {
  return access === 'read' ? { ...role, access, mode: null, territory: [] } : { ...role, access }
}

export const territoryOf = (text: string): string[] => text.split(',').map((p) => p.trim()).filter(Boolean)

/**
 * Everything a role says (canvas `Feature - Crew` 86f THE EDITOR and A ROLE,
 * BY WHAT IT MAY DO WITH FILES). The same form in Settings, in New session
 * and in the lead's proposal.
 */
export function RoleForm({ role, onChange, machine }: {
  role: CrewRole
  onChange: (role: CrewRole) => void
  /** The device the crew runs on; this one when left out. */
  machine?: string
}) {
  const claudeModels = useOrbital((s) => s.models)
  const providers = useProviders(machine)
  const agents = memberProviders(providers, role)
  const chosen = agents.find((p) => p.id === role.provider)
  const models = providerCatalog(chosen) ?? claudeModels
  const modes = providerModes(role.provider ?? undefined, chosen) ?? BUILT_IN_MODES
  const set = (change: Partial<CrewRole>) => onChange({ ...role, ...change })
  // Typed as text: a comma being written must not lose its place.
  const [paths, setPaths] = useState(role.territory.join(', '))
  const [fixed, setFixed] = useState(role.territory.length > 0)
  const writes = role.access === 'write'
  const shared = role.place === 'shared'
  const listed = role.model === null || models.some((m) => m.value === role.model)

  const territory = (
    <Input
      font="mono"
      size="sm"
      aria-label="May write to"
      value={paths}
      placeholder={shared ? 'docs/design/**' : 'anywhere in its worktree'}
      onChange={(e) => {
        setPaths(e.target.value)
        set({ territory: territoryOf(e.target.value) })
      }}
    />
  )

  return (
    <div className="flex min-w-0 flex-col gap-3.5">
      <Field label="ROLE">
        <Input size="sm" aria-label="Role" value={role.name} placeholder="Developer" onChange={(e) => set({ name: e.target.value })} />
      </Field>
      <Field label="INSTRUCTIONS">
        <TextArea size="sm" rows={3} aria-label="Instructions" value={role.instructions} onChange={(e) => set({ instructions: e.target.value })} />
      </Field>
      <div className="grid grid-cols-2 gap-3.5">
        {agents.length > 1 && (
          <Field label="AGENT">
            <Select
              font="sans"
              aria-label="Agent"
              value={role.provider ?? LEADS}
              options={[{ value: LEADS, label: 'The lead’s' }, ...agents.map((p) => ({ value: p.id, label: p.name }))]}
              onChange={(provider) => onChange(withProvider(role, provider === LEADS ? null : provider))}
            />
          </Field>
        )}
        <Field label="FILES">
          <Segmented
            size="halves"
            label="Files"
            value={role.access}
            options={[{ value: 'write', label: 'Writes' }, { value: 'read', label: 'Only reads' }]}
            onChange={(access) => {
              if (access === 'read') {
                setPaths('')
                setFixed(false)
              }
              onChange(withAccess(role, access))
            }}
          />
        </Field>
        <Field label="PLACE">
          <Segmented
            size="halves"
            label="Place"
            value={role.place}
            options={[{ value: 'shared', label: 'Shared' }, { value: 'own', label: 'Own tree' }]}
            onChange={(place) => set({ place })}
          />
        </Field>
        <Field label="MODEL">
          <Select
            font="sans"
            aria-label="Model"
            value={role.model ?? LEADS}
            options={[
              { value: LEADS, label: role.provider ? 'Its default' : 'The lead’s' },
              ...models.map((m) => ({ value: m.value, label: m.version || m.family })),
              ...(listed ? [] : [{ value: role.model!, label: role.model! }]),
            ]}
            onChange={(model) => set({ model: model === LEADS ? null : model })}
          />
        </Field>
        {writes && takesMode(chosen) && (
          <Field label="PERMISSION MODE">
            <Select
              aria-label="Permission mode"
              value={role.mode ?? LEADS}
              options={[
                { value: LEADS, label: 'The lead’s' },
                // A member does not plan: its plan would be one more thing to approve.
                ...modes.list.filter((m) => m.family !== 'plan').map((m) => ({ value: m.id, label: modes === BUILT_IN_MODES ? m.id : m.name, dotColor: permissionMode(m.id)?.dot })),
              ]}
              onChange={(mode) => set({ mode: mode === LEADS ? null : mode })}
            />
          </Field>
        )}
      </div>
      {writes && (
        <Field label="MAY WRITE TO" note={shared ? 'needed' : 'optional'}>
          {shared && (
            <Segmented
              size="halves"
              label="Who says where"
              value={fixed ? 'path' : 'lead'}
              options={[{ value: 'path', label: 'A path' }, { value: 'lead', label: 'The lead says' }]}
              onChange={(who) => {
                setFixed(who === 'path')
                set({ territory: who === 'path' ? territoryOf(paths) : [] })
              }}
            />
          )}
          {shared && !fixed ? (
            <p className="fs-12 leading-[1.5] text-ink-600/88">The lead gives a path with each assignment. Without one the member can’t write.</p>
          ) : (
            territory
          )}
          {shared && !takesMode(chosen) && <p className="fs-12 leading-[1.5] text-ink-600/88">{WHOLE_PATHS}</p>}
        </Field>
      )}
      <div className="flex items-center gap-3.5 border-t border-line/10 pt-[11px]">
        <div className="flex-1">
          <div className="fs-13 font-semibold text-ink-100">May start its own members</div>
          <div className="mt-[3px] fs-12 leading-[1.45] text-ink-900/85">They work under it and count towards the limit.</div>
        </div>
        <SwitchButton size="md" label="May start its own members" on={role.startsMembers} onChange={(startsMembers) => set({ startsMembers })} />
      </div>
    </div>
  )
}
