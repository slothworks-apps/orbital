import type { CSSProperties, ReactNode } from 'react'
import type { PhoneDictation } from './usePhoneDictation'

/**
 * Dictation on the phone's session screen and in New session's First
 * prompt (artboards 83d, 83e, 83j): the mic in Send's place, sized for a
 * thumb — 64 px, 52 px while the keyboard is up — with Record again and Send
 * as large beside it; the grey mic that explains itself; the card of a
 * recording that was not sent. Tap and tap, never hold.
 */

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

/** 83h: idle → listening, the mic's fill, border and ink. */
const LIGHT = 'background-color 180ms cubic-bezier(.2,.8,.2,1), border-color 180ms cubic-bezier(.2,.8,.2,1), color 180ms cubic-bezier(.2,.8,.2,1), opacity 160ms ease'

type Size = 'big' | 'small'
const px = (size: Size) => (size === 'big' ? 64 : 52)

/** 83d: the mic disc. Accent and faintly filled when it can be tapped, lit while listening, outlined grey otherwise. */
export function MicButton({ d, size, label }: { d: PhoneDictation; size: Size; label?: string }) {
  const listening = d.phase === 'listening'
  const grey = d.mic.kind === 'off' || d.mic.kind === 'resting' || d.phase === 'transcribing' || d.phase === 'cancel'
  const tone = listening
    ? 'border-accent/70 bg-accent/22 text-accent'
    : grey
      ? 'border-line/16 bg-transparent text-ink-900/45'
      : 'border-accent/45 bg-accent/10 text-accent'
  const name =
    label ??
    (listening
      ? 'Done'
      : d.phase === 'transcribing'
        ? 'Transcribing'
        : d.mic.kind === 'off'
          ? 'Dictation unavailable here'
          : d.mic.kind === 'resting'
            ? 'A recording waits'
            : 'Dictate')
  return (
    <button
      type="button"
      aria-label={name}
      aria-pressed={listening}
      aria-disabled={d.phase === 'transcribing' || d.mic.kind === 'resting' || undefined}
      onClick={d.onMic}
      // Keeps the field focused, so the keyboard stays up and the caret where it was (83d, 83c-2).
      onPointerDown={(e) => e.preventDefault()}
      className={`grid shrink-0 place-items-center rounded-full border-[1.5px] p-0 motion-reduce:!transition-none ${tone}`}
      style={{ width: px(size), height: px(size), transition: LIGHT }}
    >
      <MicGlyph size={size} />
    </button>
  )
}

const wide = (size: Size) =>
  `flex min-w-0 flex-1 items-center justify-center gap-[7px] whitespace-nowrap p-0 fs-15 font-bold ${size === 'big' ? 'rounded-[18px]' : 'rounded-[16px]'}`
const quiet = 'border border-line/24 bg-line/6 text-ink-100'

function AgainButton({ d, size, round = false }: { d: PhoneDictation; size: Size; round?: boolean }) {
  return (
    <button
      type="button"
      aria-label="Record again"
      onClick={d.onAgain}
      onPointerDown={(e) => e.preventDefault()}
      className={round ? `grid shrink-0 place-items-center rounded-full ${quiet}` : `${wide(size)} ${quiet}`}
      style={round ? { width: px(size), height: px(size) } : { height: px(size) }}
    >
      <AgainGlyph />
      {!round && 'Record again'}
    </button>
  )
}

function WideSend({ size, onSend, disabled, label = 'Send ↑' }: { size: Size; onSend(): void; disabled: boolean; label?: string }) {
  return (
    <button
      type="button"
      onClick={onSend}
      disabled={disabled}
      className={`${wide(size)} border-0 bg-accent text-space-deep disabled:opacity-35`}
      style={{ height: px(size) }}
    >
      {label}
    </button>
  )
}

/** The round Send of the keyboard rows (83d IDLE · KEYBOARD OPEN), the composer's own disc. */
function DiscSend({ onSend, disabled }: { onSend(): void; disabled: boolean }) {
  return (
    <button
      type="button"
      aria-label="Send"
      onClick={onSend}
      disabled={disabled}
      onPointerDown={(e) => e.preventDefault()}
      className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-accent fs-18 font-bold text-space-deep disabled:opacity-35"
    >
      ↑
    </button>
  )
}

