/**
 * The mic's states in the composer, as one pure step function (artboards
 * 83a–83c, 83j; spec 2026-12-29-voice-dictation-design → Recording, Design).
 * `panels/dictation/useDictation` feeds it events and carries out the
 * effects it returns: the microphone, the Mac's transcriber, the field.
 *
 * What it guarantees, whatever arrives in whatever order:
 *
 * - Nothing is sent without the user's own send, except after send when
 *   done's window ran out; never for a take cut short by an interruption or
 *   by leaving the app, and never after Try again.
 * - The mic is inert while transcribing and in the send window.
 * - Record again replaces the last dictation only while it is untouched:
 *   any edit makes the text the user's, and the control goes.
 * - A result arriving after a reset, or with no field to land in, is dropped.
 */
import type { RecordingEnd } from './recorder'

export type DictationPhase =
  | 'idle'
  | 'listening'
  | 'transcribing'
  | 'inserted'
  /** Send when done's window: the text is in, and goes unless cancelled. */
  | 'cancel'
  | 'nothing'
  | 'failed'
  | 'denied'
  | 'nomodel'
  /**
   * A passing note: the composer moved to another session or directory while
   * a take listened, was transcribed or waited for Try again, and that take
   * was let go. Said, so speech is never lost without a word.
   */
  | 'dropped'

export type DictationState = {
  phase: DictationPhase
  /** This take must not send on its own: it was cut short, or is a Try again. */
  cut: boolean
}

export const IDLE: DictationState = { phase: 'idle', cut: false }

export type DictationEvent =
  /** The mic: start, or Done while listening. `ready`: the model is on this Mac. */
  | { type: 'press'; ready: boolean }
  | { type: 'again' }
  | { type: 'escape' }
  /** The recorder asks for the take to end. */
  | { type: 'ended'; reason: RecordingEnd }
  /**
   * The app went to the background (the phone locked, another app): a take
   * that listens ends cut, one being transcribed is marked cut, the send
   * window is cancelled into the field. Nothing sends on its own after it.
   */
  | { type: 'left' }
  /** The microphone could not be opened. */
  | { type: 'refused' }
  /** The transcriber's answer: the text, or null when no speech was heard. */
  | { type: 'heard'; text: string | null }
  | { type: 'failed'; reason: 'not_ready' | 'failed' }
  | { type: 'retry' }
  /** A recording kept from before is waiting (the phone's, through a restart): Try again can take it. */
  | { type: 'restore' }
  /** Cancel in send when done's window. */
  | { type: 'cancel' }
  | { type: 'window-elapsed' }
  /** A passing note (nothing heard, no model) has been read. */
  | { type: 'note-elapsed' }
  /** The field changed by anything but dictation: typing, a paste, a send that cleared it. */
  | { type: 'edited' }
  /**
   * Everything stops: another session, the switch off, the composer gone.
   * `moved`: the composer now shows another session or directory, so a take
   * it lets go is said (`dropped`).
   */
  | { type: 'reset'; moved?: boolean }

export type DictationEffect =
  /** Remember where the text will land: the caret now. */
  | { type: 'capture-landing' }
  | { type: 'warm' }
  | { type: 'open-mic' }
  | { type: 'restart-mic' }
  /** Stop the microphone and transcribe what it heard. */
  | { type: 'stop-mic' }
  | { type: 'cancel-mic' }
  /** Transcribe the kept recording again. */
  | { type: 'retranscribe' }
  | { type: 'drop-recording' }
  | { type: 'insert'; text: string }
  | { type: 'remove-last' }
  | { type: 'send' }
  | { type: 'start-window' }
  | { type: 'clear-window' }
  | { type: 'start-note-timer' }
  /** Forget the landing place, the last range and the tint in the field. */
  | { type: 'clear-field' }

export type DictationContext = {
  /** Send when done is on, and this mount sends (New session's First prompt never does). */
  autoSend: boolean
  /** A field is there to take the text. Without one the text is dropped: nothing lands, nothing sends. */
  hasField: boolean
}

