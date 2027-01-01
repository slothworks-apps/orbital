/**
 * Houston's field: the text, what became of it, and the steps while they run
 * (spec 2026-12-30-command-orbital-in-words-design). It lives outside the
 * components on purpose: a list goes on after the field is closed, and what
 * waits for a click is there when it is opened again.
 *
 * What it guarantees, whatever arrives in whatever order:
 *
 * - Nothing that `waitsForClick` runs without `confirm`, or a click on an
 *   option. ⏎ and a spoken "yes" only ever send a text to be understood.
 * - An answer that comes after Stop, a close or a newer command is dropped.
 * - A step that failed stops the list, and nothing goes on without a click.
 * - A click that goes on after a failure covers only what was agreed to: a
 *   step that starts work or always waits, and was not in the list just so,
 *   is shown again first.
 */
import { create } from 'zustand'
import {
  HOUSTON_MAX_ELSEWHERE, classOf, dependentsOf, parseHoustonSettings, waitsForClick, withoutStep,
  type HoustonElsewhere, type HoustonFollowUp, type HoustonOption, type HoustonProposal, type HoustonStep, type HoustonStepOutcome,
} from '@orbital/shared/houston'
import { asksForHuman, isReadOnly, type ApiSession } from '../lib/types'
import { useOrbital } from '../store/store'
import { askHouston, type HoustonProblem } from './api'
import { currentNames } from './names'
import { houstonPlatform } from './platform'
import { runStep, StepRefused, targetId, whyFailed, type StepResult } from './run'
import { doneLine, failedTitle, plainText } from './words'

export type ItemState = 'pending' | 'running' | 'done' | 'failed' | 'skipped'

/** A step of a list that runs or ran. */
export type RunItem = {
  step: HoustonStep
  state: ItemState
  /** The id a session starts under, the same for every try. */
  launchId: string
  made?: StepResult
  error?: string
  /** Its undo ran. */
  undone?: boolean
}

export type HoustonView =
  | { kind: 'empty' }
  | { kind: 'thinking' }
  /** Waiting for a click: one step as its form, several as a list. */
  | { kind: 'review'; steps: HoustonStep[] }
  | { kind: 'question'; question: string; why?: string; options: HoustonOption[]; expects?: 'project' }
  | { kind: 'running'; items: RunItem[]; stopping: boolean }
  /** `others`: the ways around the failure the Mac found; null while it looks. */
  | { kind: 'failed'; items: RunItem[]; others: HoustonOption[] | null }
  | { kind: 'done'; items: RunItem[]; undoing: boolean; undoError?: string }
  | { kind: 'none' }
  | { kind: 'problem'; problem: HoustonProblem }

export type HoustonState = {
  open: boolean
  text: string
  /** What the field's text answers: the command so far, moved up above it. Empty for a new command. */
  asked: string
  /** The text the view came from: ⏎ on the same text again does nothing. */
  sent: string | null
  view: HoustonView
  /** The session on screen when the field was opened. */
  sessionId: string | null
}

const CLEAR: Pick<HoustonState, 'text' | 'asked' | 'sent' | 'view'> = { text: '', asked: '', sent: null, view: { kind: 'empty' } }

export const useHouston = create<HoustonState>(() => ({ open: false, sessionId: null, ...CLEAR }))

const get = useHouston.getState
const set = useHouston.setState

/** The question to the Mac that is still waited for. */
let asking: AbortController | null = null

function stopAsking(): void {
  asking?.abort()
  asking = null
}

const settings = () => parseHoustonSettings(useOrbital.getState().settings)

export function openHouston(): void {
  const { view, open } = get()
  if (open) return
  // What waits keeps the session it was said over.
  const waits = houstonWaits(view) || view.kind === 'thinking'
  set({ open: true, ...(waits ? {} : { sessionId: houstonPlatform().currentSession() }) })
}

/**
 * Closes the field. A finished answer goes; a draft, a question, a
 * confirmation, a failure and a running list stay. A command still being
 * understood is stopped, its text kept.
 */
export function closeHouston(): void {
  const { view, open } = get()
  if (!open) return
  if (view.kind === 'thinking') stopThinking()
  // An Undo still under way reports in a notice, or stays to be seen where there is none.
  if (view.kind === 'none' || (view.kind === 'done' && (!view.undoing || houstonPlatform().notices))) set({ open: false, ...CLEAR })
  else set({ open: false })
}

export function toggleHouston(): void {
  if (get().open) closeHouston()
  else openHouston()
}

/** Whether something is there that opening again returns to. */
export function houstonWaits(view: HoustonView): boolean {
  return view.kind === 'review' || view.kind === 'question' || view.kind === 'running' || view.kind === 'failed'
}

