import { describe, expect, it } from 'vitest'
import type { AlertMoment } from '@orbital/shared/alerts'
import { ringingThisRun, withSteps } from '../lib/templateRing'

const steps = ['a', 'b', 'c', 'd'].map((id) => ({ id, title: id, instructions: '', mode: 'auto' as const, doneWhen: '' }))

describe('the steps a start arms', () => {
  it('lists the marked steps still lit, in step order, ignoring marks on steps that are gone', () => {
    const template = { steps, ringSteps: ['d', 'gone', 'b', 'c'] }
    expect(ringingThisRun(template, new Set())).toEqual(['b', 'c', 'd'])
    expect(ringingThisRun(template, new Set(['c']))).toEqual(['b', 'd'])
    expect(ringingThisRun({ steps }, new Set())).toEqual([])
  })

  it('adds to what the session already has armed, each step once', () => {
    const armed: AlertMoment[] = [{ kind: 'stop' }, { kind: 'step', stepId: 'b' }, { kind: 'checklist' }]
    expect(withSteps(armed, ['b', 'd', 'd'])).toEqual([...armed, { kind: 'step', stepId: 'd' }])
    expect(withSteps([], [])).toEqual([])
  })
})
