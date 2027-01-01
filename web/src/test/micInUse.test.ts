import { expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'

const allowed = vi.hoisted(() => ({ now: false }))
vi.mock('../lib/dictation/recorder', () => ({
  startRecording: async () => {
    if (!allowed.now) throw new DOMException('no', 'NotAllowedError')
    return { level: () => 0, stop: async () => null, restart: () => {}, cancel: () => {}, elapsedMs: () => 0 }
  },
}))

import { micInUse, useDictationCore } from '../panels/dictation/useDictationCore'

const mount = () => renderHook(() =>
  useDictationCore({
    scope: 's1', shown: true, autoSend: false, endOnPauseMs: null, field: { insert: () => {} },
    backend: { transcribe: async () => ({ kind: 'failed' }), warm: () => {} },
  }))

// Houston listens by itself only while nothing else records, so a refused take must not count as one.
it('counts a take while it records, and not one whose microphone was refused', async () => {
  const { result } = mount()
  await act(async () => void result.current.dispatch({ type: 'press', ready: true }))
  expect(result.current.state.phase).toBe('denied')
  expect(micInUse()).toBe(false)

  allowed.now = true
  await act(async () => void result.current.dispatch({ type: 'press', ready: true }))
  expect(micInUse()).toBe(true)
  await act(async () => void result.current.dispatch({ type: 'press', ready: true }))
  expect(micInUse()).toBe(false)
})
