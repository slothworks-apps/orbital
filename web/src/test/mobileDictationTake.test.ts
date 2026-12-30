import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { Editor } from '@tiptap/core'
import { composerSchemaExtensions } from '../lib/composerMarkdown'
import { dictationFieldExtension } from '../lib/dictation/field'
import type { TranscribeAnswer } from '../lib/dictation/api'
import type { RecordingOptions } from '../lib/dictation/recorder'

/** The microphone, faked: every take hands back the same WAV; `onEnd` is kept so a test can end a take. */
const mic = vi.hoisted(() => ({ onEnd: null as RecordingOptions['onEnd'] | null }))
vi.mock('../lib/dictation/recorder', () => ({
  startRecording: (options: RecordingOptions) => {
    mic.onEnd = options.onEnd
    return Promise.resolve({
      level: () => 0,
      stop: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/wav' }),
      restart: () => {},
      cancel: () => {},
      elapsedMs: () => 0,
    })
  },
}))
vi.mock('@capacitor/filesystem', () => ({ Directory: { Data: 'DATA' }, Filesystem: {} }))
vi.mock('@capacitor/preferences', () => ({ Preferences: {} }))

import { useDictationCore } from '../panels/dictation/useDictationCore'
import { createKeptRecording, sessionKeeper, type KeptIO } from '../mobile/dictation/keptRecording'

/**
 * A phone take end to end through `useDictationCore`, with the phone's
 * keeper (`sessionKeeper`) over a fake disk: what is kept when a send fails, and what Try
 * again and Discard do with it (spec 2026-12-29-voice-dictation-design §
 * Phone; artboard 83e).
 */

let editor: Editor | null = null
afterEach(() => {
  editor?.destroy()
  editor = null
})

function disk(): { io: KeptIO; files: Map<string, Uint8Array> } {
  const prefs = new Map<string, string>()
  const files = new Map<string, Uint8Array>()
  return {
    files,
    io: {
      getPref: async (k) => prefs.get(k) ?? null,
      setPref: async (k, v) => void prefs.set(k, v),
      removePref: async (k) => void prefs.delete(k),
      writeFile: async (p, b) => void files.set(p, b),
      readFile: async (p) => files.get(p) ?? null,
      deleteFile: async (p) => void files.delete(p),
    },
  }
}

const flush = () => act(async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
  await new Promise((r) => setTimeout(r, 0))
})

function mount(answers: TranscribeAnswer[], kept: ReturnType<typeof createKeptRecording>) {
  const onSend = vi.fn()
  const transcribe = vi.fn(async () => answers.shift() ?? { kind: 'failed' as const })
  const hook = renderHook(() =>
    useDictationCore({
      scope: 's1',
      shown: true,
      autoSend: true,
      endOnPauseMs: null,
      onSend,
      backend: { transcribe, warm: () => {} },
      keeper: sessionKeeper(kept, () => 's1', () => 'unreached'),
    }),
  )
  editor = new Editor({ extensions: [...composerSchemaExtensions(), dictationFieldExtension()], content: 'draft', contentType: 'markdown' })
  act(() => hook.result.current.attach(editor))
  return { hook, onSend, transcribe }
}

describe('a phone take', () => {
  it('that cannot be sent is kept, through a reload; Try again puts it in the field and never sends it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const { io, files } = disk()
      const kept = createKeptRecording(io)
      const { hook, onSend } = mount([{ kind: 'failed' }, { kind: 'text', text: 'ahoj' }], kept)

      act(() => void hook.result.current.dispatch({ type: 'press', ready: true }))
      await flush()
      act(() => void hook.result.current.dispatch({ type: 'press', ready: true }))
      await flush()
      expect(hook.result.current.state.phase).toBe('failed')
      expect(files.size).toBe(1)
      expect((await createKeptRecording(io).load())?.sessionId).toBe('s1')

      // Typing leaves the kept recording alone: only Try again or Discard decide.
      act(() => void hook.result.current.dispatch({ type: 'edited' }))
      expect(files.size).toBe(1)

      act(() => {
        hook.result.current.dispatch({ type: 'restore' })
        hook.result.current.dispatch({ type: 'retry' })
      })
      await flush()
      expect(editor?.getText()).toContain('ahoj')
      expect(hook.result.current.state.phase).toBe('inserted')
      await act(async () => {
        vi.advanceTimersByTime(10_000)
      })
      expect(onSend).not.toHaveBeenCalled()
      // Transcribed, it goes.
      expect(files.size).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('kept through a Try again the Mac is not ready for, and through one that cannot reach it', async () => {
    const { io, files } = disk()
    const kept = createKeptRecording(io)
    const { hook } = mount([{ kind: 'failed' }, { kind: 'not_ready' }, { kind: 'failed' }], kept)
    act(() => void hook.result.current.dispatch({ type: 'press', ready: true }))
    await flush()
    act(() => void hook.result.current.dispatch({ type: 'press', ready: true }))
    await flush()
    expect(files.size).toBe(1)
    for (let i = 0; i < 2; i++) {
      act(() => {
        hook.result.current.dispatch({ type: 'restore' })
        hook.result.current.dispatch({ type: 'retry' })
      })
      await flush()
      expect(files.size).toBe(1)
    }
  })

  it('that ends because the app was left is inserted and not sent, even with send when done', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const kept = createKeptRecording(disk().io)
      const { hook, onSend } = mount([{ kind: 'text', text: 'cut here' }], kept)
      act(() => void hook.result.current.dispatch({ type: 'press', ready: true }))
      await flush()
      act(() => mic.onEnd?.('interrupted'))
      await flush()
      expect(editor?.getText()).toContain('cut here')
      await act(async () => {
        vi.advanceTimersByTime(10_000)
      })
      expect(onSend).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a normal take with send when done goes after its window', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const kept = createKeptRecording(disk().io)
      const { hook, onSend } = mount([{ kind: 'text', text: 'go' }], kept)
      act(() => void hook.result.current.dispatch({ type: 'press', ready: true }))
      await flush()
      act(() => void hook.result.current.dispatch({ type: 'press', ready: true }))
      await flush()
      expect(hook.result.current.state.phase).toBe('cancel')
      await act(async () => {
        vi.advanceTimersByTime(10_000)
      })
      expect(onSend).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})
