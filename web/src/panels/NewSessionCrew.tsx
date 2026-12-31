import { useCallback, useEffect, useMemo, useState } from 'react'
import type { CrewRole, CrewTemplate } from '@orbital/shared/crew'
import { api, type CrewStart } from '../lib/api'
import { roleLine } from '../lib/crew'
import { reportError } from '../lib/errors'
import { FieldLabel } from './FieldLabel'

/**
 * The second step of New session with a crew, and the whole of *Make it a
 * crew…* (canvas `Feature - Crew` 86e): who works on it, and the picked
 * crew's roles.
 */

/** A template's id, or the lead proposes a crew itself. */
export type CrewPick = number | 'propose'

/** What stands picked: the user's pick while it is offered, else the first template, the project's own before the global ones. */
export function standingPick(templates: readonly Pick<CrewTemplate, 'id'>[], pick: CrewPick | null): CrewPick {
  if (pick === 'propose' || templates.some((t) => t.id === pick)) return pick!
  return templates[0]?.id ?? 'propose'
}

/** Who of the roles may start members of its own, said under them. */
export function startersLine(roles: readonly Pick<CrewRole, 'name' | 'startsMembers'>[]): string {
  const names = roles.filter((r) => r.startsMembers).map((r) => r.name)
  if (names.length === 0) return 'None of them starts members of its own.'
  if (names.length === roles.length) return 'Each may start its own members. The limit counts them too.'
  const [who, whose] = names.length === 1 ? [names[0], 'its'] : [`${names.slice(0, -1).join(', ')} and ${names.at(-1)}`, 'their']
  return `${who} may start ${whose} own members. The limit counts them too.`
}

export interface CrewChoice {
  /** What the launch carries; null until the templates are read. */
  start: CrewStart | null
  summary: string
  view: CrewStepView
  reset: () => void
}

interface CrewStepView {
  /** Null until they are read. */
  templates: CrewTemplate[] | null
  picked: CrewTemplate | undefined
  proposes: boolean
  pick: (pick: CrewPick) => void
}

/**
 * The step's state. The templates are read while it is `active`, and again
 * when the directory changes. `cwd` null: a session whose device keeps
 * templates of its own, which this one's ids do not name; its lead proposes.
 */
export function useCrewChoice({ active, cwd }: { active: boolean; cwd: string | null }): CrewChoice {
  const dir = cwd?.trim() ?? null
  const [read, setRead] = useState<{ dir: string; templates: CrewTemplate[] } | null>(null)
  const [pick, setPick] = useState<CrewPick | null>(null)

  useEffect(() => {
    if (!active || !dir) return
    let live = true
    const load = async () => {
      // The templates' route takes a whole path; the field may hold one from `~`.
      const path = dir.startsWith('/') ? dir : (await api.directoryState(dir)).path
      return (await api.crewTemplates(path)).templates
    }
    load()
      .then((templates) => {
        if (live) setRead({ dir, templates })
      })
      .catch((err: unknown) => {
        if (!live) return
        setRead({ dir, templates: [] })
        reportError(err, 'Could not read the crew templates')
      })
    return () => {
      live = false
    }
  }, [active, dir])

  const templates = useMemo(() => (dir === null ? [] : read?.dir === dir ? read.templates : null), [dir, read])
  const standing = templates && standingPick(templates, pick)
  const picked = templates?.find((t) => t.id === standing)
  const start = useMemo<CrewStart | null>(
    () => (standing === null ? null : standing === 'propose' ? { propose: true } : { templateId: standing }),
    [standing],
  )
  const reset = useCallback(() => {
    setRead(null)
    setPick(null)
  }, [])
  const summary = !templates
    ? 'Reading the crew templates…'
    : picked
      ? `${picked.name} · ${picked.roles.length} ${picked.roles.length === 1 ? 'role' : 'roles'} · at most ${picked.limit}`
      : 'the lead proposes, you approve'
  return { start, summary, view: { templates, picked, proposes: standing === 'propose', pick: setPick }, reset }
}

/**
 * The grid the step is laid in: who on the left at full height, the roles
 * over whatever the caller adds under them. 86e's columns; the left one
 * narrows in a window too small for both, as the harness step's does.
 */
export const CREW_STEP_GRID =
  'grid h-full min-h-0 grid-cols-[240px_minmax(0,1fr)] grid-rows-[minmax(0,auto)_minmax(150px,1fr)] gap-x-8 gap-y-[18px] min-[1200px]:grid-cols-[300px_minmax(0,1fr)] min-[1400px]:grid-cols-[380px_minmax(0,1fr)]'

