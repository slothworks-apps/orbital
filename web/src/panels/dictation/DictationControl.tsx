import type { CSSProperties } from 'react'
import type { DictationPhase } from '../../lib/dictation/control'

/**
 * The mic chip in the composer's hint row, with Done, Record again and
 * Cancel (artboards 83a, 83b-2, 83c). Left of ↶ in the panel's cluster; at
 * the row's end in New session's First prompt (83j).
 *
 * Record again unfolds from behind the mic while the row makes room, and
 * Done opens beside the glyph; the mic, ↶ and Send never move, so a second
 * press lands where the first did. Under 440px of hint row (a narrow panel)
 * and while the session works, Record again keeps only its glyph; Done's word
 * goes under 440px too (83c WIDTHS, 83a WITH THE AGENT'S STOP).
 */

/** 83h: Buttons open. */
const UNFOLD_MS = 260
/** 83h: Idle → listening — the chip's fill, border and ink. */
const LIGHT_MS = 180
/** 83h: the cross-fades. */
const FADE_MS = 160
const EASE = 'cubic-bezier(.2,.8,.2,1)'

/** 83b-2's `opening`: the transitions run with a delay only on the way open, so closing is one movement. */
function unfold(open: boolean) {
  const delay = (ms: number) => (open ? ms : 0)
  return {
    again: `width ${UNFOLD_MS}ms ${EASE}, margin-right ${UNFOLD_MS}ms ${EASE}, opacity ${FADE_MS}ms ease ${delay(40)}ms`,
    glyph: `transform ${UNFOLD_MS}ms ${EASE}`,
    // Done is a little quicker than the row, and fades in after it starts to open.
    done: `width 220ms ${EASE}, margin-left 220ms ${EASE}, opacity 140ms ease ${delay(60)}ms`,
  }
}

