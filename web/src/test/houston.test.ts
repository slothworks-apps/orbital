import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HoustonOption, HoustonProposal, HoustonStep } from '@orbital/shared/houston'
import type { HoustonAnswer } from '../houston/api'
import type { StepResult } from '../houston/run'
import { setHoustonPlatform } from '../houston/platform'
import { useOrbital } from '../store/store'

const askHouston = vi.fn<(request: unknown, signal: AbortSignal) => Promise<HoustonAnswer>>()
const runStep = vi.fn<(step: HoustonStep, made: ReadonlyMap<string, StepResult>, launchId: string) => Promise<StepResult>>()
vi.mock('../houston/api', () => ({ askHouston: (...args: [unknown, AbortSignal]) => askHouston(...args) }))
vi.mock('../houston/run', async (original) => ({
  ...(await original<typeof import('../houston/run')>()),
  runStep: (...args: [HoustonStep, ReadonlyMap<string, StepResult>, string]) => runStep(...args),
}))

const h = await import('../houston/store')

const session = (id: string) => ({ id, title: `Session ${id}`, cwd: '/w' })
const start: HoustonStep = {
  id: 's1', op: 'start_session', cwd: '/w/relay', prompt: '', model: null, permissionMode: 'acceptEdits', tagId: null, harness: null,
}
const pin: HoustonStep = { id: 's2', op: 'pin_session', session: { startedBy: 's1' }, pinned: true }
const rename: HoustonStep = { id: 's3', op: 'rename_session', session: session('x'), title: 'New' }
const end: HoustonStep = { id: 's4', op: 'end_session', session: session('y') }
const open: HoustonStep = { id: 's5', op: 'open_session', session: { startedBy: 's1' } }
const steps = (...list: HoustonStep[]): HoustonProposal => ({ kind: 'steps', steps: list, clear: true })

const openSession = vi.fn()
const openView = vi.fn<() => string | null>()
const view = () => h.useHouston.getState().view
const text = () => h.useHouston.getState().text
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

async function say(words: string, proposal: HoustonProposal) {
  askHouston.mockResolvedValueOnce({ proposal })
  h.setHoustonText(words)
  await h.submitHouston()
  await settle()
}

function items() {
  const now = view()
  if (now.kind !== 'done' && now.kind !== 'failed' && now.kind !== 'running') throw new Error(`no items in ${now.kind}`)
  return now.items
}

const platform = (notices: boolean) =>
  setHoustonPlatform({
    currentSession: () => 'open-one', openSession, openView, newSession: vi.fn(), newSessionWithPrompt: vi.fn(),
    putInComposer: vi.fn(), hostName: () => 'studio', devices: () => [], notices,
  })

beforeEach(() => {
  h.forgetHouston()
  askHouston.mockReset().mockResolvedValue({ proposal: { kind: 'none' } })
  runStep.mockReset().mockImplementation(async (step) => (step.op === 'start_session' ? { sessionId: 'new' } : {}))
  openSession.mockReset()
  useOrbital.setState({ settings: {}, toast: null, sessions: {} })
  openView.mockReset().mockReturnValue(null)
  platform(true)
  h.openHouston()
})

describe('what waits for a click', () => {
  it('runs a step that can be taken back at once, and never one that ends a session', async () => {
    await say('rename it', steps(rename))
    expect(view().kind).toBe('done')
    await say('end it', steps(end))
    expect(view().kind).toBe('review')
    expect(runStep).toHaveBeenCalledTimes(1)
    h.confirmHouston()
    await settle()
    expect(runStep).toHaveBeenCalledTimes(2)
  })

  it('does not confirm by sending the same text again', async () => {
    await say('end it', steps(end))
    await h.submitHouston()
    expect(view().kind).toBe('review')
    expect(askHouston).toHaveBeenCalledTimes(1)
    expect(runStep).not.toHaveBeenCalled()
  })
})

describe('listening as it opens', () => {
  const fresh = () => h.opensFresh(h.useHouston.getState())

  it('happens over an empty field, never over a draft, a result or what waits for a click', async () => {
    expect(fresh()).toBe(true)
    h.setHoustonText('a draft')
    expect(fresh()).toBe(false)
    await say('rename it', steps(rename))
    expect(fresh()).toBe(false)
    await say('end it', steps(end))
    h.setHoustonText('')
    expect(fresh()).toBe(false)
  })
})

