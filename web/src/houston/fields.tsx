import { useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { DEFAULT_PROVIDER, type ApiProvider } from '@orbital/shared/providers'
import { usualIn, type HoustonMachine, type HoustonStart, type HoustonStep, type HoustonTarget } from '@orbital/shared/houston'
import { api } from '../lib/api'
import type { DirectoryRow } from '../lib/directorySearch'
import { homePath } from '../lib/format'
import { modelByAnyId, modelChipLabel } from '../lib/models'
import { providerById, providerCatalog, providerModes, sessionCatalog, sessionProvider } from '../lib/providers'
import { tagColor, type HarnessTemplate, type OrbitalModel } from '../lib/types'
import { useClaudeDirModels } from '../lib/useClaudeDirModels'
import { recentDirectories } from '../lib/worktree'
import { useOrbital } from '../store/store'
import { useProviders, useSessionProvider } from '../store/useProviders'
import { Chip } from '../ui/Chip'
import { TextArea } from '../ui/Input'
import { Select, type SelectOption } from '../ui/Select'
import { isOptional, missingInputs } from '../panels/harness/templates'
import { Field, useTouch } from './parts'
import { houstonPlatform, type HoustonDevice } from './platform'
import { changeStep } from './store'
import { pickable, stateWords, targetOf } from './targets'
import { sessionName, type Names } from './words'

/**
 * The values of a step that waits, each a field to change by hand (`Feature -
 * Houston` 88e, 88g): alone as its own form, or opened inside a list. What
 * is changed here is what the click runs; nothing is asked again.
 */

type StartStep = HoustonStart & Pick<HoustonStep, 'id' | 'tagFrom'>

/** One value of the step. The step's kind never changes, so the spread keeps its shape. */
const patch = (id: string, change: object) => changeStep(id, (step) => ({ ...step, ...change }))

const useVariant = () => (useTouch() ? 'answer-touch' : 'answer')

/** The path of a folder's option; a device and a path together, since two devices can hold the same path. */
const folderKey = (cwd: string, machine?: HoustonMachine) => `${machine?.id ?? ''}\n${cwd}`

type Folder = { row: DirectoryRow; device: HoustonDevice }

/** The folders sessions ran in, on every device that is up. A device that does not answer has none. */
function useFolders(): Folder[] {
  const [folders, setFolders] = useState<Folder[]>([])
  useEffect(() => {
    let live = true
    const devices = houstonPlatform().devices()
    const read: Folder[][] = devices.map(() => [])
    devices.forEach((device, i) => {
      api.listProjects(device.machine?.id).then(
        (rows) => {
          if (!live) return
          read[i] = recentDirectories(rows).map((row) => ({ row, device }))
          setFolders(read.flat())
        },
        () => {},
      )
    })
    return () => {
      live = false
    }
  }, [])
  return folders
}

/** What New session would open this folder on, for everything the command did not say (`usualIn`, as the Mac reads it). */
function usualHere(row: DirectoryRow, step: StartStep, remembersModel: boolean, providers: readonly ApiProvider[]): Partial<HoustonStart> {
  const named = step.modelSaid || step.providerSaid || step.modeSaid ? (step.provider ?? DEFAULT_PROVIDER) : undefined
  const usual = usualIn(row, {
    ready: (id) => providerById(id, providers)?.status === 'ready',
    neverAsks: (id, mode) => providerModes(id, providerById(id, providers))?.list.find((m) => m.id === mode)?.neverAsks === true,
    remembersModel,
  }, named)
  return {
    provider: usual.provider,
    ...(step.modelSaid ? {} : { model: usual.model, effort: usual.effort ?? undefined }),
    ...(step.modeSaid ? {} : { permissionMode: usual.permissionMode }),
  }
}

function useModels(step: StartStep): OrbitalModel[] {
  const machine = step.machine?.id
  const provider = step.provider ?? DEFAULT_PROVIDER
  const claudes = useClaudeDirModels(null, provider === DEFAULT_PROVIDER, machine)
  const providers = useProviders(machine, true)
  return provider === DEFAULT_PROVIDER ? claudes : (providerCatalog(providerById(provider, providers)) ?? [])
}

/** `null` until read, and where there is nothing to offer: the switch off, a phone without the right. */
function useTemplates(cwd: string, machine: string | undefined): HarnessTemplate[] | null {
  const [read, setRead] = useState<{ key: string; templates: HarnessTemplate[] } | null>(null)
  const key = `${machine ?? ''}\n${cwd}`
  useEffect(() => {
    let live = true
    api.listHarnessTemplatesForLaunch(cwd, machine).then(
      (answer) => live && setRead({ key: `${machine ?? ''}\n${cwd}`, templates: answer.templates }),
      () => {},
    )
    return () => {
      live = false
    }
  }, [cwd, machine])
  return read?.key === key ? read.templates : null
}

const NO_HARNESS = 0

/** The form of a new session (88e 5). `onReady` is told whether it can start: a harness may want inputs. */
export function StartFields({ step, names, onReady }: { step: StartStep; names: Names; onReady?: (ready: boolean) => void }) {
  const touch = useTouch()
  const variant = useVariant()
  const folders = useFolders()
  const models = useModels(step)
  const templates = useTemplates(step.cwd, step.machine?.id)
  const known = useOrbital(useShallow((s) => ({ providers: s.providers, machineProviders: s.machineProviders })))
  const rememberModel = useOrbital((s) => s.settings.remember_model_per_project !== 'false')

  const here = houstonPlatform().devices()[0]
  const folderOptions = useMemo(() => {
    const options = folders.map(({ row, device }): SelectOption<string> => ({
      value: folderKey(row.cwd, device.machine), label: homePath(row.cwd), sub: device.label,
    }))
    const now = folderKey(step.cwd, step.machine)
    if (!options.some((o) => o.value === now)) {
      options.unshift({ value: now, label: homePath(step.cwd), sub: step.machine?.name ?? here?.label })
    }
    return options
  }, [folders, step.cwd, step.machine, here?.label])

  const pickFolder = (value: string) => {
    const folder = folders.find((f) => folderKey(f.row.cwd, f.device.machine) === value)
    if (!folder) return
    const own = templates?.find((t) => t.id === step.harness?.templateId)
    patch(step.id, {
      cwd: folder.row.cwd,
      machine: folder.device.machine,
      ...usualHere(folder.row, step, rememberModel, (folder.device.machine && known.machineProviders[folder.device.machine.id]) || known.providers),
      // A project's own template stays with its project, and another device has its own.
      ...(own?.scope.kind === 'project' || folder.device.machine?.id !== step.machine?.id ? { harness: null } : {}),
    })
  }

  const row = modelByAnyId(step.model, models)
  const modelOptions = models.map((m): SelectOption<string> => ({
    value: m.value,
    label: modelChipLabel(m),
    ...(m === row && !step.modelSaid ? { sub: 'last used here' } : {}),
  }))
  if (!row) modelOptions.unshift({ value: step.model ?? '', label: step.model ? names.model(step.model) : 'The usual one' })

  const template = templates?.find((t) => t.id === step.harness?.templateId)
  const missing = template && step.harness ? missingInputs(template, step.harness.inputs).length : 0
  useEffect(() => onReady?.(missing === 0), [missing, onReady])

  const harnessOptions: SelectOption<number>[] = [
    { value: NO_HARNESS, label: touch ? 'No harness' : 'None' },
    ...(templates ?? []).filter((t) => !t.draft).map((t) => ({ value: t.id, label: t.name })),
  ]
  if (step.harness && !harnessOptions.some((o) => o.value === step.harness!.templateId)) {
    harnessOptions.push({ value: step.harness.templateId, label: step.harness.name })
  }
  const showsHarness = harnessOptions.length > 1

  const modelField = (
    <Select
      variant={variant} font="sans" aria-label="Model" className="w-full"
      options={modelOptions} value={row?.value ?? step.model ?? ''}
      // Its effort was the other model's.
      onChange={(model) => patch(step.id, { model: model || null, modelSaid: true, effort: undefined })}
    />
  )
  const harnessField = (
    <Select
      variant={variant} font="sans" aria-label="Harness" className="w-full"
      options={harnessOptions} value={step.harness?.templateId ?? NO_HARNESS}
      onChange={(id) => {
        const picked = templates?.find((t) => t.id === id)
        patch(step.id, { harness: picked ? { templateId: picked.id, name: picked.name, inputs: {} } : null })
      }}
    />
  )

  return (
    <>
      <Field label="Folder">
        <Select
          variant={variant} font="mono" aria-label="Folder" className="w-full"
          options={folderOptions} value={folderKey(step.cwd, step.machine)} onChange={pickFolder}
        />
      </Field>
      {!showsHarness ? (
        <Field label="Model">{modelField}</Field>
      ) : touch ? (
        <div className="grid grid-cols-2 gap-2.5">
          <Field label="Model">{modelField}</Field>
          <Field label="Harness">{harnessField}</Field>
        </div>
      ) : (
        <Field label="Model" name="Model and harness">
          <div className="grid grid-cols-[minmax(0,1fr)_62px_minmax(0,.8fr)] items-center gap-2.5">
            {modelField}
            <span className="font-mono fs-10 uppercase tracking-[0.14em] text-ink-900/85">Harness</span>
            {harnessField}
          </div>
        </Field>
      )}
      {template && step.harness && (
        <HarnessInputs
          template={template} values={step.harness.inputs}
          onChange={(inputs) => patch(step.id, { harness: { ...step.harness, inputs } })}
        />
      )}
      <Field label="Tags">
        <TagChips step={step} names={names} />
      </Field>
      <Field label={touch ? 'First prompt' : 'Prompt'}>
        <TextArea
          size={touch ? 'answer-touch' : 'answer'} rows={2} aria-label="First prompt" value={step.prompt}
          className={`${GROWS} ${TWO_LINES}`}
          placeholder="Nothing yet. The session opens and waits for you."
          onChange={(e) => patch(step.id, { prompt: e.target.value })}
        />
      </Field>
    </>
  )
}

/** A text grows with what is in it to six lines, then scrolls (88g 6). */
const GROWS = '[field-sizing:content] max-h-[calc(9em+22px)]'
/** With `field-sizing` the text alone sets the height: what an empty or a short one still takes (88e). */
const TWO_LINES = 'min-h-[calc(3em+20px)]'
const THREE_LINES = 'min-h-[calc(4.5em+20px)]'

function HarnessInputs({ template, values, onChange }: {
  template: HarnessTemplate
  values: Record<string, string>
  onChange: (inputs: Record<string, string>) => void
}) {
  const touch = useTouch()
  const shown = template.inputs.filter((input) => !isOptional(input) || values[input.key])
  if (shown.length === 0) return null
  return (
    <Field label="Inputs">
      <div className="flex flex-col gap-1.5">
        {shown.map((input) => (
          <TextArea
            key={input.key} size={touch ? 'answer-touch' : 'answer'} rows={1} aria-label={input.label}
            className={GROWS}
            placeholder={input.label} value={values[input.key] ?? ''}
            onChange={(e) => onChange({ ...values, [input.key]: e.target.value })}
          />
        ))}
      </div>
    </Field>
  )
}

/**
 * A session wears one tag, so picking one takes the other off, and a second
 * press takes it off for good. The phone shows the worn one and unfolds the
 * rest (88g).
 */
function TagChips({ step, names }: { step: Extract<HoustonStep, { op: 'start_session' | 'tag_session' }>; names: Names }) {
  const touch = useTouch()
  const tags = useOrbital((s) => s.tags)
  const [unfolded, setUnfolded] = useState(false)
  const made = step.tagFrom === undefined ? null : names.tagMade(step.tagFrom)
  const size = touch ? 'touch' : 'field'
  const shown = touch && !unfolded ? tags.filter((t) => t.id === step.tagId) : tags
  return (
    <div className={`flex flex-wrap items-center ${touch ? 'gap-2' : 'min-h-[34px] gap-1.5'}`}>
      {made !== null && <Chip label={made} dot active size={size} onClick={() => patch(step.id, { tagFrom: undefined })} />}
      {shown.map((tag) => {
        const on = made === null && tag.id === step.tagId
        return (
          <Chip
            key={tag.id} label={tag.name} hue={tag.hue} active={on} activeTint="neutral" size={size}
            onClick={() => patch(step.id, { tagId: on ? null : tag.id, tagFrom: undefined })}
          />
        )
      })}
      {touch && !unfolded && tags.length > shown.length && <Chip label="＋ Add" muted size={size} onClick={() => setUnfolded(true)} />}
      {!touch && tags.length === 0 && made === null && <span className="fs-12.5 text-ink-900/85">No tags yet</span>}
    </div>
  )
}

/** The session a step is for, with where it runs and what it is doing (88e 6). */
function SessionField({ step, target, label, names }: { step: HoustonStep; target: HoustonTarget; label: string; names: Names }) {
  const variant = useVariant()
  const sessions = useOrbital((s) => s.sessions)
  const tags = useOrbital((s) => s.tags)
  const now = Date.now()
  if ('startedBy' in target) {
    return (
      <Field label={label}>
        <Select variant={variant} font="sans" aria-label={label} className="w-full" disabled options={[{ value: '', label: sessionName(target, names) }]} value="" onChange={() => {}} />
      </Field>
    )
  }
  // A checklist belongs to its device, and a model to its provider.
  const from = sessions[target.id]
  const listed = pickable(sessions).filter((s) =>
    (step.op !== 'attach_harness' || s.machine?.id === target.machine?.id)
    && (step.op !== 'set_model' || !from || sessionProvider(s) === sessionProvider(from)))
  const current = from
  const rows = current && !listed.includes(current) ? [current, ...listed] : listed
  const several = houstonPlatform().devices().length > 1
  const options = rows.map((s): SelectOption<string> => {
    const hue = tags.find((t) => t.id === s.tagIds[0])?.hue
    return {
      value: s.id,
      label: s.title || homePath(s.cwd),
      sub: [several ? (s.machine?.name ?? houstonPlatform().devices()[0]?.label) : null, stateWords(s, now)].filter(Boolean).join(' · '),
      ...(hue !== undefined ? { dotColor: tagColor(hue) } : {}),
    }
  })
  if (!current) options.unshift({ value: target.id, label: sessionName(target, names), sub: target.machine?.name })
  return (
    <Field label={label}>
      <Select
        variant={variant} font="sans" aria-label={label} className="w-full"
        options={options} value={target.id}
        onChange={(id) => patch(step.id, { session: targetOf(sessions[id]) })}
      />
    </Field>
  )
}

function TextField({ id, label, value, prop, rows = 1 }: { id: string; label: string; value: string; prop: 'text' | 'title' | 'name'; rows?: number }) {
  const touch = useTouch()
  return (
    <Field label={label}>
      <TextArea
        size={touch ? 'answer-touch' : 'answer'} rows={rows} aria-label={label} value={value}
        className={rows === 1 ? GROWS : `${GROWS} ${touch ? TWO_LINES : THREE_LINES}`}
        // A name is one line; ⏎ in it does nothing.
        onKeyDown={prop === 'text' ? undefined : (e) => e.key === 'Enter' && e.preventDefault()}
        onChange={(e) => patch(id, { [prop]: e.target.value })}
      />
    </Field>
  )
}

function ModelField({ step }: { step: Extract<HoustonStep, { op: 'set_model' }> }) {
  const variant = useVariant()
  const session = useOrbital((s) => ('id' in step.session ? s.sessions[step.session.id] : undefined))
  const provider = useSessionProvider(session)
  const claudes = useClaudeDirModels(session?.claudeDirId ?? null, true, session?.machine?.id)
  const own = session ? sessionCatalog(session, provider, claudes) : claudes
  const row = modelByAnyId(step.model, own)
  const options = own.map((m): SelectOption<string> => ({ value: m.value, label: modelChipLabel(m) }))
  if (!row) options.unshift({ value: step.model, label: step.model })
  return (
    <Field label="Model">
      <Select
        variant={variant} font="sans" aria-label="Model" className="w-full"
        options={options} value={row?.value ?? step.model} onChange={(model) => patch(step.id, { model })}
      />
    </Field>
  )
}

/** Whether a step has anything to change by hand. */
export const hasValues = (step: HoustonStep) => step.op !== 'delete_tag' && step.op !== 'open_view'

/** Whether what is filled in can run; a harness' own inputs are `StartFields`' to say. */
export function filledIn(step: HoustonStep): boolean {
  if (step.op === 'send_message') return step.text.trim() !== ''
  if (step.op === 'rename_session') return step.title.trim() !== ''
  if (step.op === 'create_tag') return step.name.trim() !== ''
  return true
}

/** Every value of a step, whatever it does. */
export function StepFields({ step, names, onReady }: { step: HoustonStep; names: Names; onReady?: (ready: boolean) => void }) {
  if (step.op === 'start_session') return <StartFields step={step} names={names} onReady={onReady} />
  if (step.op === 'create_tag') return <TextField id={step.id} label="Name" prop="name" value={step.name} />
  if (!('session' in step)) return null
  return (
    <>
      <SessionField step={step} target={step.session} names={names} label={step.op === 'send_message' ? 'To' : 'Session'} />
      {step.op === 'send_message' && <TextField id={step.id} label="Text" prop="text" value={step.text} rows={3} />}
      {step.op === 'rename_session' && <TextField id={step.id} label="Name" prop="title" value={step.title} />}
      {step.op === 'set_model' && <ModelField step={step} />}
      {step.op === 'tag_session' && (
        <Field label="Tags">
          <TagChips step={step} names={names} />
        </Field>
      )}
    </>
  )
}
