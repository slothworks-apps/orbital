import { useEffect, useRef, useState } from 'react'
import type { CrewTemplate, CrewTemplateBody } from '@orbital/shared/crew'
import { api } from '../../lib/api'
import { reportError } from '../../lib/errors'
import { providerRefusalIn } from '../../lib/providerRefusal'
import { useOrbital } from '../../store/store'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { useEscapeLayer } from '../../ui/escapeLayer'
import { MenuButton } from '../../ui/Menu'
import { projectOfCwd } from '../harnessTemplates/logic'
import { CrewTemplateEditor, type ProjectChoice } from './CrewTemplateEditor'
import { draftProblem, emptyDraft, freeName, groupTemplates, toDraft, type CrewDraft } from './logic'
import { TemplateSaver } from './templateSaver'

/** Orbital's own two; what is added is a copy the user may edit and delete. */
function ExampleCard({ example, busy, onAdd }: { example: CrewTemplateBody; busy: boolean; onAdd: () => void }) {
  return (
    <div className="flex flex-1 flex-col gap-[7px] rounded-[11px] border border-line/16 bg-space/45 px-[18px] py-4">
      <div className="fs-14.5 font-semibold text-ink-100">{example.name}</div>
      <div className="fs-12.5 leading-[1.5] text-pretty text-ink-600/90">{example.description}</div>
      <div className="font-mono fs-10.5 leading-[1.6] text-ink-900/80">
        {example.roles.map((r) => r.name).join(' · ')}
        <br />
        at most {example.limit}{example.roles.every((r) => r.access === 'read') ? ', all only read' : ''}
      </div>
      <Button variant="outline" size="answer" className="mt-1.5 self-start" aria-label={`Add ${example.name}`} disabled={busy} onClick={onAdd}>Add</Button>
    </div>
  )
}

function TemplateRow({ template, onEdit, onDuplicate, onDelete }: { template: CrewTemplate; onEdit: () => void; onDuplicate: () => void; onDelete: () => void }) {
  return (
    <div className="flex items-center gap-[18px] border-t border-line/8 px-[18px] py-[15px]">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2.5 fs-14 font-semibold text-ink-100">
          <span className="truncate">{template.name}</span>
          <span className="flex-none rounded border border-line/20 px-[7px] py-px font-mono fs-9.5 font-normal text-ink-500/80">{template.scope.kind}</span>
        </div>
        {template.description && <div className="mt-1 fs-12.5 text-ink-600/85">{template.description}</div>}
        <div className="mt-[5px] font-mono fs-10.5 text-ink-900/75">{template.roles.map((r) => r.name).join(', ')} · at most {template.limit}</div>
      </div>
      <div className="flex flex-none items-center gap-[18px]">
        <Button variant="outline" size="answer" aria-label={`Edit ${template.name}`} onClick={onEdit}>Edit</Button>
        <MenuButton
          aria-label={`${template.name} actions`}
          entries={[
            { key: 'duplicate', label: 'Duplicate', onSelect: onDuplicate },
            { key: 'delete', label: 'Delete…', onSelect: onDelete },
          ]}
          renderTrigger={(props) => <Button {...props} variant="outline" size="answer" aria-label={`More for ${template.name}`}>⋯</Button>}
        />
      </div>
    </div>
  )
}

interface Editing {
  saver: TemplateSaver
  draft: CrewDraft
  /** Bumped with each template opened, so no field keeps another one's text. */
  opened: number
}

type Saving = { state: 'idle' | 'saved' } | { state: 'failed'; message: string }