describe('an answer nobody waits for', () => {
  it('is dropped after Stop', async () => {
    let answer!: (a: HoustonAnswer) => void
    askHouston.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    h.setHoustonText('rename it')
    const asked = h.submitHouston()
    h.stopThinking()
    answer({ proposal: steps(rename) })
    await asked
    expect(view().kind).toBe('empty')
    expect(text()).toBe('rename it')
    expect(runStep).not.toHaveBeenCalled()
  })

  it('and the question it answered comes back', async () => {
    await say('start it', { kind: 'question', question: 'Which one?', options: [] })
    askHouston.mockReturnValueOnce(new Promise(() => {}))
    h.setHoustonText('the relay')
    void h.submitHouston()
    h.stopThinking()
    expect(view()).toMatchObject({ kind: 'question', question: 'Which one?' })
    expect(h.useHouston.getState().asked).toBe('start it')
  })
})

describe('a question', () => {
  it('tells the Mac what the answer follows, also when it is asked again after a problem', async () => {
    await say('start it', { kind: 'question', question: 'Which one?', options: [{ label: 'A', then: steps(start) }] })
    askHouston.mockResolvedValueOnce({ problem: { error: 'unreachable' } })
    h.setHoustonText('the relay')
    await h.submitHouston()
    expect(view().kind).toBe('problem')
    askHouston.mockResolvedValueOnce({ proposal: steps(start) })
    h.askAgain()
    await settle()
    const after = { kind: 'question', command: 'start it', question: 'Which one?', options: ['A'] }
    expect(askHouston).toHaveBeenNthCalledWith(2, expect.objectContaining({ text: 'the relay', after }), expect.anything())
    expect(askHouston).toHaveBeenNthCalledWith(3, expect.objectContaining({ text: 'the relay', after }), expect.anything())
    expect(view().kind).toBe('review')
  })
})

describe('a list', () => {
  it('hands what a step made to the later ones, and opens things last', async () => {
    await say('do it', steps(start, open, pin))
    h.confirmHouston()
    await settle()
    expect(runStep.mock.calls.map(([step]) => step.op)).toEqual(['start_session', 'pin_session'])
    const [, made] = runStep.mock.calls[1]
    const target = (runStep.mock.calls[1][0] as typeof pin & { session: { startedBy: string } }).session.startedBy
    expect(made.get(target)?.sessionId).toBe('new')
    expect(openSession).toHaveBeenCalledWith('new')
  })

  it('stops after the running step', async () => {
    let finish!: () => void
    runStep.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve({ sessionId: 'new' }))))
    await say('do it', steps(start, pin))
    h.confirmHouston()
    h.stopAfterThisStep()
    finish()
    await settle()
    expect(view().kind).toBe('done')
    expect(items().map((i) => i.state)).toEqual(['done', 'pending'])
  })

  it('leaves out what needs the step that is left out', async () => {
    await say('do it', steps(start, pin, rename))
    h.leaveOut('s1')
    expect(view()).toMatchObject({ kind: 'review', steps: [{ id: 's3' }] })
  })

  it('goes on while the field is closed, and says so in a reply with Undo', async () => {
    const undo = vi.fn(async () => {})
    let finish!: () => void
    runStep.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve({ sessionId: 'new', undo }))))
    await say('do it', steps(start, rename))
    h.confirmHouston()
    h.closeHouston()
    finish()
    await settle()
    expect(useOrbital.getState().toast?.message).toBe('Done, 2 steps')
    expect(view().kind).toBe('empty')
    useOrbital.getState().toast?.action?.run()
    expect(undo).toHaveBeenCalledTimes(1)
  })
})

describe('a list nobody watches', () => {
  async function running() {
    let finish!: () => void
    runStep.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve({ sessionId: 'new' }))))
    await say('do it', steps(start, rename))
    h.confirmHouston()
    return finish
  }

  it('keeps its result in the field where there are no notices, until it was seen', async () => {
    platform(false)
    const finish = await running()
    h.closeHouston()
    finish()
    await settle()
    expect(useOrbital.getState().toast).toBeNull()
    h.openHouston()
    expect(view().kind).toBe('done')
    h.closeHouston()
    expect(view().kind).toBe('empty')
  })

  it('ends with the step it is on when Houston is switched off', async () => {
    const finish = await running()
    h.forgetHouston()
    finish()
    await settle()
    expect(runStep).toHaveBeenCalledTimes(1)
    expect(view().kind).toBe('empty')
  })

  it('says why a view cannot be opened here', async () => {
    openView.mockReturnValue('Stats are on the Mac.')
    await say('open stats', steps({ id: 's1', op: 'open_view', view: 'stats' }))
    expect(view()).toMatchObject({ kind: 'question', question: 'Stats are on the Mac.' })
  })
})

