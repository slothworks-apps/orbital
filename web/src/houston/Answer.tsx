import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { DEFAULT_PROVIDER } from '@orbital/shared/providers'
import { cannotBeUndone, parseHoustonSettings, type HoustonOption, type HoustonStart, type HoustonStep } from '@orbital/shared/houston'
import { api } from '../lib/api'
import { LOCAL_DEVICE } from '../lib/devices'
import { modelByAnyId } from '../lib/models'
import { useOrbital } from '../store/store'
import type { NewSessionPrefill } from '../lib/setup'
import { StepFields, filledIn } from './fields'
import { StateMark } from './glyphs'
import { useNames } from './names'
import { Act, Actions, CannotBeUndone, Line, OptionRow, Options, Text, TextLink, Title, useTouch } from './parts'
import { houstonPlatform } from './platform'
import { ASKS_YOU } from './run'
import { RanSteps, WaitingSteps } from './Steps'
import {
  askAgain, cancelReview, canSkip, closeHouston, confirmHouston, handTextOver, leaveIt, openDone, openable, pickAnotherWay, pickOption,
  skipStep, stopAfterThisStep, tryStepAgain, undoHouston, undoable, useHouston, type HoustonView, type RunItem,
} from './store'
import { RADIO_FAILED, doneLine, failedTitle, problemWords, sessionName, stepLine, stepsWord, type Names } from './words'

/**
 * Houston's answer, under the field on the desktop (`Feature - Houston`
 * 88d–88f) and above it on the phone (88g): one at a time, replaced by the
 * next command's. No red, no amber and nothing that spins: a failure is a
 * mark and a word.
 */
export function Answer() {
  const view = useHouston((s) => s.view)
  switch (view.kind) {
    case 'empty':
    case 'thinking':
      return null
    case 'review':
      return <Review steps={view.steps} />
    case 'question':
      return (
        <>
          <Title>{view.question}</Title>
          {view.why && <Text>{view.why}</Text>}
          {view.options.length > 0 && (
            <Options>
              {view.options.map((option, i) => (
                <OptionRow key={i} label={option.label} sub={option.sub} onPick={() => pickOption(option)} />
              ))}
            </Options>
          )}
        </>
      )
    case 'running':
      return <Running view={view} />
    case 'failed':
      return <Failed items={view.items} others={view.others} />
    case 'done':
      return <Done view={view} />
    case 'none':
      return <NotACommand />
    case 'problem':
      return <Problem view={view} />
  }
}

const useRadio = () => useOrbital((s) => parseHoustonSettings(s.settings).radio)

/** A title with what stands at its right end. */
function Head({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex items-start gap-2.5">
      <div className="min-w-0 flex-1">
        <Title>{children}</Title>
      </div>
      {right}
    </div>
  )
}

// ── waiting for a click ──

function Review({ steps }: { steps: HoustonStep[] }) {
  const names = useNames(steps)
  const [ready, setReady] = useState(true)
  const one = steps.length === 1 ? steps[0] : null
  if (one?.op === 'start_session') return <StartReview key={one.id} step={one} names={names} ready={ready} onReady={setReady} />
  if (one?.op === 'send_message') return <MessageReview step={one} names={names} />
  if (one && ONE_STEP[one.op]) return <OneStepReview step={one} names={names} />
  const lost = steps.filter((step) => cannotBeUndone(step)).length
  return (
    <>
      <Title>{one ? '1 step' : `${steps.length} steps, in this order`}</Title>
      <WaitingSteps steps={steps} names={names} />
      <Actions note={lost === 0 ? null : lost === 1 ? (one ? 'It can’t be undone.' : 'One of them can’t be undone.') : `${lost} of them can’t be undone.`}>
        <Act onClick={cancelReview}>Cancel</Act>
        <Act main disabled={!steps.every(filledIn)} onClick={confirmHouston}>{one ? 'Do it' : `Do all ${steps.length}`}</Act>
      </Actions>
    </>
  )
}

function StartReview({ step, names, ready, onReady }: {
  step: HoustonStart & HoustonStep
  names: Names
  ready: boolean
  onReady: (ready: boolean) => void
}) {
  const mode = step.permissionMode
  return (
    <>
      <Head right={<TextLink onClick={() => allOptions(step)}>All options ↗</TextLink>}>Start a new session</Head>
      <StepFields step={step} names={names} onReady={onReady} />
      <Actions note={!ready ? 'The harness needs its inputs first.' : mode ? `${mode}, ${step.modeSaid ? 'as you said' : 'the usual for this folder'}` : null}>
        <Act onClick={cancelReview}>Cancel</Act>
        <Act main disabled={!ready} onClick={confirmHouston}>Start session</Act>
      </Actions>
    </>
  )
}