function State({ d, fixed, mono = 13 }: { d: PhoneDictation; fixed?: boolean; mono?: 12 | 13 }) {
  return (
    <div className={`flex flex-col justify-center gap-[3px] pl-1 ${fixed ? 'w-28 flex-none' : 'min-w-0 flex-1'}`}>
      <span className="fs-14.5 font-semibold">{d.phase === 'listening' ? 'listening' : 'transcribing…'}</span>
      {d.phase === 'listening' && <span className={`font-mono text-ink-500/80 ${mono === 13 ? 'fs-13' : 'fs-12'}`}>{mmss(d.seconds)}</span>}
    </div>
  )
}

/**
 * The session screen's row while dictation is shown (83d): what the phase
 * puts in Send's place. `rest` is the composer's own left side (photos,
 * slash, Stop), kept while nothing is being dictated.
 */
export function DictationRow({
  d,
  keyboard,
  canSend,
  onSend,
  rest,
}: {
  d: PhoneDictation
  /** The field has the keyboard: every part at 52 px (83d IDLE · KEYBOARD OPEN, 83e LISTENING · KEYBOARD OPEN). */
  keyboard: boolean
  canSend: boolean
  onSend(): void
  rest: ReactNode
}) {
  const size: Size = keyboard ? 'small' : 'big'
  const send = () => {
    if (!d.guarded()) onSend()
  }
  const row = (children: ReactNode) => <div className="mt-3 flex items-center gap-2.5">{children}</div>

  switch (d.phase) {
    case 'listening':
      return keyboard
        ? row(
            <>
              <AgainButton d={d} size="small" round />
              <State d={d} mono={12} />
              <MicButton d={d} size="small" />
              <DiscSend onSend={send} disabled={!canSend} />
            </>,
          )
        : row(
            <>
              <State d={d} fixed />
              <AgainButton d={d} size="big" />
              <MicButton d={d} size="big" />
            </>,
          )
    case 'transcribing':
      return row(
        <>
          <State d={d} />
          <MicButton d={d} size={size} />
        </>,
      )
    case 'inserted':
      return row(
        <>
          <AgainButton d={d} size={size} />
          <MicButton d={d} size={size} label="Add more" />
          <WideSend size={size} onSend={send} disabled={!canSend} />
        </>,
      )
    case 'cancel':
      // 83d SEND WHEN DONE: Cancel is the big one; cancelled, the row is the one before.
      return row(
        <>
          <button type="button" onClick={d.onCancel} className={`${wide('big')} ${quiet} flex-[2]`} style={{ height: px('big') }}>
            Cancel
          </button>
          <button type="button" onClick={onSend} className={`${wide('big')} border border-line/24 bg-transparent text-ink-100`} style={{ height: px('big') }}>
            Send now
          </button>
        </>,
      )
    default:
      // At rest: with nothing to send the mic takes Send's place; with a draft, mic and a wide
      // Send; with the keyboard up, the mic at 52 px beside the round Send (83d).
      return (
        <div className="mt-1 flex items-center gap-0.5">
          {rest}
          <span className="ml-1.5 flex items-center gap-2.5">
            <MicButton d={d} size={size} />
            {keyboard ? (
              <DiscSend onSend={send} disabled={!canSend} />
            ) : canSend ? (
              <span className="flex w-32">
                <WideSend size="big" onSend={send} disabled={false} />
              </span>
            ) : null}
          </span>
        </div>
      )
  }
}

/** 83e: why the mic is grey, a refusal, the send window, a take cut by leaving — above the field. */
export function DictationLine({ d }: { d: PhoneDictation }) {
  if (!d.line) return null
  return (
    <div role="status" className="px-1 pb-[9px] fs-13 leading-[1.5] text-ink-400/90">
      {d.line.text}
      {d.line.retry && (
        <>
          {' '}
          <button type="button" onClick={d.onRetry} className="border-0 bg-transparent p-0 font-semibold text-sky">
            Try again
          </button>
        </>
      )}
      {d.line.act && <div className="fs-12.5 text-ink-900/75">{d.line.act}</div>}
    </div>
  )
}