/** Whether it may listen by itself as it opens: not over what waits, a result not read yet, nor a draft. */
export function opensFresh({ view, text }: Pick<HoustonState, 'view' | 'text'>): boolean {
  return !houstonWaits(view) && view.kind !== 'done' && text.trim() === ''
}

export function setHoustonText(text: string): void {
  if (get().view.kind === 'thinking') stopThinking()
  set({ text })
}

/** What a take was heard as: after a draft it follows on, over an answer it is the next command. Houston starts on it by itself, unless `start` is false. */
export function hearHouston(heard: string, start = true): void {
  const { text, sent } = get()
  const draft = text.trim()
  set({ text: draft && draft !== sent ? `${draft} ${heard}` : heard })
  if (start) void submitHouston()
}

/** Stop, or a click into the text: the field is the user's again, as it was. */
export function stopThinking(): void {
  if (get().view.kind !== 'thinking') return
  stopAsking()
  set({ view: before ?? { kind: 'empty' }, sent: null })
}

/** The question or the failure a text being understood answers; it comes back when that is stopped or fails. */
let before: HoustonView | null = null

/** What the text follows, as the Mac is told it. */
function followUp(view: HoustonView, asked: string): HoustonFollowUp | undefined {
  if (view.kind === 'question') {
    return {
      kind: 'question', command: asked, question: view.question, options: view.options.map((o) => o.label),
      ...(earlier.length > 0 ? { done: outcomes(earlier) } : {}),
    }
  }
  if (view.kind === 'failed') return failure(view.items, asked)
  return undefined
}

function outcomes(items: readonly RunItem[]): HoustonStepOutcome[] {
  return items
    .filter((item) => item.state !== 'skipped')
    .map((item) => ({
      step: item.step,
      state: item.state === 'done' ? 'done' : item.state === 'failed' ? 'failed' : 'not_run',
      ...(item.made?.sessionId ? { sessionId: item.made.sessionId } : {}),
      ...(item.error ? { error: item.error } : {}),
    }))
}

const failure = (items: readonly RunItem[], command: string): HoustonFollowUp => ({ kind: 'failure', command, steps: outcomes(items) })

/** Run, ⏎, or a take that was just transcribed: the text goes to be understood. */
export async function submitHouston(): Promise<void> {
  const { text, view, sent } = get()
  const said = text.trim()
  if (!said || view.kind === 'thinking' || view.kind === 'running') return
  // The same text over its own answer: a second ⏎ must not start the session twice.
  if (said === sent && view.kind !== 'problem') return
  // After a problem, the same question or failure is still what the text answers.
  const from = view.kind === 'problem' ? (before ?? { kind: 'empty' }) : view
  const answers = from.kind === 'question' || from.kind === 'failed'
  // Asking this drops the search for another way around the failure.
  before = !answers ? null : from.kind === 'failed' ? { ...from, others: from.others ?? [] } : from
  const asked = answers ? get().asked : ''
  const after = followUp(from, asked)
  set({ view: { kind: 'thinking' }, asked, sent: said })
  const answer = await ask(said, after)
  if (!answer) return
  if ('problem' in answer) {
    set({ view: { kind: 'problem', problem: answer.problem } })
    return
  }
  const command = asked ? `${asked}, ${said}` : said
  const kept = from.kind === 'failed' ? from.items.filter((item) => item.state === 'done') : from.kind === 'question' ? earlier : []
  before = null
  present(answer.proposal, command, kept)
}

async function ask(text: string, after: HoustonFollowUp | undefined) {
  stopAsking()
  const mine = new AbortController()
  asking = mine
  const answer = await askHouston({ text, sessionId: get().sessionId, elsewhere: elsewhere(), ...(after ? { after } : {}) }, mine.signal)
  if (asking !== mine) return null
  asking = null
  return answer
}

/** The sessions of other devices, newest first, those that ended last: the Mac that answers knows only its own. */
export function elsewhere(sessions: Record<string, ApiSession> = useOrbital.getState().sessions): HoustonElsewhere[] {
  return Object.values(sessions)
    .filter((s) => s.machine !== undefined && s.title)
    .sort((a, b) => Number(a.status === 'ended') - Number(b.status === 'ended') || (b.lastAt ?? 0) - (a.lastAt ?? 0))
    .slice(0, HOUSTON_MAX_ELSEWHERE)
    .map((s) => ({
      id: s.id,
      title: s.title,
      cwd: s.cwd,
      machine: { id: s.machine!.id, name: s.machine!.name },
      ...(s.provider ? { provider: s.provider } : {}),
      ...(s.claudeDirId !== undefined ? { claudeDirId: s.claudeDirId } : {}),
      state: s.status === 'needs_input' ? (asksForHuman(s) ? 'needs input' : 'done') : s.status,
      tagIds: s.tagIds,
      ...(isReadOnly(s) ? { readOnly: true } : {}),
    }))
}