/** New session with what is filled in here; the field lets the command go. */
function allOptions(step: HoustonStart & HoustonStep): void {
  const prefill: NewSessionPrefill = {
    replaces: null,
    title: null,
    device: step.machine?.id ?? houstonPlatform().devices()[0]?.id ?? LOCAL_DEVICE,
    cwd: step.cwd,
    provider: step.provider ?? DEFAULT_PROVIDER,
    permissionMode: step.permissionMode ?? '',
    // As New session lists it: a folder's last model comes as the id it resolved to, which New session would drop.
    model: modelByAnyId(step.model, useOrbital.getState().models)?.value ?? step.model,
    effort: step.effort ?? null,
    tagId: step.tagId,
    claudeDirId: null,
    prompt: step.prompt,
    attachments: [],
    harness: step.harness ? { templateId: step.harness.templateId, inputs: step.harness.inputs, lucky: false } : null,
    progressList: null,
  }
  cancelReview()
  closeHouston()
  houstonPlatform().newSession(prefill)
}

function MessageReview({ step, names }: { step: Extract<HoustonStep, { op: 'send_message' }>; names: Names }) {
  const id = 'id' in step.session ? step.session.id : null
  const session = useOrbital((s) => (id === null ? undefined : s.sessions[id]))
  const asks = useOrbital((s) => id !== null && (s.pendingDecisions[id] != null || s.sessions[id]?.pendingDecision != null))
  return (
    <>
      <Title>Send a message to another session</Title>
      <StepFields step={step} names={names} />
      <Actions note={asks ? ASKS_YOU : session?.status === 'working' ? 'It reads this when its current turn ends.' : session?.status === 'ended' ? 'It has ended. The message starts it again.' : null}>
        <Act onClick={cancelReview}>Cancel</Act>
        {asks && id !== null ? (
          <Act main onClick={() => openDone(id)}>Open</Act>
        ) : (
          <Act main disabled={!filledIn(step)} onClick={confirmHouston}>Send message</Act>
        )}
      </Actions>
    </>
  )
}

/** The steps with a sentence of their own: what stops and what stays. The button says what it does. */
const ONE_STEP: Partial<Record<HoustonStep['op'], string>> = {
  end_session: 'End session', interrupt_session: 'Stop it', delete_tag: 'Delete tag', attach_harness: 'Start the harness',
}

function OneStepReview({ step, names }: { step: HoustonStep; names: Names }) {
  const name = 'session' in step ? sessionName(step.session, names) : ''
  const title = (() => {
    switch (step.op) {
      case 'end_session':
        return `End ${name}?`
      case 'interrupt_session':
        return `Stop what ${name} is doing?`
      case 'delete_tag':
        return `Delete the tag ${step.name}?`
      case 'attach_harness':
        return `Put ${name} on the harness ${step.harness.name}?`
      default:
        return ''
    }
  })()
  return (
    <>
      <Head right={cannotBeUndone(step) ? <CannotBeUndone /> : null}>{title}</Head>
      {step.op === 'delete_tag' ? <TagLoss tagId={step.tagId} /> : 'session' in step && <SessionLoss step={step} />}
      <Actions>
        <Act onClick={cancelReview}>Cancel</Act>
        <Act main onClick={confirmHouston}>{ONE_STEP[step.op]}</Act>
      </Actions>
    </>
  )
}

function SessionLoss({ step }: { step: Extract<HoustonStep, { session: unknown }> }) {
  const id = 'id' in step.session ? step.session.id : null
  const session = useOrbital((s) => (id === null ? undefined : s.sessions[id]))
  // Said only where there is more than one device it could be on.
  const devices = houstonPlatform().devices()
  const local = devices.length > 1 ? (devices[0].id === LOCAL_DEVICE ? 'this device' : devices[0].label) : null
  const where = session?.machine?.name ?? local
  const on = where ? ` on ${where}` : ''
  const working = session?.status === 'working'
  switch (step.op) {
    case 'end_session':
      return <Text>{working ? `It is working${on}. What it is doing now stops.` : `It is not working now${on}.`} The transcript stays in History.</Text>
    case 'interrupt_session':
      return <Text>{working ? `It is working${on}. The turn it is in stops where it is; the session stays open.` : `It is not working now${on}, so there is nothing to stop.`}</Text>
    case 'attach_harness':
      return <Text>It runs{on} and starts on the first step of the checklist.</Text>
    default:
      return null
  }
}