export type DictationStep = {
  state: DictationState
  effects: DictationEffect[]
  /** The control used the key: esc goes no further. */
  consumed: boolean
}

const fx = (...types: Exclude<DictationEffect['type'], 'insert'>[]): DictationEffect[] =>
  types.map((type) => ({ type }))

function to(phase: DictationPhase, effects: DictationEffect[] = [], cut = false, consumed = false): DictationStep {
  return { state: { phase, cut }, effects, consumed }
}

export function step(state: DictationState, event: DictationEvent, ctx: DictationContext): DictationStep {
  const { phase } = state
  const stay: DictationStep = { state, effects: [], consumed: false }
  const listen = (...before: DictationEffect[]) => to('listening', [...before, ...fx('capture-landing', 'warm', 'open-mic')])

  switch (event.type) {
    case 'press':
      if (phase === 'listening') return to('transcribing', fx('stop-mic'))
      if (phase === 'transcribing' || phase === 'cancel') return stay
      if (!event.ready) return to('nomodel', fx(...(phase === 'failed' ? (['drop-recording'] as const) : []), 'start-note-timer'))
      return phase === 'failed' ? listen(...fx('drop-recording')) : listen()

    case 'again':
      if (phase === 'listening') return { state, effects: fx('restart-mic'), consumed: false }
      if (phase === 'inserted') return listen(...fx('remove-last'))
      return stay

    case 'escape':
      if (phase === 'listening') return to('transcribing', fx('stop-mic'), state.cut, true)
      if (phase === 'cancel') return to('inserted', fx('clear-window'), false, true)
      return stay

    case 'ended':
      if (phase !== 'listening') return stay
      return to('transcribing', fx('stop-mic'), event.reason === 'interrupted')

    case 'left':
      if (phase === 'listening') return to('transcribing', fx('stop-mic'), true)
      if (phase === 'transcribing') return to('transcribing', [], true)
      if (phase === 'cancel') return to('inserted', fx('clear-window'))
      return stay

    case 'refused':
      // Also after Done: a press can come before the microphone has answered.
      return phase === 'listening' || phase === 'transcribing' ? to('denied') : stay

    case 'heard': {
      if (phase !== 'transcribing') return stay
      const text = event.text?.trim() ?? ''
      if (!text) return to('nothing', fx('start-note-timer'))
      if (!ctx.hasField) return to('idle', fx('clear-field'))
      const insert: DictationEffect = { type: 'insert', text }
      if (ctx.autoSend && !state.cut) return to('cancel', [insert, ...fx('start-window')])
      return to('inserted', [insert])
    }

    case 'failed':
      if (phase !== 'transcribing') return stay
      return event.reason === 'not_ready' ? to('nomodel', fx('drop-recording', 'start-note-timer')) : to('failed')

    case 'retry':
      return phase === 'failed' ? to('transcribing', fx('retranscribe'), true) : stay

    case 'restore':
      return phase === 'idle' || phase === 'nothing' || phase === 'denied' || phase === 'nomodel' || phase === 'dropped' ? to('failed') : stay

    case 'cancel':
      return phase === 'cancel' ? to('inserted', fx('clear-window')) : stay

    case 'window-elapsed':
      return phase === 'cancel' ? to('idle', fx('send')) : stay

    case 'note-elapsed':
      return phase === 'nothing' || phase === 'nomodel' || phase === 'dropped' ? to('idle') : stay

    case 'edited':
      if (phase === 'cancel') return to('idle', fx('clear-window'))
      if (phase === 'inserted' || phase === 'nothing' || phase === 'denied' || phase === 'nomodel' || phase === 'dropped') return to('idle')
      if (phase === 'failed') return to('idle', fx('drop-recording'))
      return stay

    case 'reset': {
      const lost = event.moved === true && (phase === 'listening' || phase === 'transcribing' || phase === 'failed')
      return lost
        ? to('dropped', fx('cancel-mic', 'clear-window', 'drop-recording', 'clear-field', 'start-note-timer'))
        : to('idle', fx('cancel-mic', 'clear-window', 'drop-recording', 'clear-field'))
    }
  }
}