/** Shows a proposal, or runs it where nothing in it waits. `kept`: what an earlier part of the command already did. */
function present(proposal: HoustonProposal, command: string, kept: RunItem[]): void {
  earlier = kept
  switch (proposal.kind) {
    case 'none':
      set({ text: command, asked: '', sent: command, view: { kind: 'none' } })
      return
    case 'question': {
      const { question, why, options, expects } = proposal
      set({ text: '', asked: command, sent: null, view: { kind: 'question', question, options, ...(why ? { why } : {}), ...(expects ? { expects } : {}) } })
      return
    }
    case 'steps':
      set({ text: command, asked: '', sent: command })
      if (waitsForClick(proposal.steps, proposal.clear, settings().startingWork)) set({ view: { kind: 'review', steps: proposal.steps } })
      else void run(itemsOf(proposal.steps))
  }
}

/** Steps done before the ones that wait for a click now, when those are another way around a failure. */
let earlier: RunItem[] = []
let lists = 0

/** The steps as a list's items after what is already done. Ids are made its own: two lists both start at `s1`. */
function itemsOf(steps: readonly HoustonStep[]): RunItem[] {
  const list = `${++lists}:`
  return [
    ...earlier,
    ...steps.map((step): RunItem => ({
      step: {
        ...step,
        id: list + step.id,
        ...('session' in step && 'startedBy' in step.session ? { session: { startedBy: list + step.session.startedBy } } : {}),
        ...(step.tagFrom !== undefined ? { tagFrom: list + step.tagFrom } : {}),
      },
      state: 'pending',
      launchId: crypto.randomUUID(),
    })),
  ]
}

/** One value of a step that waits, changed by hand. */
export function changeStep(id: string, change: (step: HoustonStep) => HoustonStep): void {
  const { view } = get()
  if (view.kind !== 'review') return
  set({ view: { ...view, steps: view.steps.map((step) => (step.id === id ? change(step) : step)) } })
}

/** × on a row: the step, and what cannot run without it. */
export function leaveOut(id: string): void {
  const { view } = get()
  if (view.kind !== 'review') return
  const steps = withoutStep(view.steps, id)
  if (steps.length === 0) cancelReview()
  else set({ view: { ...view, steps } })
}

/** Cancel: the text stays in the field to be changed or said again. */
export function cancelReview(): void {
  const done = earlier
  earlier = []
  // Another way around a failure, turned down: what ran before it keeps its Undo.
  if (done.length > 0) set({ view: { kind: 'done', items: done, undoing: false } })
  else set({ view: { kind: 'empty' }, asked: '', sent: null })
}

/** The one click a confirmation or a list waits for. */
export function confirmHouston(): void {
  const { view } = get()
  if (view.kind === 'review') void run(itemsOf(view.steps))
}

export function pickOption(option: HoustonOption): void {
  const { view, asked } = get()
  if (view.kind === 'question') present(option.then, asked, earlier)
}

/** Edit: the command comes back into the field, and what it led to goes. */
export function editAsked(): void {
  stopAsking()
  earlier = []
  before = null
  set({ text: get().asked, asked: '', sent: null, view: { kind: 'empty' } })
}

/** Try again after a problem: the same text, as what it was. */
export function askAgain(): void {
  void submitHouston()
}

// ── running ──

const isWindow = (step: HoustonStep) => step.op === 'open_session' || step.op === 'open_view'

/** What runs next: opening something goes last, since it leaves the screen the rest would report to. */
function nextOf(items: readonly RunItem[]): RunItem | undefined {
  const pending = items.filter((item) => item.state === 'pending')
  return pending.find((item) => !isWindow(item.step)) ?? pending[0]
}

const madeBy = (items: readonly RunItem[]) => new Map(items.flatMap((i) => (i.state === 'done' && i.made ? [[i.step.id, i.made] as const] : [])))

/** The list that runs now; another number is nobody's any more (`forgetHouston`). */
let runs = 0

