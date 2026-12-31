import { swatch } from '../lib/palette'
import type { SessionDelivery } from '@orbital/shared/delivery'
import { doneLabel, type SessionStateKey } from '../lib/types'
import { OFFLINE_STATE_INK, stateBorder, stateColor, stateDot, stateWord, stillDot } from '../lib/stateStyle'
import { PROVIDER_INK } from './ProviderMark'
import { StateDot } from './StateDot'
import type { SubagentTaskState } from '../lib/subagentPanel'

export type BadgeProps =
  | {
      variant: 'status'
      /** Which state to show (`sessionStateKey`) — its word, colour and dot follow from it. */
      state: SessionStateKey
      /**
       * How many subagents a WAITING session waits on
       * (`awaitingSubagentCount`), for the word's grammar. Ignored for every
       * other state.
       */
      awaiting?: number
      /**
       * A harness gate waits for the user (`gateWaits`): NEEDS INPUT reads
       * NEEDS YOUR OK, its dot steady (canvas 30a-d).
       */
      gate?: boolean
      /**
       * The device the session runs on is offline: the state keeps its last
       * value, dated by this (`stateAsOf`, `AS OF 12 MIN AGO`), in the muted
       * ink with its dot at half and still (canvas 50f `fState`).
       */
      asOf?: string | null
      /**
       * What a NEEDS INPUT session waits for, after its word: `LOG IN TO
       * WORK PROFILE` (canvas 62d, `loginWaitLabels`). A label, not a state
       * (ADR what-a-session-waits-for-is-a-label).
       */
      waitsFor?: string | null
      /** The pull request a DONE session handed over in: `DONE · PR`. A label, like `waitsFor`. */
      delivery?: SessionDelivery
    }
  | {
      /**
       * The header's state chip while the session compacts its context
       * (canvas 26c, 26e): `COMPACTING 0:14`. Not a `status` state — the
       * session is still `working` everywhere that counts states.
       */
      variant: 'compacting'
      /** The elapsed time, already formatted (`formatElapsed`). */
      elapsed: string
    }
  | {
      /**
       * The header's state chip while a rewind is pending (canvas 27b's state
       * line: REWIND PENDING, a neutral hollow dot). Not a `status` state: the
       * map and the sidebar read the session as waiting for input.
       */
      variant: 'rewind'
    }
  | {
      /**
       * The header's state line while the session waits for a plan limit to
       * reset (`Feature - Plan limits` 31b, 31d): `WAITING FOR LIMIT · 15:00`
       * or `LIMIT · RESETS 15:00`, a neutral hollow dot. Not a `status`
       * state: everywhere states are counted the session is idle.
       */
      variant: 'limit'
      label: string
    }
  | { variant: 'count'; value: number; label?: string }
  | {
      variant: 'model'
      value: string
      /** The provider's name before the model (canvas 84b), while names show. */
      provider?: string | null
      /** Accent outline + focus ring, for the chip that opens the switcher. */
      interactive?: boolean
    }
  | {
      variant: 'task'
      /** The subagent panel's own header state (spec
       * 2026-09-22-subagent-transcript-panel-design.md § 10, canvas 11c) —
       * see `lib/subagentPanel.ts`'s `taskStateFor`. A different vocabulary
       * from `status` above on purpose: these are task states, not the
       * moon's `SessionStatus`. */
      value: SubagentTaskState
      /**
       * TRUNCATED (canvas 11c): "a modifier, not a state" — composes with
       * all five task states rather than being a sixth one, so it is a flag
       * here rather than a `value` of its own.
       */
      truncated?: boolean
      /**
       * Tag hue tinting the RUNNING badge only (spec
       * 2026-09-22-subagent-transcript-panel-design.md § 8: "Accent is the
       * parent session's tag hue, falling back to `oklch(85% .12 205)`").
       * The other four states keep their own fixed semantic hues — canvas
       * 11c's "RULES ACROSS THE SIX": "hue stays semantic and rare: accent
       * for live, green for a returned report, red for an error, amber for
       * a hole in the record, neutral for a deliberate stop" — so this is
       * ignored for every `value` but `'running'`.
       */
      hue?: number
    }