/** Settings → Crew templates (`Feature - Crew` 86f): the list, the empty state with the examples, and the editor. */
export function CrewTemplatesSection() {
  const cameFrom = useOrbital((s) => (s.ui.selectedId ? s.sessions[s.ui.selectedId]?.cwd : undefined))
  const [templates, setTemplates] = useState<CrewTemplate[] | null>(null)
  const [examples, setExamples] = useState<CrewTemplateBody[]>([])
  const [projects, setProjects] = useState<ProjectChoice[]>([])
  const [editing, setEditing] = useState<Editing | null>(null)
  const [saving, setSaving] = useState<Saving>({ state: 'idle' })
  const [leaving, setLeaving] = useState(false)
  const [deleting, setDeleting] = useState<CrewTemplate | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    api
      .crewTemplates()
      .then((answer) => {
        if (!live) return
        setTemplates(answer.templates)
        setExamples(answer.examples)
      })
      .catch((err: unknown) => reportError(err, 'Could not read the crew templates'))
    api
      .listHarnessProjects()
      .then((answer) => {
        if (live) setProjects(answer.projects)
      })
      .catch((err: unknown) => reportError(err, 'Could not read the projects'))
    return () => {
      live = false
    }
  }, [])

  // Settings closed or another section picked: what was typed last is written, not dropped.
  const saver = useRef<TemplateSaver | null>(null)
  useEffect(() => () => void saver.current?.flush(), [])

  const seat = (template: CrewTemplate) => setTemplates((list) => [...(list ?? []).filter((t) => t.id !== template.id), template])

  function open(template: CrewTemplate | null) {
    const draft = template ? toDraft(template) : emptyDraft()
    const mine: TemplateSaver = new TemplateSaver(template?.id ?? null, draft, {
      create: (d) => api.createCrewTemplate(d),
      update: (id, d) => api.updateCrewTemplate(id, d),
      onSaved: (saved) => {
        seat(saved)
        setSaving({ state: 'saved' })
      },
      onFailed: (err) => setSaving({ state: 'failed', message: (err instanceof Error && providerRefusalIn(err.message)) || 'The template could not be saved.' }),
    })
    saver.current = mine
    setSaving({ state: template ? 'saved' : 'idle' })
    setEditing((was) => ({ saver: mine, draft, opened: (was?.opened ?? 0) + 1 }))
  }

  function leave() {
    saver.current = null
    setLeaving(false)
    setEditing(null)
  }

  async function back() {
    if (!editing) return
    await editing.saver.flush()
    if (editing.saver.dirty) setLeaving(true)
    else leave()
  }
  useEscapeLayer(editing !== null, () => void back())

  async function add(body: CrewTemplateBody, scope: CrewTemplate['scope'], failed: string) {
    setBusy(true)
    try {
      seat(await api.createCrewTemplate({ ...body, scope }))
    } catch (err) {
      reportError(err, failed)
    } finally {
      setBusy(false)
    }
  }

  function duplicate(template: CrewTemplate) {
    const name = freeName(`${template.name} copy`, (templates ?? []).map((t) => t.name))
    void add({ ...toDraft(template), name }, template.scope, 'Could not duplicate the template')
  }

  async function remove(template: CrewTemplate) {
    setDeleting(null)
    try {
      await api.deleteCrewTemplate(template.id)
      setTemplates((list) => list?.filter((t) => t.id !== template.id) ?? null)
    } catch (err) {
      reportError(err, 'Could not delete the template')
    }
  }

  if (editing) {
    const said =
      saving.state === 'failed' ? 'not saved' : editing.saver.dirty ? (draftProblem(editing.draft) ?? 'saving…') : saving.state === 'saved' ? 'saved' : null
    const here = cameFrom ? projectOfCwd(cameFrom, projects) : null
    return (
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-[30px] pt-5 pb-6">
        <div className="flex items-center gap-3">
          <button type="button" onClick={() => void back()} className="font-mono fs-11 text-sky hover:brightness-110">‹ Crew templates</button>
          <span className="flex-1" />
          {said && <span role="status" className="font-mono fs-10.5 text-ink-900/60">{said}</span>}
        </div>
        {saving.state === 'failed' && <p data-selectable className="fs-12.5 leading-[1.5] text-warning">{saving.message}</p>}
        <CrewTemplateEditor
          key={editing.opened}
          draft={editing.draft}
          projects={projects}
          startProject={projects.find((p) => p.root === here?.root)}
          onChange={(draft) => {
            editing.saver.change(draft)
            setEditing({ ...editing, draft })
            if (saving.state === 'failed') setSaving({ state: 'idle' })
          }}
        />
        <Dialog
          open={leaving}
          size="sm"
          eyebrow="CREW TEMPLATE"
          title="Leave without saving?"
          onClose={() => setLeaving(false)}
          footerCaption="esc keep editing"
          footer={
            <>
              <Button variant="ghost" size="lg" onClick={() => setLeaving(false)}>Keep editing</Button>
              <Button variant="primary" size="lg" onClick={leave}>Discard changes</Button>
            </>
          }
        >
          <p className="fs-13 leading-[1.55] text-pretty text-ink-600/85">
            {saving.state === 'failed' ? saving.message : 'The template needs a name, and so does every role, each its own.'} What was not saved is lost.
          </p>
        </Dialog>
      </div>
    )
  }

  if (templates === null) return <div />

  const newButton = <Button variant="lit" size="answer" onClick={() => open(null)}>+ New template</Button>
  if (templates.length === 0) {
    return (
      <div className="flex min-h-0 flex-col justify-center gap-[18px] overflow-y-auto px-[50px] pb-[60px]">
        <div className="fs-17 font-bold text-ink-100">No templates yet</div>
        <p className="max-w-[560px] fs-12.5 leading-[1.55] text-pretty text-ink-600/85">
          You don’t need one: a lead can propose a crew for each task. Save a crew you liked, start from an example, or make
          your own.
        </p>
        <div className="flex gap-4">
          {examples.map((e) => (
            <ExampleCard key={e.name} example={e} busy={busy} onAdd={() => void add(e, { kind: 'global' }, 'Could not add the template')} />
          ))}
        </div>
        <div>{newButton}</div>
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-[30px] pt-5 pb-6">
      <div className="flex items-center gap-4">
        <p className="flex-1 fs-12.5 leading-[1.55] text-pretty text-ink-600/85">
          Who works on a large task together, with which rights. You pick one when you start a crew.
        </p>
        {newButton}
      </div>
      <div className="flex-none rounded-[11px] border border-line/14 bg-space/45">
        {groupTemplates(templates).map((group, i) => (
          <div key={group.key}>
            <div title={group.key || undefined} className={`px-[18px] py-[11px] font-mono fs-10 tracking-[0.16em] text-ink-900/60 ${i > 0 ? 'border-t border-line/8' : ''}`}>{group.heading}</div>
            {group.templates.map((t) => (
              <TemplateRow key={t.id} template={t} onEdit={() => open(t)} onDuplicate={() => duplicate(t)} onDelete={() => setDeleting(t)} />
            ))}
          </div>
        ))}
      </div>
      <Dialog
        open={deleting !== null}
        size="sm"
        eyebrow="CREW TEMPLATE"
        title={`Delete “${deleting?.name ?? ''}”?`}
        onClose={() => setDeleting(null)}
        footerCaption="esc cancel"
        footer={
          <>
            <Button variant="ghost" size="lg" onClick={() => setDeleting(null)}>Keep it</Button>
            <Button variant="primary" size="lg" onClick={() => deleting && void remove(deleting)}>Delete template</Button>
          </>
        }
      >
        <p className="fs-13 leading-[1.55] text-pretty text-ink-600/85">
          It is no longer offered when a crew starts. Crews already started from it keep their roles.
        </p>
      </Dialog>
    </div>
  )
}