/** 83e RECORDING NOT SENT: neutral, attached to the composer; it waits until the user picks. */
export function UnsentCard({ d }: { d: PhoneDictation }) {
  const kept = d.kept
  if (!kept || d.phase === 'transcribing') return null
  const button = 'flex h-12 min-w-0 flex-1 items-center justify-center rounded-[12px] border border-line/24 fs-15 font-bold text-ink-100'
  return (
    <div className="mb-2.5 flex flex-col gap-2.5 rounded-[14px] border border-line/18 bg-space/50 p-3">
      <div className="flex items-center gap-2.5">
        <span className="text-ink-500/80">
          <MicGlyph size="card" />
        </span>
        <span className="flex-1 fs-14 font-semibold">Recording, not sent</span>
        <span className="font-mono fs-11.5 text-ink-900/60">{mmss(kept.seconds)}</span>
      </div>
      <div className="fs-12.5 leading-[1.5] text-ink-600/80">
        {kept.why === 'failed' ? `${d.machineName} couldn’t transcribe it.` : `${d.machineName} couldn’t be reached.`} It stays on this
        phone until you pick.
      </div>
      <div className="flex gap-2">
        <button type="button" onClick={d.onRetry} className={`${button} bg-line/6`}>
          Try again
        </button>
        <button type="button" onClick={d.onDiscard} className={`${button} bg-transparent`}>
          Discard
        </button>
      </div>
    </div>
  )
}

/**
 * 83j: the First prompt's mic, 52 px, with Record again unfolding from
 * behind it while listening and after the text lands. Never starts the
 * session: Start is the user's to tap.
 */
export function FirstPromptMic({ d }: { d: PhoneDictation }) {
  const open = d.phase === 'listening' || d.phase === 'inserted'
  return (
    <span className="ml-auto flex items-center gap-2.5">
      {(d.phase === 'listening' || d.phase === 'transcribing') && (
        <span className="font-mono fs-12 text-ink-500/80">
          {d.phase === 'listening' ? `listening ${mmss(d.seconds)}` : 'transcribing…'}
        </span>
      )}
      {open && <AgainButton d={d} size="small" round />}
      <MicButton d={d} size="small" />
    </span>
  )
}

/** The mic as 83d draws it, at the disc's size: capsule, cradle and stand in `currentColor`. */
function MicGlyph({ size }: { size: Size | 'card' }) {
  // 83d: 26 px tall in the 64 px disc, 21 px in the 52 px one, 18 px on the card; the parts scale with it.
  const h = size === 'big' ? 26 : size === 'small' ? 21 : 18
  const k = h / 26
  const n = (v: number) => v * k
  const stroke = n(2.6)
  const part = (style: CSSProperties) => <span className="absolute box-border block" style={style} />
  return (
    <span aria-hidden className="relative block flex-none" style={{ width: n(22.29), height: h }}>
      {part({ left: n(6.5), top: 0, width: n(9.29), height: n(14.86), borderRadius: n(4.64), border: `${stroke}px solid currentColor` })}
      {part({
        left: n(2.23),
        top: n(8.91),
        width: n(17.83),
        height: n(10.77),
        border: `${stroke}px solid currentColor`,
        borderTop: 0,
        borderRadius: `0 0 ${n(8.91)}px ${n(8.91)}px`,
      })}
      {part({ left: n(9.84), top: n(19.31), width: stroke, height: n(4.46), background: 'currentColor' })}
      {part({ left: n(6.31), top: n(23.4), width: n(9.66), height: stroke, borderRadius: 1, background: 'currentColor' })}
    </span>
  )
}

/** Record again's arc with a dot, at the phone's 16 px (83d). */
function AgainGlyph() {
  const mask = 'conic-gradient(from 28deg, transparent 0 62deg, #000 62deg)'
  return (
    <span aria-hidden className="relative block size-4 flex-none">
      <span className="absolute inset-0 box-border block rounded-full border-[1.9px] border-solid border-current" style={{ mask, WebkitMask: mask }} />
      <span className="absolute -right-px -top-px block h-0 w-0 rotate-[128deg] border-x-[3.5px] border-b-[5px] border-x-transparent border-b-current" />
      <span className="absolute left-1/2 top-1/2 -ml-[2.4px] -mt-[2.4px] block size-[4.7px] rounded-full bg-current" />
    </span>
  )
}