/** What goes along with a tag (88e 7): the sessions that wear it and its rules, on this Mac. */
function TagLoss({ tagId }: { tagId: number }) {
  const count = useOrbital((s) => Object.values(s.sessions).filter((session) => session.tagIds.includes(tagId)).length)
  const [rules, setRules] = useState<string[]>([])
  useEffect(() => {
    let live = true
    api.listTagRules().then(
      (all) => live && setRules(all.filter((rule) => rule.tag_id === tagId).map((rule) => rule.pattern)),
      // A phone without the right to read them: the sentence says the rest.
      () => {},
    )
    return () => {
      live = false
    }
  }, [tagId])
  const sessions = count === 0 ? 'No session wears it' : count === 1 ? '1 session loses it' : `${count} sessions lose it`
  const rule = rules.length === 0 ? '' : rules.length === 1 ? `, and the rule ${rules[0]} goes with it` : `, and its ${rules.length} rules go with it`
  return <Text>{sessions}{rule}.{count > 0 && ' The sessions themselves stay.'}</Text>
}

// ── running and after ──

const useItemNames = (items: readonly RunItem[]) => useNames(useMemo(() => items.map((item) => item.step), [items]))

function Running({ view }: { view: Extract<HoustonView, { kind: 'running' }> }) {
  const { items, stopping } = view
  const names = useItemNames(items)
  const at = Math.max(0, items.findIndex((item) => item.state === 'running'))
  if (items.length === 1) return <OneLine mark="running"><Line pieces={stepLine(items[0].step, names)} /></OneLine>
  const last = !items.some((item) => item.state === 'pending')
  return (
    <>
      <Title>Step {at + 1} of {items.length}</Title>
      <RanSteps items={items} names={names} over={false} />
      <Actions note={stopping ? 'It stops once this step is done.' : 'You can close this; it carries on.'}>
        {!last && <Act disabled={stopping} onClick={stopAfterThisStep}>Stop after this step</Act>}
      </Actions>
    </>
  )
}

function OneLine({ mark, children, actions }: { mark: 'done' | 'running'; children: ReactNode; actions?: ReactNode }) {
  const touch = useTouch()
  const line = (
    <div role="status" className={`flex min-w-0 flex-1 items-start gap-[11px] ${touch ? 'fs-15' : 'min-h-8 fs-13.5'}`}>
      <span className={`grid w-4 flex-none place-items-center ${touch ? 'h-[22px]' : 'h-8'} ${mark === 'done' ? 'text-success' : 'text-ink-100'}`}>
        <StateMark state={mark} size={16} />
      </span>
      <span className={`min-w-0 leading-normal [overflow-wrap:anywhere] ${touch ? '' : 'py-1.5'}`}>{children}</span>
    </div>
  )
  if (touch) {
    return (
      <>
        {line}
        {actions && <div className="flex gap-2.5">{actions}</div>}
      </>
    )
  }
  return (
    <div className="flex items-start gap-2">
      {line}
      {actions}
    </div>
  )
}

function Done({ view }: { view: Extract<HoustonView, { kind: 'done' }> }) {
  const { items, undoing, undoError } = view
  const names = useItemNames(items)
  const radio = useRadio()
  const back = undoable(items)
  const open = openable(items)
  const error = undoError ? <Text>Undo didn’t work. {undoError}</Text> : null
  if (items.length === 1) {
    const [item] = items
    return (
      <>
        <OneLine
          mark="done"
          actions={(open || back.length > 0) && (
            <>
              {open && <Act onClick={() => openDone(open)}>Open</Act>}
              {back.length > 0 && <Act disabled={undoing} onClick={() => void undoHouston()}>Undo</Act>}
            </>
          )}
        >
          {item.undone ? 'Undone. It is as it was before.' : <Line pieces={doneLine(item.step, names, radio)} />}
        </OneLine>
        {error}
      </>
    )
  }
  const done = items.filter((item) => item.state === 'done')
  const undone = done.filter((item) => item.undone)
  const stays = done.filter((item) => !item.made?.undo)
  return (
    <>
      <Title>
        {undone.length > 0 && back.length === 0
          ? 'Undone'
          : done.length === items.length ? `Done, ${items.length} steps` : `Done, ${done.length} of ${items.length} steps`}
      </Title>
      <RanSteps items={items} names={names} over words={false} />
      {error}
      <Actions note={stays.length === 0 || (back.length === 0 && undone.length === 0) ? null : stays.length === 1 ? staysAsItIs(stays[0].step, names) : `${stays.length} of them stay as they are.`}>
        {back.length > 0 && (
          <Act disabled={undoing} onClick={() => void undoHouston()}>
            {stays.length === 0 ? (back.length === 1 ? 'Undo' : `Undo all ${back.length}`) : back.length === 1 ? 'Undo the other one' : `Undo the other ${back.length}`}
          </Act>
        )}
        <Act onClick={closeHouston}>Close</Act>
      </Actions>
    </>
  )
}