// Canvas 1b: squared-off mono chips (radius 5px), quiet dark fill.
const baseClass =
  'inline-flex items-center gap-1.5 rounded-[5px] border px-[9px] py-1 font-mono fs-10.5 tracking-[0.04em]'

/**
 * Canvas 11c's six-up state sheet, verbatim: one badge shell, only the
 * border/fill/ink/dot changing. Hue stays semantic and rare (the sheet's own
 * "RULES ACROSS THE SIX"): accent for live, green for a returned report, red
 * for an error, neutral for a deliberate stop, amber for a hole in the
 * record. Motion is reserved for RUNNING alone — a frozen panel has to read
 * as visibly frozen, which is why nothing else here blinks.
 */
/**
 * The RUNNING tone at a given hue — accent, per canvas 11c, unlike the
 * other four states' fixed semantic colours. A function rather than a table
 * entry because the hue is per-session, not one of a fixed handful.
 */
function runningTone(hue: number) {
  return {
    border: `oklch(var(--tb-l) var(--tb-c) ${hue} / .45)`,
    bg: `oklch(var(--tb-l) var(--tb-c) ${hue} / .12)`,
    ink: `oklch(var(--tt-l) var(--tt-c) ${hue})`,
    dashed: false,
    dot: 'circle' as const,
    dotColor: `oklch(var(--tb-l) var(--tb-c) ${hue})`,
    glow: true,
    blink: true,
    label: 'RUNNING',
  }
}

/** Also the subagent list's row dots and state words (canvas 25c), so the list and the panel's badge read one table. */
export const TASK_TONE: Record<
  SubagentTaskState,
  {
    border: string
    bg: string
    ink: string
    dashed?: boolean
    dot: 'circle' | 'square' | 'hollow'
    dotColor: string
    glow?: boolean
    blink?: boolean
    label: string
  }
> = {
  // Overridden per-render by `runningTone` below whenever a `hue` is given —
  // this entry is only the canvas's own default (205), used when the caller
  // has no session hue to pass (a legend, a fixture with no tag).
  running: runningTone(205),
  completed: {
    border: 'oklch(var(--tb-l) var(--tb-c) 150 / .45)',
    bg: 'oklch(var(--tb-l) var(--tb-c) 150 / .12)',
    ink: swatch('success'),
    dot: 'circle',
    dotColor: 'oklch(var(--tb-l) var(--tb-c) 150)',
    label: 'COMPLETED',
  },
  failed: {
    border: 'oklch(72% .17 25 / .5)',
    bg: 'oklch(72% .17 25 / .12)',
    ink: 'oklch(78% .16 25)',
    dot: 'circle',
    dotColor: 'oklch(72% .17 25)',
    label: 'FAILED',
  },
  // Square-dotted, per canvas 11c: "a choice, not a fault" — the one state
  // that trades the circular dot for a 1px-radius square.
  stopped: {
    border: swatch('line', 0.2),
    bg: swatch('line', 0.05),
    ink: swatch('ink-500', 0.8),
    dot: 'square',
    dotColor: swatch('ink-500', 0.8),
    label: 'STOPPED',
  },
  stream_lost: {
    border: 'oklch(var(--tb-l) var(--tb-c) 60 / .6)',
    bg: 'oklch(var(--tb-l) var(--tb-c) 60 / .1)',
    ink: swatch('warning'),
    dashed: true,
    dot: 'hollow',
    dotColor: swatch('warning'),
    label: 'STREAM LOST',
  },
}