function Choice({ name, scope, description, on, onPick }: { name: string; scope?: string; description: string; on: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      onClick={onPick}
      className={`w-full flex-none rounded-[10px] border px-3.5 py-3 text-left ${on ? 'border-accent/70 bg-accent/8' : 'border-line/14 bg-space/40 hover:border-line/26'}`}
    >
      <span className="flex items-center gap-2.5">
        <span className="min-w-0 flex-1 truncate fs-13.5 font-semibold text-ink-100">{name}</span>
        {scope && <span className="max-w-[50%] flex-none truncate font-mono fs-10 text-ink-900/60">{scope}</span>}
      </span>
      {description && <span className="mt-1 block fs-12 leading-[1.45] text-ink-900/85">{description}</span>}
    </button>
  )
}

function RoleLine({ role, leadMode }: { role: CrewRole; leadMode: string }) {
  const writes = role.access === 'write'
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_78px_92px] items-baseline gap-x-3.5 gap-y-1 border-t border-line/8 py-2.5 fs-13 @min-[600px]:grid-cols-[minmax(0,1fr)_78px_92px_236px]">
      <span className="font-semibold text-ink-100 [overflow-wrap:anywhere]">{role.name}</span>
      <span className="font-mono fs-10.5 text-ink-500/85">{writes ? 'writes' : 'only reads'}</span>
      <span className="truncate font-mono fs-10.5 text-ink-500/85">{writes ? (role.mode ?? leadMode) : ''}</span>
      <span className="col-span-3 font-mono fs-10.5 text-ink-900/80 [overflow-wrap:anywhere] @min-[600px]:col-span-1">{roleLine({ ...role, mode: null }, '')}</span>
    </div>
  )
}

/** Two cells of `CREW_STEP_GRID`. `running`: the session is there already, and knows the task. */
export function CrewStep({ view, leadMode, running = false, dim = false }: {
  view: CrewStepView
  /** The mode a role without one of its own works in. */
  leadMode: string
  running?: boolean
  /** An image is held over the dialog. */
  dim?: boolean
}) {
  const { templates, picked, proposes, pick } = view
  const faded = dim ? 'opacity-35' : ''
  return (
    <>
      <div data-content-dim className={`row-span-2 flex min-h-0 flex-col gap-[9px] ${faded}`}>
        <FieldLabel>WHO WORKS ON IT</FieldLabel>
        <div role="radiogroup" aria-label="Who works on it" className="flex min-h-0 flex-1 flex-col gap-[9px] overflow-y-auto [scrollbar-width:thin]">
          <Choice
            name="Let the lead propose"
            description={running ? 'It knows the task already, and asks you with a card.' : 'It reads the task first, then asks you with a card.'}
            on={proposes}
            onPick={() => pick('propose')}
          />
          {templates?.map((t) => (
            <Choice
              key={t.id}
              name={t.name}
              scope={t.scope.kind === 'global' ? 'global' : `project · ${t.scope.name}`}
              description={t.description}
              on={t.id === picked?.id}
              onPick={() => pick(t.id)}
            />
          ))}
        </div>
      </div>
      <div data-content-dim className={`@container min-h-0 overflow-y-auto [scrollbar-width:thin] ${faded}`}>
        {picked && (
          <>
            <FieldLabel>
              ROLES
              <span aria-hidden className="flex-1" />
              <span className="tracking-[0.04em] text-ink-900/55">at most {picked.limit} {picked.limit === 1 ? 'member' : 'members'}</span>
            </FieldLabel>
            <div className="mt-[9px]">
              {picked.roles.map((role) => <RoleLine key={role.id} role={role} leadMode={leadMode} />)}
              <div className="border-t border-line/8 pt-[11px] fs-12.5 leading-[1.5] text-ink-600/88">{startersLine(picked.roles)}</div>
            </div>
          </>
        )}
        {proposes && (
          <p className="rounded-[11px] border border-line/14 bg-space/45 px-[18px] py-4 fs-13 leading-[1.6] text-pretty text-ink-600/90">
            {running
              ? 'The session goes on alone and proposes roles, their rights and how many members at most. Nobody starts before you approve.'
              : 'The session starts alone. When it knows the task, it proposes roles, their rights and how many members at most. Nobody starts before you approve.'}
          </p>
        )}
      </div>
    </>
  )
}
