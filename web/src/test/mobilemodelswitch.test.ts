import { beforeEach, describe, expect, it, vi } from 'vitest'
import { switchModel } from '../mobile/details/modelSwitch'

const store = vi.hoisted(() => ({ model: 'm', effort: 'medium' }))
const answers = vi.hoisted(() => [] as { resolve: () => void; reject: (e: Error) => void }[])

vi.mock('../store/patchSession', () => ({ patchSession: (_id: string, patch: object) => Object.assign(store, patch) }))
vi.mock('../lib/errors', () => ({ reportError: () => {} }))
vi.mock('../lib/api', () => ({
  api: { setSessionModel: () => new Promise<void>((resolve, reject) => answers.push({ resolve, reject })) },
}))

const pick = (effort: string) => switchModel({ id: 's', ...store }, 'm', effort)

describe('switchModel', () => {
  beforeEach(() => {
    answers.length = 0
    Object.assign(store, { model: 'm', effort: 'medium' })
  })

  it('goes back to what the Mac had when several picks fail, not to an earlier pick', async () => {
    const both = [pick('high'), pick('low')]
    answers[0].reject(new Error('gone'))
    answers[1].reject(new Error('gone'))
    await Promise.all(both)
    expect(store.effort).toBe('medium')
  })

  it('goes back to a pick the Mac accepted meanwhile', async () => {
    const both = [pick('high'), pick('low')]
    answers[0].resolve()
    await both[0]
    answers[1].reject(new Error('gone'))
    await both[1]
    expect(store.effort).toBe('high')
  })

  it('leaves a later pick alone when an earlier one fails late', async () => {
    const both = [pick('high'), pick('low')]
    answers[1].resolve()
    await both[1]
    answers[0].reject(new Error('gone'))
    await both[0]
    expect(store.effort).toBe('low')
  })
})