async function run(start: RunItem[]): Promise<void> {
  const mine = ++runs
  earlier = []
  let items = start
  const put = (step: HoustonStep, change: Partial<RunItem>) => {
    items = items.map((item) => (item.step.id === step.id ? { ...item, ...change } : item))
    const { view } = get()
    set({ view: { kind: 'running', items, stopping: view.kind === 'running' && view.stopping } })
  }
  set({ view: { kind: 'running', items, stopping: false } })
  for (let item = nextOf(items); item; item = nextOf(items)) {
    const { view } = get()
    if (view.kind === 'running' && view.stopping) break
    const { step } = item
    if (isWindow(step)) {
      try {
        openIt(items, step)
      } catch (err) {
        const why = whyFailed(err, null, houstonPlatform().hostName())
        if (items.length === 1) {
          set({ text: '', asked: command(), sent: null, view: { kind: 'question', question: why, options: [] } })
          return
        }
        put(step, { state: 'failed', error: why })
        failed(items)
        return
      }
      if (items.length === 1) {
        // It is on screen; there is nothing more to say.
        set({ open: false, ...CLEAR })
        return
      }
      put(step, { state: 'done' })
      continue
    }
    put(step, { state: 'running', error: undefined })
    try {
      const made = await runStep(step, madeBy(items), item.launchId)
      if (mine !== runs) return
      put(step, { state: 'done', made })
    } catch (err) {
      if (mine !== runs) return
      put(step, { state: 'failed', error: whyFailed(err, machineOf(step), houstonPlatform().hostName()) })
      failed(items)
      return
    }
  }
  set({ view: { kind: 'done', items, undoing: false } })
  if (!get().open && houstonPlatform().notices) tellDone(items)
}

function openIt(items: readonly RunItem[], step: HoustonStep): void {
  if (step.op === 'open_view') {
    const why = houstonPlatform().openView(step.view)
    if (why !== null) throw new StepRefused(why)
  } else if (step.op === 'open_session') houstonPlatform().openSession(targetId(step.session, madeBy(items)))
}

function machineOf(step: HoustonStep): string | null {
  if (step.op === 'start_session') return step.machine?.name ?? null
  if (!('session' in step) || 'startedBy' in step.session) return null
  return step.session.machine?.name ?? null
}

export function stopAfterThisStep(): void {
  const { view } = get()
  if (view.kind === 'running') set({ view: { ...view, stopping: true } })
}

/** The command the items came from, wherever the field keeps it now. */
const command = () => get().asked || get().sent || get().text

function failed(items: RunItem[]): void {
  const asked = command()
  set({ text: '', asked, sent: null, view: { kind: 'failed', items, others: null } })
  // It waits for an answer, so it stays until it is seen.
  if (!get().open) tell(failedWords(items), { label: 'Open', run: openHouston }, 'error')
  void ask('', failure(items, asked)).then((answer) => {
    if (!answer) return
    const { view } = get()
    if (view.kind !== 'failed' || view.items !== items) return
    // Without an answer the ways on that need none remain.
    const found = 'proposal' in answer && answer.proposal.kind === 'question' ? answer.proposal.options.slice(0, 2) : []
    set({ view: { ...view, others: found } })
  })
}

const failedWords = (items: readonly RunItem[]) => {
  const at = items.findIndex((item) => item.state === 'failed')
  return `${failedTitle(items[at].step, items.length > 1 ? at + 1 : null)}: ${items[at].error ?? ''}`
}

/** The steps still to run after a skip, and whether a skip makes sense at all. */
export function canSkip(items: readonly RunItem[]): boolean {
  const failedItem = items.find((item) => item.state === 'failed')
  if (!failedItem) return false
  const waiting = items.filter((item) => item.state === 'pending')
  return waiting.length > 0 && dependentsOf(items.map((item) => item.step), failedItem.step.id).size === 0
}

function goOn(change: Partial<RunItem>): void {
  const { view, asked } = get()
  if (view.kind !== 'failed') return
  stopAsking()
  set({ text: asked, asked: '', sent: asked })
  void run(view.items.map((item) => (item.state === 'failed' ? { ...item, error: undefined, ...change } : item)))
}

export const tryStepAgain = () => goOn({ state: 'pending' })
export const skipStep = () => goOn({ state: 'skipped' })

/** Leave it: what is done stays, with its Undo; with nothing done the command is back in the field. */
export function leaveIt(): void {
  const { view, asked } = get()
  if (view.kind !== 'failed') return
  stopAsking()
  if (view.items.some((item) => item.state === 'done')) set({ text: asked, asked: '', sent: asked, view: { kind: 'done', items: view.items, undoing: false } })
  else set({ text: asked, asked: '', sent: null, view: { kind: 'empty' } })
}

