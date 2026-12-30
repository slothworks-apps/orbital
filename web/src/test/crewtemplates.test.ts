import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CrewScope, CrewTemplate } from '@orbital/shared/crew'
import { standingPick, startersLine } from '../panels/NewSessionCrew'
import { draftProblem, emptyDraft, freeName, groupTemplates, refusalWords, roleFromAgent, type CrewDraft } from '../panels/crewTemplates/logic'
import { SAVE_DELAY_MS, TemplateSaver } from '../panels/crewTemplates/templateSaver'
import { newRole } from '../store/crew'

const draft = (over: Partial<CrewDraft> = {}): CrewDraft => ({ ...emptyDraft(), name: 'Feature', roles: [newRole('Developer')], ...over })
const template = (id: number, name: string, scope: CrewScope = { kind: 'global' }): CrewTemplate => ({ ...draft({ name, scope }), id, updatedAt: 0 })
const project = (root: string): CrewScope => ({ kind: 'project', root, name: root.split('/').pop()! })

describe('who works on it', () => {
  it('starts at the first template, and at the lead where there is none', () => {
    expect(standingPick([{ id: 4 }, { id: 2 }], null)).toBe(4)
    expect(standingPick([], null)).toBe('propose')
  })

  it('keeps a pick while it is offered, and the lead always', () => {
    expect(standingPick([{ id: 4 }, { id: 2 }], 2)).toBe(2)
    expect(standingPick([{ id: 4 }], 2)).toBe(4)
    expect(standingPick([{ id: 4 }], 'propose')).toBe('propose')
  })

  it('says who may start members', () => {
    const role = (name: string, startsMembers: boolean) => ({ name, startsMembers })
    expect(startersLine([role('A', true), role('B', true)])).toMatch(/^Each may start its own/)
    expect(startersLine([role('A', true), role('B', false)])).toMatch(/^A may start its own/)
    expect(startersLine([role('A', true), role('B', true), role('C', false)])).toMatch(/^A and B may start their own/)
    expect(startersLine([role('A', false)])).toMatch(/^None/)
  })
})

describe('crew templates', () => {
  it('groups every project’s first, then each project’s', () => {
    const groups = groupTemplates([
      template(1, 'Train', project('/w/web')), template(2, 'Zeta'), template(3, 'Api', project('/w/api')), template(4, 'Alpha'),
    ])
    expect(groups.map((g) => [g.key, g.templates.map((t) => t.id)])).toEqual([['', [4, 2]], ['/w/api', [3]], ['/w/web', [1]]])
  })

  it('finds a free name within the length a name may have', () => {
    expect(freeName('Reviewer', ['Developer'])).toBe('Reviewer')
    expect(freeName('Reviewer', ['reviewer ', 'Reviewer 2'])).toBe('Reviewer 3')
    const long = 'x'.repeat(60)
    expect(freeName(long, [long])).toBe(`${'x'.repeat(58)} 2`)
  })

  it('knows what the server would refuse', () => {
    expect(draftProblem(draft())).toBeNull()
    expect(draftProblem(draft({ name: ' ' }))).toMatch(/needs a name/)
    expect(draftProblem(draft({ roles: [] }))).toMatch(/needs a role/)
    expect(draftProblem(draft({ roles: [newRole('')] }))).toMatch(/role needs a name/)
    expect(draftProblem(draft({ roles: [newRole('Dev'), newRole('dev ')] }))).toMatch(/same name/)
  })

  it('copies an agent file under a name no role has', () => {
    const agent = { name: 'reviewer', description: 'd', instructions: 'Read it.', model: 'opus', path: '~/.claude/agents/reviewer.md', project: null }
    expect(roleFromAgent(agent, [newRole('Reviewer')])).toMatchObject({ name: 'reviewer 2', instructions: 'Read it.', model: 'opus' })
  })

  it('reads the server’s sentence out of a refusal only', () => {
    expect(refusalWords(new Error('{"error":"invalid_template","message":"name is required"}'))).toBe('name is required')
    expect(refusalWords(new Error('Failed to fetch'))).toBeNull()
  })
})

describe('TemplateSaver', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  const host = () => ({
    create: vi.fn(async (d: CrewDraft) => ({ ...d, id: 9, updatedAt: 0 })),
    update: vi.fn(async (id: number, d: CrewDraft) => ({ ...d, id, updatedAt: 0 })),
    onSaved: vi.fn(),
    onFailed: vi.fn(),
  })

  it('creates a new template once, whatever is typed while that runs, and ends on the last text', async () => {
    const h = host()
    let answer = () => {}
    h.create.mockImplementationOnce((d) => new Promise((resolve) => { answer = () => resolve({ ...d, id: 9, updatedAt: 0 }) }))
    const saver = new TemplateSaver(null, emptyDraft(), h)
    saver.change(draft({ name: 'A' }))
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    saver.change(draft({ name: 'AB' }))
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    expect(h.create).toHaveBeenCalledTimes(1)
    answer()
    await saver.flush()
    expect(h.create).toHaveBeenCalledTimes(1)
    expect(h.update.mock.calls.map(([id, d]) => [id, d.name])).toEqual([[9, 'AB']])
    expect(saver.dirty).toBe(false)
  })

  it('writes nothing it knows would be refused, and stays dirty', async () => {
    const h = host()
    const saver = new TemplateSaver(3, draft(), h)
    saver.change(draft({ name: '' }))
    await saver.flush()
    expect(h.update).not.toHaveBeenCalled()
    expect(saver.dirty).toBe(true)
  })

  it('stays dirty after a refusal, and does not try again by itself', async () => {
    const h = host()
    h.update.mockRejectedValue(new Error('no'))
    const saver = new TemplateSaver(3, draft(), h)
    saver.change(draft({ name: 'B' }))
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS * 5)
    expect(h.update).toHaveBeenCalledTimes(1)
    expect(h.onFailed).toHaveBeenCalledTimes(1)
    expect(saver.dirty).toBe(true)
  })
})
