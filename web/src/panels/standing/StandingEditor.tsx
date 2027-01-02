import { useState } from 'react'
import { EVERY_MIN, type StandingDraft, type Wake } from '@orbital/shared/standing'
import { useShallow } from 'zustand/react/shallow'
import { providerOfDir } from '../../lib/claudeDirs'
import { DAYS } from '../../lib/standing'
import { useClaudeDirModels } from '../../lib/useClaudeDirModels'
import { useOrbital } from '../../store/store'
import { Input, TextArea } from '../../ui/Input'
import { Select } from '../../ui/Select'
import { Stepper } from '../../ui/Stepper'
import { SwitchButton } from '../../ui/Switch'
import { CloseGlyph } from '../../ui/UtilityButton'
import { Field } from '../crew/RoleForm'

const DEFAULT_MODEL = ''
const EVERY = [15, 30, 60, 120, 180, 240, 360, 720]
const KINDS = [
  { value: 'at', label: 'At times of day' },
  { value: 'every', label: 'Every so often' },
  { value: 'always', label: 'All the time' },
  { value: 'manual', label: 'Only by hand' },
] as const
const KIND_START: Record<Wake['kind'], Wake> = {
  at: { kind: 'at', times: ['08:00'], days: [1, 2, 3, 4, 5, 6, 7] },
  every: { kind: 'every', minutes: 60 },
  always: { kind: 'always' },
  manual: { kind: 'manual' },
}
const ROUND = [15, 30, 60, 120, 180, 240, 480, 720]

const minutesLabel = (n: number): string => (n < 60 ? `${n} minutes` : n % 60 ? `${Math.floor(n / 60)} h ${n % 60} min` : n === 60 ? '1 hour' : `${n / 60} hours`)
/** The usual choices, and the one it has when somebody said another in words. */
const choices = (usual: readonly number[], own: number) =>
  [...new Set([...usual, own])].sort((a, b) => a - b).map((value) => ({ value, label: minutesLabel(value) }))

const split = (text: string): string[] => text.split(/[,\s]+/).filter(Boolean)

/** A list typed as text: a separator being written must not lose its place. */
function ListInput({ label, value, placeholder, onChange }: { label: string; value: string[]; placeholder: string; onChange: (value: string[]) => void }) {
  const [text, setText] = useState(value.join(', '))
  return (
    <Input
      font="mono" size="sm" aria-label={label} value={text} placeholder={placeholder}
      onChange={(e) => {
        setText(e.target.value)
        onChange(split(e.target.value))
      }}
    />
  )
}