/** Another way around the failure. The click runs it, unless it holds a step that can wait for a click and was not in the list just so. */
export function pickAnotherWay(option: HoustonOption): void {
  const { view, asked } = get()
  if (view.kind !== 'failed') return
  stopAsking()
  earlier = view.items.filter((item) => item.state === 'done')
  if (option.then.kind !== 'steps') {
    present(option.then, asked, earlier)
    return
  }
  const { steps } = option.then
  const agreed = new Set(view.items.filter((item) => item.state !== 'done').map((item) => sameStep(item.step)))
  set({ text: asked, asked: '', sent: asked })
  if (steps.every((step) => classOf(step) === 'now' || agreed.has(sameStep(step)))) void run(itemsOf(steps))
  else set({ view: { kind: 'review', steps } })
}

/** All that a step does, its place in the list apart: two that differ in any value are not the same one. */
function sameStep({ id: _id, tagFrom: _tagFrom, ...step }: HoustonStep): string {
  const values = (of: object) => JSON.stringify(Object.entries(of).filter(([, value]) => value !== undefined).sort(([a], [b]) => a.localeCompare(b)))
  if (!('session' in step)) return values(step)
  // A title may have changed meanwhile; the session is its id.
  const session = 'id' in step.session ? step.session.id : 'started'
  return values({ ...step, session })
}

// ── after ──

/** The steps Undo would take back, the last one first. */
export function undoable(items: readonly RunItem[]): RunItem[] {
  return items.filter((item) => item.state === 'done' && item.made?.undo && !item.undone).reverse()
}

export async function undoHouston(): Promise<void> {
  const { view } = get()
  if (view.kind !== 'done' || view.undoing) return
  let { items } = view
  set({ view: { kind: 'done', items, undoing: true } })
  const show = (next: Partial<Extract<HoustonView, { kind: 'done' }>>) => {
    // A new command may have been given meanwhile; then there is nothing to show it on.
    const now = get().view
    if (now.kind === 'done' && now.undoing) set({ view: { ...now, items, ...next } })
  }
  for (const item of undoable(items)) {
    try {
      await item.made!.undo!()
      items = items.map((i) => (i === item ? { ...i, undone: true } : i))
      show({})
    } catch (err) {
      const why = whyFailed(err, machineOf(item.step), houstonPlatform().hostName())
      show({ undoing: false, undoError: why })
      if (get().view.kind !== 'done') tell(`Undo didn’t work: ${why}`)
      return
    }
  }
  show({ undoing: false })
}

/** The session Open leads to: the one a single done step started or acted on. */
export function openable(items: readonly RunItem[]): string | null {
  if (items.length !== 1 || items[0].undone) return null
  const [{ step, made }] = items
  if (made?.sessionId) return made.sessionId
  if (step.op === 'end_session' || !('session' in step) || 'startedBy' in step.session) return null
  return step.session.id
}

export function openDone(id: string): void {
  set({ open: false, ...CLEAR })
  houstonPlatform().openSession(id)
}

/** A notice, where the window has them; an `error` one stays until it is seen. */
function tell(message: string, action?: { label: string; run: () => void }, kind: 'info' | 'error' = 'info'): void {
  if (!houstonPlatform().notices) return
  useOrbital.setState({ toast: { kind, message, ...(action ? { action } : {}) } })
}

/** The field is closed: the result comes as the usual reply, and leaves nothing behind in the field. */
function tellDone(items: RunItem[]): void {
  const done = items.filter((item) => item.state === 'done').length
  const words = items.length === 1 ? plainText(doneLine(items[0].step, currentNames(items.map((i) => i.step)))) : `Done, ${done} steps`
  const back = undoable(items)
  tell(words, back.length > 0 ? { label: 'Undo', run: () => void undoClosed(back) } : undefined)
  set({ ...CLEAR })
}

async function undoClosed(items: RunItem[]): Promise<void> {
  for (const item of items) {
    try {
      await item.made!.undo!()
    } catch (err) {
      tell(`Undo didn’t work: ${whyFailed(err, machineOf(item.step), houstonPlatform().hostName())}`)
      return
    }
  }
}

/** Start a session with it, or put it into the open composer: neither sends it (88f 11). */
export function handTextOver(to: 'new' | 'composer'): void {
  const { text, sessionId } = get()
  set({ open: false, ...CLEAR })
  if (to === 'new') houstonPlatform().newSessionWithPrompt(text)
  else if (sessionId !== null) {
    const draft = useOrbital.getState().composerDrafts[sessionId]?.trim()
    houstonPlatform().putInComposer(sessionId, draft ? `${draft}\n${text}` : text)
  }
}

/** The switch in Labs went off: nothing of it stays, and a list that runs ends with the step it is on. */
export function forgetHouston(): void {
  stopAsking()
  runs++
  earlier = []
  before = null
  set({ open: false, sessionId: null, ...CLEAR })
}
