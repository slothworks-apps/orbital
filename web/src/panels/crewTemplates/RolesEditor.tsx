import { useState } from 'react'
import { CREW_ROLES_MAX, type CrewRole } from '@orbital/shared/crew'
import { markedMode } from '../../lib/crew'
import { newRole } from '../../store/crew'
import { ModeDot } from '../../ui/ModeDot'
import { RoleForm } from '../crew/RoleForm'
import { FieldLabel } from '../FieldLabel'
import { AgentFileDialog } from './AgentFileDialog'
import { roleFromAgent } from './logic'

const ADD = 'px-[11px] text-left fs-12.5 text-sky hover:brightness-110'

/** The roles of a template or of a crew that runs, and the picked one's form beside them (86f). */
export function RolesEditor({ roles, onChange, cwd, machine, leadMode = 'acceptEdits' }: {
  roles: readonly CrewRole[]
  onChange: (roles: CrewRole[]) => void
  /** The project whose agent files are offered beside the user's own. */
  cwd?: string
  /** The device the crew runs on; this one when left out. Its agent files cannot be read from here. */
  machine?: string
  /** The mode of the lead, which a template has none of. */
  leadMode?: string
}) {
  const [openId, setOpenId] = useState(roles[0]?.id)
  const [fromFile, setFromFile] = useState(false)
  const role = roles.find((r) => r.id === openId) ?? roles[0]
  const add = (added: CrewRole) => {
    onChange([...roles, added])
    setOpenId(added.id)
  }
  const remove = (id: string) => {
    const at = roles.findIndex((r) => r.id === id)
    const left = roles.filter((r) => r.id !== id)
    onChange(left)
    setOpenId(left[Math.min(at, left.length - 1)]?.id)
  }

  return (
    <>
      <div className="flex min-w-0 gap-5">
        <div className="flex w-[178px] flex-none flex-col gap-[7px]">
          <FieldLabel>ROLES</FieldLabel>
          {roles.map((r) => (
            <button
              key={r.id}
              type="button"
              aria-pressed={r.id === role?.id}
              onClick={() => setOpenId(r.id)}
              className={`flex items-center gap-[9px] rounded-[9px] border px-[11px] py-[9px] text-left ${r.id === role?.id ? 'border-accent/70 bg-accent/8' : 'border-line/14 bg-space/40 hover:border-line/26'}`}
            >
              <span className="w-2 flex-none">{markedMode(r, leadMode) && <ModeDot mode={markedMode(r, leadMode)!} size={8} />}</span>
              <span className="min-w-0 flex-1 truncate fs-13 font-semibold text-ink-100">{r.name || 'New role'}</span>
              <span className="flex-none font-mono fs-10 text-ink-900/60">{r.access === 'write' ? 'writes' : 'reads'}</span>
            </button>
          ))}
          {roles.length < CREW_ROLES_MAX && (
            <>
              <button type="button" className={`${ADD} py-[9px]`} onClick={() => add(newRole(''))}>+ Add role</button>
              {machine === undefined && <button type="button" className={ADD} onClick={() => setFromFile(true)}>+ From an agent file…</button>}
            </>
          )}
        </div>
        {role && (
          <div className="flex min-w-0 flex-1 flex-col gap-3.5 border-l border-line/10 pl-5">
            {/* Keyed: the form keeps the paths as they are typed, which are one role's. */}
            <RoleForm key={role.id} role={role} machine={machine} onChange={(next) => onChange(roles.map((r) => (r.id === next.id ? next : r)))} />
            {/* A crew without a role cannot be saved, so the last one is only edited. */}
            {roles.length > 1 && (
              <button type="button" onClick={() => remove(role.id)} className="self-start fs-12.5 text-ink-900/80 hover:text-ink-100">Remove role</button>
            )}
          </div>
        )}
      </div>
      <AgentFileDialog
        open={fromFile}
        cwd={cwd}
        onClose={() => setFromFile(false)}
        onPick={(agent) => {
          setFromFile(false)
          const copy = roleFromAgent(agent, roles)
          // The nameless role a new template opens with is replaced, not left behind to be named.
          const blank = roles.length === 1 && !roles[0].name.trim() && !roles[0].instructions.trim()
          if (!blank) return add(copy)
          onChange([copy])
          setOpenId(copy.id)
        }}
      />
    </>
  )
}