export function DictationControl({
  phase,
  ready,
  crowded,
  onMic,
  onAgain,
  onCancel,
}: {
  phase: DictationPhase
  /** The model is on this Mac. Without it the mic rests at .4 and a press says why (83c 6d). */
  ready: boolean
  crowded: boolean
  onMic: () => void
  onAgain: () => void
  onCancel: () => void
}) {
  const listening = phase === 'listening'
  const open = listening || phase === 'inserted'
  const inert = !ready || phase === 'transcribing' || phase === 'cancel'
  const motion = unfold(open)
  const tip = listening
    ? 'Done · stop recording (esc)'
    : phase === 'transcribing'
      ? 'Transcribing'
      : !ready
        ? 'Dictation needs the speech model on this Mac'
        : 'Dictate'

  return (
    <>
      {/* Record again: an arc with a dot, so it cannot be read as ↶ Rewind (83c). Closed it is
          0 wide and tucked 8px (the row's gap) behind the mic. */}
      <button
        type="button"
        tabIndex={open ? 0 : -1}
        aria-hidden={!open || undefined}
        title="Record again"
        aria-label="Record again"
        onClick={onAgain}
        onMouseDown={(e) => e.preventDefault()}
        className={[
          'flex h-[30px] shrink-0 cursor-pointer items-center justify-start overflow-hidden whitespace-nowrap rounded-[7px] border border-line/20 bg-transparent p-0 font-sans fs-12 font-semibold text-ink-500/85 hover:text-ink-100 motion-reduce:!transition-none',
          open
            ? crowded
              ? 'mr-0 w-[30px] opacity-100'
              : 'mr-0 w-[30px] opacity-100 @min-[440px]:w-[108px]'
            : 'pointer-events-none -mr-2 w-0 opacity-0',
        ].join(' ')}
        style={{ transition: motion.again }}
      >
        <span
          className={['flex flex-none items-center motion-reduce:!transition-none', open ? 'translate-x-0' : 'translate-x-4'].join(' ')}
          style={{ transition: motion.glyph }}
        >
          <span className="grid w-7 flex-none place-items-center @min-[440px]:w-[25px]">
            <AgainGlyph />
          </span>
          {!crowded && <span className="-ml-px hidden @min-[440px]:inline">Record again</span>}
        </span>
      </button>

      {/* 83c SEND WHEN DONE: Cancel takes the place Record again has. */}
      {phase === 'cancel' && (
        <button
          type="button"
          onClick={onCancel}
          onMouseDown={(e) => e.preventDefault()}
          className="flex h-[30px] shrink-0 cursor-pointer items-center whitespace-nowrap rounded-[7px] border border-line/30 bg-line/14 px-3 font-sans fs-12 font-semibold text-ink-100 hover:bg-line/20"
        >
          Cancel
        </button>
      )}

      <button
        type="button"
        title={tip}
        aria-label={tip}
        aria-disabled={inert || undefined}
        aria-pressed={listening}
        onClick={onMic}
        // The field keeps its focus and its caret: the text lands where the caret is (83c-2).
        onMouseDown={(e) => e.preventDefault()}
        className={[
          'flex h-[30px] min-w-[30px] shrink-0 items-center justify-center rounded-[7px] border px-2 font-sans fs-12 font-semibold motion-reduce:!transition-none',
          listening ? 'border-accent/70 bg-accent/18 text-accent' : 'border-line/18 bg-transparent text-ink-500/75',
          inert ? 'cursor-default opacity-40' : 'cursor-pointer opacity-100',
        ].join(' ')}
        style={{
          transition: `background-color ${LIGHT_MS}ms ${EASE}, border-color ${LIGHT_MS}ms ${EASE}, color ${LIGHT_MS}ms ${EASE}, opacity ${FADE_MS}ms ease`,
        }}
      >
        <MicGlyph />
        <span
          aria-hidden
          className={[
            'block overflow-hidden whitespace-nowrap text-left text-ink-100 motion-reduce:!transition-none',
            listening ? 'ml-0 w-0 opacity-0 @min-[440px]:ml-[7px] @min-[440px]:w-8 @min-[440px]:opacity-100' : 'ml-0 w-0 opacity-0',
          ].join(' ')}
          style={{ transition: motion.done }}
        >
          Done
        </span>
      </button>
    </>
  )
}

/** The mic, drawn as 83a draws it: a 12 × 14 capsule, cradle and stand in `currentColor`. */
export function MicGlyph() {
  const part = (style: CSSProperties) => <span className="absolute box-border block" style={style} />
  return (
    <span aria-hidden className="relative block h-[14px] w-3 flex-none">
      {part({ left: 3.5, top: 0, width: 5, height: 8, borderRadius: 2.5, border: '1.4px solid currentColor' })}
      {part({
        left: 1.2,
        top: 4.8,
        width: 9.6,
        height: 5.8,
        border: '1.4px solid currentColor',
        borderTop: 0,
        borderRadius: '0 0 4.8px 4.8px',
      })}
      {part({ left: 5.3, top: 10.4, width: 1.4, height: 2.4, background: 'currentColor' })}
      {part({ left: 3.4, top: 12.6, width: 5.2, height: 1.4, borderRadius: 1, background: 'currentColor' })}
    </span>
  )
}

/** Record again's arc with a dot (83c): Rewind's arc, unmirrored, with a dot inside. */
export function AgainGlyph() {
  const mask = 'conic-gradient(from 28deg, transparent 0 62deg, #000 62deg)'
  return (
    <span aria-hidden className="relative block size-[11.5px] flex-none">
      <span
        className="absolute inset-0 box-border block rounded-full border-[1.4px] border-solid border-current"
        style={{ mask, WebkitMask: mask }}
      />
      <span
        className="absolute -right-px -top-px block h-0 w-0 rotate-[128deg] border-x-[2.5px] border-b-[3.6px] border-x-transparent border-b-current"
      />
      <span className="absolute left-1/2 top-1/2 -ml-[1.7px] -mt-[1.7px] block size-[3.4px] rounded-full bg-current" />
    </span>
  )
}