export function Badge(props: BadgeProps) {
  if (props.variant === 'status') {
    const { state, awaiting = 0 } = props
    const gate = props.gate === true && state === 'needs_input'
    const color = stateColor(state)
    // 24c draws the two neutral chips in their own quiet literals rather than
    // the state colour mixed toward transparent: IDLE a shade brighter, with
    // a dimmer steady dot; ENDED the faintest of all.
    const asOf = props.asOf ?? null
    const tone = asOf
      ? {
          ink: OFFLINE_STATE_INK,
          dot: `color-mix(in oklch, ${color} 50%, transparent)`,
          border: swatch('line', 0.14),
        }
      : state === 'idle'
        ? { ink: swatch('ink-500', 0.7), dot: swatch('ink-900', 0.5), border: swatch('line', 0.2) }
        : state === 'ended'
          ? { ink: color, dot: color, border: swatch('line', 0.14) }
          : { ink: color, dot: color, border: stateBorder(color, 'chip') }
    return (
      // Canvas `Feature - State colours` 24c: an outlined chip in the state's
      // colour, never filled. Colour and dot come from the one state mapping
      // (`lib/stateStyle`), so the chip says what the map and the sidebar say.
      <span
        data-variant="status"
        data-status={state}
        // One line always: an offline device's ` · AS OF 12 MIN AGO` would
        // otherwise wrap the chip in a crowded row. `min-w-0` lets the row
        // shrink it, and the words end in an ellipsis instead.
        className="inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap rounded-[5px] border px-[9px] py-1 font-mono fs-10.5 tracking-[0.08em]"
        style={{ color: tone.ink, borderColor: tone.border }}
      >
        <StateDot
          dot={stillDot(stateDot(state, 'chip', gate), Boolean(asOf))}
          color={tone.dot}
          solidPx={6}
          hollowPx={7}
          // WORKING keeps its glow; its dot is the state cyan now, not the tag hue.
          glow={state === 'working' && !asOf}
        />
        <span className="min-w-0 truncate">
          {gate ? 'NEEDS YOUR OK' : state === 'done' ? doneLabel(props.delivery) : stateWord(state, awaiting)}
          {props.waitsFor && state === 'needs_input' && ` · ${props.waitsFor}`}
          {asOf && ` · ${asOf}`}
        </span>
      </span>
    )
  }

  if (props.variant === 'rewind') {
    // 27b: ink rgba(200,220,245,.85) for the word and the 1.5px ring alike.
    // The chip's border is the idle chip's — the canvas draws the line bare.
    const ink = swatch('ink-500', 0.85)
    return (
      <span
        data-variant="rewind"
        className="inline-flex items-center gap-1.5 rounded-[5px] border border-line/20 px-[9px] py-1 font-mono fs-10.5 tracking-[0.08em]"
        style={{ color: ink }}
      >
        <StateDot dot={{ shape: 'hollow', motion: 'steady' }} color={ink} solidPx={6} hollowPx={7} />
        REWIND PENDING
      </span>
    )
  }

  if (props.variant === 'limit') {
    // 31d: ink rgba(214,230,248,.9) for the word, .8 for the 1.5px ring; the
    // chip's border is the idle chip's.
    return (
      <span
        data-variant="limit"
        className="inline-flex items-center gap-1.5 rounded-[5px] border border-line/20 px-[9px] py-1 font-mono fs-10.5 tracking-[0.08em] text-ink-400/90"
      >
        <StateDot dot={{ shape: 'hollow', motion: 'steady' }} color={swatch('ink-400', 0.8)} solidPx={6} hollowPx={7} />
        {props.label}
      </span>
    )
  }

  if (props.variant === 'compacting') {
    // 26c/26e: the compacting grey (`rgba(214,228,246,.82)`) with the timer
    // in the muted ink, no dot — the pill on the map says it the same way.
    return (
      <span
        data-variant="compacting"
        className="inline-flex items-center gap-1.5 rounded-[5px] border border-line/22 px-[9px] py-1 font-mono fs-10.5 tracking-[0.08em] text-ink-400/82"
      >
        COMPACTING
        <span className="text-ink-900/60">{props.elapsed}</span>
      </span>
    )
  }

  if (props.variant === 'model') {
    // Canvas 4a: the squared mono chip,
    // accent-outlined while it is a control you can open. The `▾` is drawn here (not by the
    // caller) so it can carry its own muted, smaller-than-the-label style and
    // only ever shows up on the interactive (switcher) chip.
    return (
      <span
        data-variant="model"
        className={`${baseClass} ${
          props.interactive
            ? 'border-accent/60 bg-accent/8 text-ink-100 shadow-[0_0_0_3px_color-mix(in_oklab,_var(--color-accent)_10%,_transparent)]'
            : // The canvas's quiet-chip literal — `border-line/14` is
              // `.14`, not `.2`, so the token can't stand in for it without
              // the chip reading a shade fainter than the artboard.
              'border-line/20 bg-space/50 text-ink-200/85'
        }`}
      >
        {props.provider && (
          <>
            <span data-provider-mark className={`flex-none ${PROVIDER_INK}`}>
              {props.provider}
            </span>
            <span aria-hidden className="flex-none opacity-60">
              ·
            </span>
          </>
        )}
        {props.provider ? (
          // Cut with an ellipsis where the row is short of room, which `break-all` lets it be: a `nowrap` text is never narrower than itself.
          <span className="line-clamp-1 min-w-[3ch] whitespace-normal break-all">{props.value}</span>
        ) : (
          props.value
        )}
        {props.interactive && (
          <span aria-hidden className="ml-[7px] flex-none fs-9 text-ink-900/60">
            ▾
          </span>
        )}
      </span>
    )
  }

  if (props.variant === 'task') {
    const tone = props.value === 'running' ? runningTone(props.hue ?? 205) : TASK_TONE[props.value]
    return (
      // Two chips, not one: TRUNCATED is a modifier that composes with any
      // of the five states (canvas 11c), so it is a sibling chip rather than
      // a change to the state chip's own shell.
      <span className="inline-flex items-center gap-[7px]">
        <span
          data-variant="task"
          data-task-state={props.value}
          // Not `baseClass`: canvas 11c's badge is the same shell (5px
          // radius, 9px/4px padding) at different type metrics (9.5px /
          // .16em tracking, against the session badge's 10.5px / .04em) —
          // two classes both setting font-size/tracking would resolve by
          // stylesheet order rather than by which one is meant to win
          // (web/CLAUDE.md), so this is its own literal rather than an
          // override appended to `baseClass`.
          className="inline-flex items-center gap-1.5 rounded-[5px] border px-[9px] py-1 font-mono fs-9.5 tracking-[0.16em]"
          style={{
            borderColor: tone.border,
            borderStyle: tone.dashed ? 'dashed' : 'solid',
            background: tone.bg,
            color: tone.ink,
          }}
        >
          <span
            aria-hidden
            className={[
              'h-[5px] w-[5px] shrink-0',
              tone.dot === 'square' ? 'rounded-[1px]' : 'rounded-full',
              tone.blink ? 'orbital-pulse' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            style={
              tone.dot === 'hollow'
                ? { border: `1px solid ${tone.dotColor}`, background: 'transparent' }
                : {
                    background: tone.dotColor,
                    boxShadow: tone.glow ? `0 0 8px ${tone.dotColor}` : undefined,
                  }
            }
          />
          {tone.label}
        </span>
        {props.truncated && (
          <span
            data-truncated
            className="shrink-0 rounded-[4px] border border-line/26 bg-line/7 px-[7px] py-[3px] font-mono fs-9 tracking-[0.14em] text-ink-300/85"
          >
            TRUNCATED
          </span>
        )}
      </span>
    )
  }

  return (
    <span data-variant="count" className={`${baseClass} border-line/14 text-ink-300`}>
      {props.value}
      {props.label ? ` ${props.label}` : ''}
    </span>
  )
}
