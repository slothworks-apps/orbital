import { describe, expect, it } from 'vitest'
import {
  IDLE,
  step,
  type DictationContext,
  type DictationEffect,
  type DictationEvent,
  type DictationState,
} from '../lib/dictation/control'
import { insertDictated } from '../lib/dictation/insert'

const INSERT: DictationContext = { autoSend: false, hasField: true }
const SEND: DictationContext = { autoSend: true, hasField: true }

/** The state after `events` from idle, and every effect they asked for, in order. */
function run(events: DictationEvent[], ctx: DictationContext = INSERT, from: DictationState = IDLE) {
  let state = from
  const effects: DictationEffect[] = []
  for (const event of events) {
    const next = step(state, event, ctx)
    state = next.state
    effects.push(...next.effects)
  }
  return { state, effects, types: effects.map((e) => e.type) }
}

describe('dictation control', () => {
  it('a press listens: the landing place is remembered, the model warmed and the microphone opened', () => {
    const { state, types } = run([{ type: 'press', ready: true }])
    expect(state.phase).toBe('listening')
    expect(types).toEqual(['capture-landing', 'warm', 'open-mic'])
  })

  it('a press without the model on this Mac says so and opens nothing', () => {
    const { state, types } = run([{ type: 'press', ready: false }])
    expect(state.phase).toBe('nomodel')
    expect(types).toEqual(['start-note-timer'])
  })

  it('a send while listening leaves the recording alone; the text then lands in the emptied composer', () => {
    const { state, types, effects } = run([
      { type: 'press', ready: true },
      // The send clears the composer: to the control that is an edit it did not make.
      { type: 'edited' },
      { type: 'press', ready: true },
      { type: 'heard', text: 'Ještě přidej test.' },
    ])
    expect(state.phase).toBe('inserted')
    expect(types).not.toContain('cancel-mic')
    expect(types).not.toContain('send')
    expect(effects).toContainEqual({ type: 'insert', text: 'Ještě přidej test.' })
    // The landing place went with the text it was in: after the (empty) draft.
    expect(insertDictated('', null, 'Ještě přidej test.').doc).toBe('Ještě přidej test.')
  })

  it('send when done waits for its window, and Cancel keeps the text in the composer', () => {
    const listening = run([{ type: 'press', ready: true }, { type: 'press', ready: true }], SEND)
    const heard = step(listening.state, { type: 'heard', text: 'Hotovo.' }, SEND)
    expect(heard.state.phase).toBe('cancel')
    expect(heard.effects.map((e) => e.type)).toEqual(['insert', 'start-window'])

    const cancelled = step(heard.state, { type: 'cancel' }, SEND)
    expect(cancelled.state.phase).toBe('inserted')
    expect(cancelled.effects.map((e) => e.type)).toEqual(['clear-window'])
    // A window that fires late after the cancel sends nothing.
    expect(step(cancelled.state, { type: 'window-elapsed' }, SEND).effects).toEqual([])

    const sent = step(heard.state, { type: 'window-elapsed' }, SEND)
    expect(sent.state.phase).toBe('idle')
    expect(sent.effects.map((e) => e.type)).toEqual(['send'])
  })

  it('typing or esc in the send window keeps the text and sends nothing', () => {
    const inWindow = run([{ type: 'press', ready: true }, { type: 'press', ready: true }, { type: 'heard', text: 'x' }], SEND).state
    const typed = step(inWindow, { type: 'edited' }, SEND)
    expect(typed.state.phase).toBe('idle')
    expect(typed.effects.map((e) => e.type)).toEqual(['clear-window'])
    const esc = step(inWindow, { type: 'escape' }, SEND)
    expect(esc.consumed).toBe(true)
    expect(esc.state.phase).toBe('inserted')
  })

  it('a recording cut short by an interruption, and Try again, never send on their own', () => {
    const cut = run(
      [{ type: 'press', ready: true }, { type: 'ended', reason: 'interrupted' }, { type: 'heard', text: 'x' }],
      SEND,
    )
    expect(cut.state.phase).toBe('inserted')
    expect(cut.types).not.toContain('start-window')

    const retried = run(
      [{ type: 'press', ready: true }, { type: 'press', ready: true }, { type: 'failed', reason: 'failed' }, { type: 'retry' }, { type: 'heard', text: 'x' }],
      SEND,
    )
    expect(retried.types).toContain('retranscribe')
    expect(retried.state.phase).toBe('inserted')
    expect(retried.types).not.toContain('start-window')
  })

  it('a recording kept from before (the phone, after a restart) is taken back as failed: Try again transcribes it and never sends', () => {
    const restored = run([{ type: 'restore' }, { type: 'retry' }, { type: 'heard', text: 'x' }], SEND)
    expect(restored.types).toEqual(['retranscribe', 'insert'])
    expect(restored.state.phase).toBe('inserted')
    // Only from rest: a take under way is not replaced by an old one.
    const busy = run([{ type: 'press', ready: true }, { type: 'restore' }])
    expect(busy.state.phase).toBe('listening')
  })

  it('leaving the app never lets a take send on its own: while listening, transcribing or in the send window', () => {
    const listening = run([{ type: 'press', ready: true }, { type: 'left' }, { type: 'heard', text: 'x' }], SEND)
    expect(listening.types).toEqual(['capture-landing', 'warm', 'open-mic', 'stop-mic', 'insert'])
    expect(listening.state.phase).toBe('inserted')

    // Done, then the phone went to the background before the text came back.
    const transcribing = run(
      [{ type: 'press', ready: true }, { type: 'press', ready: true }, { type: 'left' }, { type: 'heard', text: 'x' }],
      SEND,
    )
    expect(transcribing.types).not.toContain('start-window')
    expect(transcribing.state.phase).toBe('inserted')

    // In the window: cancelled into the field, as Cancel would.
    const inWindow = run(
      [{ type: 'press', ready: true }, { type: 'press', ready: true }, { type: 'heard', text: 'x' }, { type: 'left' }],
      SEND,
    )
    expect(inWindow.state.phase).toBe('inserted')
    expect(inWindow.types.at(-1)).toBe('clear-window')
    expect(inWindow.types).not.toContain('send')

    expect(run([{ type: 'left' }]).state).toEqual(IDLE)
  })

  it('a pause or the length limit ends a take the way a tap does', () => {
    const paused = run([{ type: 'press', ready: true }, { type: 'ended', reason: 'pause' }, { type: 'heard', text: 'x' }], SEND)
    expect(paused.types).toContain('stop-mic')
    expect(paused.state.phase).toBe('cancel')
  })

  it('esc ends listening; a second esc is not the control’s', () => {
    const listening = run([{ type: 'press', ready: true }]).state
    const first = step(listening, { type: 'escape' }, INSERT)
    expect(first.consumed).toBe(true)
    expect(first.state.phase).toBe('transcribing')
    expect(first.effects.map((e) => e.type)).toEqual(['stop-mic'])
    const second = step(first.state, { type: 'escape' }, INSERT)
    expect(second.consumed).toBe(false)
    expect(second.effects).toEqual([])
    expect(step(IDLE, { type: 'escape' }, INSERT).consumed).toBe(false)
  })

  it('nothing heard inserts nothing, says so, and goes back to rest', () => {
    const { state, types } = run([{ type: 'press', ready: true }, { type: 'press', ready: true }, { type: 'heard', text: null }])
    expect(state.phase).toBe('nothing')
    expect(types).not.toContain('insert')
    expect(types).toContain('start-note-timer')
    expect(step(state, { type: 'note-elapsed' }, INSERT).state.phase).toBe('idle')
    expect(run([{ type: 'press', ready: true }, { type: 'press', ready: true }, { type: 'heard', text: '   ' }]).state.phase).toBe('nothing')
  })

  it('Record again starts over while listening, and replaces the last dictation once inserted', () => {
    const listening = run([{ type: 'press', ready: true }]).state
    const over = step(listening, { type: 'again' }, INSERT)
    expect(over.state.phase).toBe('listening')
    expect(over.effects.map((e) => e.type)).toEqual(['restart-mic'])

    const inserted = run([{ type: 'press', ready: true }, { type: 'press', ready: true }, { type: 'heard', text: 'x' }]).state
    const again = step(inserted, { type: 'again' }, INSERT)
    expect(again.state.phase).toBe('listening')
    expect(again.effects.map((e) => e.type)).toEqual(['remove-last', 'capture-landing', 'warm', 'open-mic'])
    // Once the text was edited Record again is gone, and the mic adds instead.
    const edited = step(inserted, { type: 'edited' }, INSERT).state
    expect(step(edited, { type: 'again' }, INSERT).effects).toEqual([])
  })

  it('the mic is inert while transcribing and in the send window', () => {
    const transcribing = run([{ type: 'press', ready: true }, { type: 'press', ready: true }]).state
    expect(transcribing.phase).toBe('transcribing')
    expect(step(transcribing, { type: 'press', ready: true }, INSERT).effects).toEqual([])
  })

  it('a refused microphone says so; the next press tries again', () => {
    const denied = run([{ type: 'press', ready: true }, { type: 'refused' }]).state
    expect(denied.phase).toBe('denied')
    expect(step(denied, { type: 'press', ready: true }, INSERT).state.phase).toBe('listening')
    // Done pressed before the microphone answered, and then it refused.
    expect(run([{ type: 'press', ready: true }, { type: 'press', ready: true }, { type: 'refused' }]).state.phase).toBe('denied')
  })

  it('a reset drops the recording and the window, whatever the phase', () => {
    const listening = run([{ type: 'press', ready: true }]).state
    const reset = step(listening, { type: 'reset' }, INSERT)
    expect(reset.state).toEqual(IDLE)
    expect(reset.effects.map((e) => e.type)).toEqual(['cancel-mic', 'clear-window', 'drop-recording', 'clear-field'])
  })

  it('a move to another session that lets a take go says so, and the note passes', () => {
    const listening = run([{ type: 'press', ready: true }]).state
    const moved = step(listening, { type: 'reset', moved: true }, INSERT)
    expect(moved.state.phase).toBe('dropped')
    expect(moved.effects.map((e) => e.type)).toEqual(['cancel-mic', 'clear-window', 'drop-recording', 'clear-field', 'start-note-timer'])
    expect(step(moved.state, { type: 'note-elapsed' }, INSERT).state).toEqual(IDLE)
    // Nothing at stake, nothing said.
    const inserted = run([{ type: 'press', ready: true }, { type: 'press', ready: true }, { type: 'heard', text: 'ahoj' }]).state
    expect(step(inserted, { type: 'reset', moved: true }, INSERT).state).toEqual(IDLE)
  })

  it('text with no field to land in is dropped: nothing inserted, nothing sent', () => {
    const transcribing = run([{ type: 'press', ready: true }, { type: 'press', ready: true }], SEND).state
    const gone = step(transcribing, { type: 'heard', text: 'Hotovo.' }, { autoSend: true, hasField: false })
    expect(gone.state.phase).toBe('idle')
    expect(gone.effects.map((e) => e.type)).toEqual(['clear-field'])
  })

  it('a result that arrives after a reset is dropped', () => {
    expect(step(IDLE, { type: 'heard', text: 'late' }, INSERT).effects).toEqual([])
  })
})
