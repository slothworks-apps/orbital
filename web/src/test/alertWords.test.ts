import { describe, expect, it } from 'vitest'
import { PROPOSE_ALERT_TOOL, proposalResultText, stepNumbersOf, type AlertMoment, type AlertProposal } from '@orbital/shared/alerts'
import {
  alertProposalIdOf, answerableProposalId, armedChipText, armedTooltip, proposalAddsText, proposalTail,
} from '../lib/alertWords'
import type { ChatMessage } from '../lib/types'
import { groupToolRuns, pairMessages } from '../panels/TranscriptView'

const steps = stepNumbersOf(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id })))
const step = (stepId: string): AlertMoment => ({ kind: 'step', stepId })
const stop: AlertMoment = { kind: 'stop' }
const checklist: AlertMoment = { kind: 'checklist' }

const proposal = (id: string, state: AlertProposal['state'], createdAt: number, outcome: AlertProposal['outcome'] = null): AlertProposal =>
  ({ id, moment: stop, reason: 'r', state, createdAt, answeredAt: null, outcome })

describe('the armed set in words', () => {
  it('reads what still waits in the order it comes, steps by their number', () => {
    expect(armedChipText([checklist, step('f'), stop, step('b')], steps)).toBe('when it stops · after steps 2, 6 · after the checklist')
    expect(armedChipText([step('b')], steps)).toBe('after step 2')
    expect(armedChipText([], steps)).toBe('')
  })

  it('does not name a step the checklist no longer has', () => {
    expect(armedChipText([step('gone')], steps)).toBe('after a step')
    expect(armedChipText([step('gone'), step('c')], steps)).toBe('after steps 3 and more')
  })

  it('lists every moment in the tooltip', () => {
    expect(armedTooltip([checklist, step('f'), step('b'), stop], steps)).toBe(
      'Rings once each time: it stops working; it finishes step 2; it finishes step 6; it finishes the checklist · on the Mac and your phones · click to change',
    )
  })
})

describe('the agent’s proposal cards', () => {
  it('gives buttons only to the newest pending proposal', () => {
    expect(answerableProposalId([proposal('p1', 'pending', 1), proposal('p2', 'pending', 2), proposal('p3', 'declined', 3)])).toBe('p2')
    expect(answerableProposalId([proposal('p1', 'allowed', 1)])).toBeNull()
  })

  it('folds each answered state to its own ending', () => {
    const clock = (at: number) => `t${at}`
    expect(proposalTail(proposal('p', 'allowed', 1), clock)).toBe('allowed · armed')
    expect(proposalTail(proposal('p', 'allowed', 1, { kind: 'rang', at: 9 }), clock)).toBe('rang t9')
    expect(proposalTail(proposal('p', 'allowed', 1, { kind: 'cancelled', at: 9 }), clock)).toBe('cancelled')
    expect(proposalTail(proposal('p', 'declined', 1), clock)).toBe('you said no')
    expect(proposalTail(proposal('p', 'superseded', 1), clock)).toBe('replaced by a newer suggestion ↓')
    expect(proposalTail(proposal('p', 'late', 1), clock)).toBe('already happened · not armed')
  })

  it('says what Allow adds to, or that the moment is armed already', () => {
    expect(proposalAddsText(step('f'), [], steps)).toBe('')
    expect(proposalAddsText(step('f'), [stop], steps)).toBe('adds to: when it stops')
    expect(proposalAddsText(stop, [stop], steps)).toBe('already armed')
  })

  it('finds the proposal only in an accepted result', () => {
    const result = (text: string, isError = false): ChatMessage => ({ id: 'r', role: 'tool_result', toolUseId: 't', text, isError })
    expect(alertProposalIdOf(result(proposalResultText('abc_1')))).toBe('abc_1')
    expect(alertProposalIdOf(result('A `step` moment needs `step_id`. Nothing was shown.'))).toBeNull()
    expect(alertProposalIdOf(result(proposalResultText('abc'), true))).toBeNull()
    expect(alertProposalIdOf(undefined)).toBeNull()
  })
})

describe('proposal cards in the transcript', () => {
  const call = (toolUseId: string): ChatMessage =>
    ({ id: `m-${toolUseId}`, role: 'tool_use', toolName: PROPOSE_ALERT_TOOL, toolUseId, toolInput: { moment: 'stop', reason: 'r' } })
  const result = (toolUseId: string, text: string): ChatMessage => ({ id: `r-${toolUseId}`, role: 'tool_result', toolUseId, text })

  it('draws an accepted proposal as its card and a refusal as a tool row, only while alerts are on', () => {
    const messages = [call('a'), result('a', proposalResultText('p1')), call('b'), result('b', 'Nothing was shown.')]
    const on = groupToolRuns(pairMessages(messages), undefined, undefined, false, true)
    expect(on.map((g) => g.kind)).toEqual(['alert', 'tools'])
    expect(on[0].kind === 'alert' && on[0].proposalId).toBe('p1')
    expect(groupToolRuns(pairMessages(messages), undefined, undefined, false, false).map((g) => g.kind)).toEqual(['tools'])
  })
})