/** The one step Undo leaves alone, named beside the button (88d). */
function staysAsItIs(step: HoustonStep, names: Names): string {
  if (step.op === 'send_message') return `The message to ${sessionName(step.session, names)} stays sent.`
  if (step.op === 'delete_tag') return `The tag ${step.name} stays deleted.`
  return `${stepLine(step, names).map((p) => (typeof p === 'string' ? p : p.strong)).join('')} stays as it is.`
}

function Failed({ items, others }: { items: readonly RunItem[]; others: HoustonOption[] | null }) {
  const names = useItemNames(items)
  const radio = useRadio()
  const at = items.findIndex((item) => item.state === 'failed')
  const item = items[at]
  if (!item) return null
  const several = items.length > 1
  const done = items.flatMap((it, i) => (it.state === 'done' ? [i + 1] : []))
  const ahead = items.flatMap((it, i) => (it.state === 'pending' ? [i + 1] : []))
  const follow = stepsWord(ahead, 'follows', 'follow')
  return (
    <>
      {radio && <Text>{RADIO_FAILED}</Text>}
      <Title>{failedTitle(item.step, several ? at + 1 : null)}</Title>
      {several ? <RanSteps items={items} names={names} over /> : <Text>{item.error} Nothing was changed.</Text>}
      <Title quiet>How do you want to go on?</Title>
      <Options>
        {/* The place of another way is kept while it is looked for, so nothing moves under the pointer. */}
        {others === null ? (
          <Looking />
        ) : (
          others.map((option, i) => <OptionRow key={i} label={option.label} sub={option.sub} onPick={() => pickAnotherWay(option)} />)
        )}
        <OptionRow label={several ? `Try step ${at + 1} again` : 'Try again'} onPick={tryStepAgain} />
        {canSkip(items) && <OptionRow label="Skip it and carry on" sub={follow} onPick={skipStep} />}
        <OptionRow label={several ? 'Leave it here' : 'Leave it'} sub={done.length > 0 ? stepsWord(done, 'stays done', 'stay done') : undefined} onPick={leaveIt} />
      </Options>
    </>
  )
}

function Looking() {
  const touch = useTouch()
  return (
    <div className={`flex items-center border border-dashed border-line/14 fs-12.5 text-ink-900/85 ${touch ? 'min-h-14 rounded-[14px] px-3.5' : 'min-h-[54px] rounded-[9px] px-3'}`}>
      Looking for another way…
    </div>
  )
}

function NotACommand() {
  const sessionId = useHouston((s) => s.sessionId)
  const canPut = useOrbital((s) => {
    const session = sessionId === null ? undefined : s.sessions[sessionId]
    return session !== undefined && (session.source !== 'terminal' || session.status === 'ended')
  })
  return (
    <>
      <Title>That is work for a session</Title>
      <Text>Houston starts, finds, tags, messages and ends sessions. It doesn’t write code or answer questions.</Text>
      <Actions>
        <Act onClick={() => handTextOver('new')}>Start a session with it</Act>
        {canPut && <Act onClick={() => handTextOver('composer')}>Put it in the open composer</Act>}
      </Actions>
    </>
  )
}

function Problem({ view }: { view: Extract<HoustonView, { kind: 'problem' }> }) {
  const words = problemWords(view.problem, houstonPlatform().hostName(), useRadio())
  return (
    <>
      <Title>{words.title}</Title>
      <Text>{words.text}</Text>
      <Actions>
        <Act onClick={askAgain}>Try again</Act>
      </Actions>
    </>
  )
}