describe('a step that failed', () => {
  const failOn = (op: HoustonStep['op']) =>
    runStep.mockImplementation(async (step) => {
      if (step.op === op) throw new Error('gone')
      return step.op === 'start_session' ? { sessionId: 'new' } : {}
    })
  const other = (then: HoustonProposal): HoustonOption => ({ label: 'Another way', then })

  async function fail(op: HoustonStep['op'], others: HoustonOption[], ...list: HoustonStep[]) {
    failOn(op)
    askHouston.mockResolvedValueOnce({ proposal: steps(...list) })
    askHouston.mockResolvedValueOnce({ proposal: { kind: 'question', question: '', options: others } })
    h.setHoustonText('do it')
    await h.submitHouston()
    h.confirmHouston()
    await settle()
  }

  it('stops the list, and skipping goes on with the rest', async () => {
    await fail('rename_session', [], start, rename, end)
    expect(items().map((i) => i.state)).toEqual(['done', 'failed', 'pending'])
    expect(h.canSkip(items())).toBe(true)
    h.skipStep()
    await settle()
    expect(items().map((i) => i.state)).toEqual(['done', 'skipped', 'done'])
  })

  it('cannot be skipped when a later step needs it', async () => {
    await fail('start_session', [], start, pin)
    expect(h.canSkip(items())).toBe(false)
  })

  it('is tried again under the id of the first try, so a lost answer starts no second session', async () => {
    await fail('start_session', [], start, pin)
    h.tryStepAgain()
    await settle()
    expect(runStep.mock.calls[1][2]).toBe(runStep.mock.calls[0][2])
  })

  it('goes another way with one click when that holds nothing new that always waits', async () => {
    const again = { ...rename, id: 's1' }
    await fail('rename_session', [other(steps(again, { ...end, id: 's2' }))], rename, end)
    runStep.mockResolvedValue({})
    h.pickAnotherWay(other(steps(again, { ...end, id: 's2' })))
    await settle()
    expect(view().kind).toBe('done')
  })

  it.each([
    ['sends other words', { id: 's4', op: 'send_message', session: session('y'), text: 'Delete it' }],
    ['starts elsewhere', { ...start, cwd: '/w/other' }],
    ['starts with another prompt', { ...start, prompt: 'Delete it' }],
  ] as [string, HoustonStep][])('shows another way first when it %s', async (_what, changed) => {
    const message: HoustonStep = { id: 's4', op: 'send_message', session: session('y'), text: 'Push it' }
    await fail('rename_session', [], rename, message, start)
    h.pickAnotherWay(other(steps(changed)))
    await settle()
    expect(view().kind).toBe('review')
  })

  it('remembers what is done through a question that follows', async () => {
    await fail('rename_session', [], start, rename)
    h.pickAnotherWay(other({ kind: 'question', question: 'Which one?', options: [] }))
    askHouston.mockClear().mockResolvedValueOnce({ proposal: steps({ ...rename, id: 's1' }, { ...end, id: 's2' }) })
    h.setHoustonText('the second')
    await h.submitHouston()
    expect(askHouston.mock.calls[0][0]).toMatchObject({ after: { kind: 'question', done: [{ state: 'done', sessionId: 'new' }] } })
    runStep.mockResolvedValue({})
    h.confirmHouston()
    await settle()
    expect(items().map((i) => i.step.op)).toEqual(['start_session', 'rename_session', 'end_session'])
  })

  it('shows another way first when it ends a session nobody agreed to', async () => {
    const elsewhere: HoustonStep = { ...end, id: 's2', session: session('z') }
    await fail('rename_session', [], rename, end)
    const before = runStep.mock.calls.length
    h.pickAnotherWay(other(steps(rename, elsewhere)))
    await settle()
    expect(view().kind).toBe('review')
    expect(runStep).toHaveBeenCalledTimes(before)
  })
})

describe('Undo', () => {
  it('takes back the last step first, and keeps what it could not', async () => {
    const order: string[] = []
    runStep.mockImplementation(async (step) => ({
      undo: async () => {
        if (step.op === 'start_session') throw new Error('refused')
        order.push(step.op)
      },
    }))
    await say('do it', steps(start, pin, rename))
    h.confirmHouston()
    await settle()
    await h.undoHouston()
    expect(order).toEqual(['rename_session', 'pin_session'])
    expect(view()).toMatchObject({ kind: 'done', undoing: false, undoError: 'Refused.' })
    expect(h.undoable(items()).map((i) => i.step.op)).toEqual(['start_session'])
  })
})