function WakeRow({ wake, onChange, onRemove }: { wake: Wake; onChange: (wake: Wake) => void; onRemove: (() => void) | null }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <Select font="sans" aria-label="What wakes it" className="flex-1" value={wake.kind} options={KINDS} onChange={(kind) => onChange(KIND_START[kind])} />
        {onRemove && (
          <button type="button" aria-label="Remove this waking" onClick={onRemove} className="grid size-6 flex-none place-items-center rounded-md text-ink-900/60 hover:bg-line/10 hover:text-ink-100">
            <CloseGlyph />
          </button>
        )}
      </div>
      {wake.kind === 'every' && (
        <Select font="sans" aria-label="How often" value={wake.minutes} options={choices(EVERY.filter((n) => n >= EVERY_MIN), wake.minutes)} onChange={(minutes) => onChange({ kind: 'every', minutes })} />
      )}
      {wake.kind === 'at' && (
        <>
          <ListInput label="Times of day" value={wake.times} placeholder="08:00, 14:00" onChange={(times) => onChange({ ...wake, times })} />
          <div role="group" aria-label="Days" className="flex flex-wrap gap-1">
            {DAYS.map((name, i) => {
              const day = i + 1
              const on = wake.days.includes(day)
              return (
                <button
                  key={name} type="button" aria-pressed={on} aria-label={name}
                  onClick={() => onChange({ ...wake, days: on ? wake.days.filter((d) => d !== day) : [...wake.days, day].sort() })}
                  className={`min-h-7 flex-1 rounded-md border px-1 fs-12 ${on ? 'border-line/30 bg-line/14 font-semibold text-ink-100' : 'border-line/14 text-ink-900/70 hover:bg-line/8'}`}
                >
                  {name.slice(0, 2)}
                </button>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}

/** Everything the user decides about a standing agent, on its card and in its panel. */
export function StandingEditor({ draft, onChange }: { draft: StandingDraft; onChange: (draft: StandingDraft) => void }) {
  const set = (change: Partial<StandingDraft>) => onChange({ ...draft, ...change })
  const dirs = useOrbital(useShallow((s) => s.claudeDirs))
  // A round runs on Claude Code alone so far.
  const profiles = dirs.filter((d) => d.id === draft.claudeDirId || providerOfDir(d) === 'claude')
  const models = useClaudeDirModels(draft.claudeDirId, true)
  const listed = draft.model === null || models.some((m) => m.value === draft.model)
  const setWake = (i: number, wake: Wake) => set({ wakes: draft.wakes.map((w, at) => (at === i ? wake : w)) })

  return (
    <div className="flex min-w-0 flex-col gap-3.5">
      <Field label="NAME"><Input size="sm" aria-label="Name" value={draft.name} onChange={(e) => set({ name: e.target.value })} /></Field>
      <Field label="WHAT IT DOES">
        <TextArea size="sm" rows={6} aria-label="What it does" value={draft.mission} onChange={(e) => set({ mission: e.target.value })} />
      </Field>
      <Field label="WORKS IN"><Input font="mono" size="sm" aria-label="Works in" value={draft.cwd} onChange={(e) => set({ cwd: e.target.value })} /></Field>
      <Field label="WAKES">
        {draft.wakes.map((wake, i) => (
          <WakeRow
            key={`${i}-${wake.kind}`} wake={wake} onChange={(next) => setWake(i, next)}
            onRemove={draft.wakes.length > 1 ? () => set({ wakes: draft.wakes.filter((_, at) => at !== i) }) : null}
          />
        ))}
        {draft.wakes.length < 5 && (
          <button type="button" className="self-start fs-12 text-sky" onClick={() => set({ wakes: [...draft.wakes, KIND_START.at] })}>+ Another time</button>
        )}
      </Field>
      <Field label="ONLY BETWEEN">
        <div className="flex items-center gap-3">
          <SwitchButton size="md" label="Only between" on={draft.hours !== null} onChange={(on) => set({ hours: on ? { from: '22:00', to: '07:00' } : null })} />
          {draft.hours ? (
            <>
              <Input font="mono" size="sm" aria-label="From" value={draft.hours.from} onChange={(e) => set({ hours: { ...draft.hours!, from: e.target.value } })} />
              <span className="fs-12 text-ink-600/88">to</span>
              <Input font="mono" size="sm" aria-label="To" value={draft.hours.to} onChange={(e) => set({ hours: { ...draft.hours!, to: e.target.value } })} />
            </>
          ) : <span className="fs-12.5 text-ink-600/88">It may work at any hour.</span>}
        </div>
      </Field>
      <Field label="MAY USE" note="connected services">
        <ListInput label="May use" value={draft.may} placeholder="mcp__server__tool" onChange={(may) => set({ may })} />
      </Field>
      <div className="grid grid-cols-2 gap-3.5">
        {/* Both narrow fields: a stepper's box is as high as a select's. */}
        <Field label="LEAVES YOU">
          <Select
            font="sans" aria-label="Leaves you" value={draft.reserve}
            options={[...new Set([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, draft.reserve])].sort((a, b) => a - b).map((value) => ({ value, label: `${value} % of the limit` }))}
            onChange={(reserve) => set({ reserve })}
          />
        </Field>
        <Field label="STOPS AT"><Stepper label="Results waiting for you" unit="waiting" value={draft.mostWaiting} min={1} max={100} onChange={(mostWaiting) => set({ mostWaiting })} /></Field>
        <Field label="A ROUND TAKES">
          <Select font="sans" aria-label="A round takes" value={draft.roundMinutes} options={choices(ROUND, draft.roundMinutes).map((o) => ({ ...o, label: `at most ${o.label}` }))} onChange={(roundMinutes) => set({ roundMinutes })} />
        </Field>
        <Field label="MODEL">
          <Select
            font="sans" aria-label="Model" value={draft.model ?? DEFAULT_MODEL}
            options={[
              { value: DEFAULT_MODEL, label: 'The default one' },
              ...models.map((m) => ({ value: m.value, label: m.version || m.family })),
              ...(listed ? [] : [{ value: draft.model!, label: draft.model! }]),
            ]}
            onChange={(model) => set({ model: model === DEFAULT_MODEL ? null : model })}
          />
        </Field>
        {profiles.length > 1 && (
          <Field label="PROFILE">
            <Select font="sans" aria-label="Profile" value={draft.claudeDirId} options={profiles.map((d) => ({ value: d.id, label: d.name }))} onChange={(claudeDirId) => set({ claudeDirId, model: null })} />
          </Field>
        )}
      </div>
      <div className="flex items-center gap-3.5 border-t border-line/10 pt-[11px]">
        <div className="flex-1">
          <div className="fs-13 font-semibold text-ink-100">Tells you about a result</div>
          <div className="mt-[3px] fs-12 leading-[1.45] text-ink-900/85">A notification for each. A round with nothing new never sends one.</div>
        </div>
        <SwitchButton size="md" label="Tells you about a result" on={draft.notify} onChange={(notify) => set({ notify })} />
      </div>
    </div>
  )
}
