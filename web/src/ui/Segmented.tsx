import type { ReactNode } from 'react'

/**
 * Which of the segmented control's sizes this is.
 *
 * Named for where it is used rather than S/M/L, because they do not order:
 * `row` has the largest type and the tightest horizontal padding, `filter`
 * the reverse. They are separate canvas measurements, not steps of one scale,
 * so a t-shirt name would be a lie the next person has to discover.
 */
export type SegmentedSize = 'tab' | 'filter' | 'row' | 'field' | 'steps' | 'steps-touch' | 'levels' | 'levels-touch' | 'halves' | 'inline'

/** Selection is a tint, an ink and a weight (see the ADR); hover is neutral underneath it. */
const ACCENT_ON = 'bg-accent/10 font-semibold text-accent'
const NEUTRAL_OFF = 'bg-transparent text-ink-200/85 hover:bg-ink-50/5'

const SIZES = {
  /** canvas 10a — tabs inside a panel heading (the tool leaderboard's). */
  tab: {
    shell: 'inline-flex rounded-[7px] border-line/18',
    item: 'px-[11px] py-[5px] fs-10.5',
    on: ACCENT_ON,
    off: NEUTRAL_OFF,
  },
  /** canvas 10a — the stats filter bar. */
  filter: {
    shell: 'inline-flex rounded-lg border-line/18',
    item: 'px-3.5 py-[7px] fs-11.5',
    on: ACCENT_ON,
    off: NEUTRAL_OFF,
  },
  /** canvas 1h — a control in the settings dialog's 320px column. */
  row: {
    shell: 'inline-flex rounded-lg border-line/18',
    item: 'px-3 py-[7px] fs-12 leading-(--text-xs--line-height)',
    on: ACCENT_ON,
    off: NEUTRAL_OFF,
  },
  /**
   * canvas 44c — a field of the New session dialog: the form's full width,
   * 36px tall, the segments sharing it equally and truncating their names.
   * The selected ink is the bright text rather than the accent: the field
   * sits between the project input and the model cards, and an accent label
   * there would outshout both.
   */
  field: {
    shell: 'flex rounded-[9px] border-line/16',
    item: 'flex h-fit min-h-9 min-w-0 flex-1 items-center justify-center px-3 fs-11.5 [&>span]:truncate',
    on: 'bg-accent/10 font-semibold text-ink-100',
    off: 'bg-transparent text-ink-500/78 hover:bg-line/7',
  },
  /**
   * canvas `Feature - Text size` 6a — steps that each show a value under
   * their name: equal segments, each its own rounded chip with a 3px gap and
   * no divider, the selected one the chip active fill. The label is the
   * caller's two lines, each with its own type size — a bare string has none
   * and comes out at the page's 16px, so plain names take `row`;
   * `group-aria-pressed:` reaches the second.
   */
  steps: {
    shell: 'flex gap-[3px] rounded-[10px] border-line/14 p-[3px]',
    item: 'group flex min-w-0 flex-1 flex-col items-center gap-0.5 rounded-[7px] border px-1 py-1.5',
    on: 'border-line/30 bg-line/14 text-ink-100',
    off: 'border-transparent bg-transparent text-ink-900/75 hover:border-line/26',
  },
  /**
   * `Feature - Voice dictation` 83f — the phone's settings card: `steps` for a
   * finger, each chip 44px tall with its name on one line at 13.5px, in the
   * phone's sans.
   */
  'steps-touch': {
    shell: 'flex gap-[3px] rounded-[11px] border-line/14 p-[3px]',
    item: 'flex h-11 min-w-0 flex-1 items-center justify-center whitespace-nowrap rounded-[8px] border px-2.5 fs-13.5 font-semibold',
    on: 'border-line/30 bg-line/14 text-ink-100',
    off: 'border-transparent bg-transparent text-ink-500/70',
  },
  /** canvas 84c — a model's effort levels: `steps`' chips with one word each, 28px tall, on a second line where they do not fit. */
  levels: {
    shell: 'flex flex-wrap gap-[3px] rounded-[9px] border-line/14 p-[3px]',
    item: 'flex h-fit min-h-7 min-w-fit flex-1 items-center justify-center rounded-md border px-1 fs-11.5',
    on: 'border-line/30 bg-line/14 text-ink-100',
    off: 'border-transparent bg-transparent text-ink-500/80 hover:border-line/26',
  },
  /** canvas 84g — the same on the phone, a thumb tall. */
  'levels-touch': {
    shell: 'flex flex-wrap rounded-[12px] border-line/14 p-[3px]',
    item: 'flex h-fit min-h-11 min-w-fit flex-1 items-center justify-center rounded-[9px] border px-1 fs-12',
    on: 'border-line/30 bg-line/14 text-ink-100',
    off: 'border-transparent bg-transparent text-ink-500/80',
  },
  /** canvas `Feature - Crew` 86f — a field of the role form with two answers: each half 30px tall at 12.5px. */
  halves: {
    shell: 'flex gap-[3px] rounded-[9px] border-line/14 p-[3px]',
    item: 'flex h-[30px] min-w-0 flex-1 items-center justify-center whitespace-nowrap rounded-[6px] border px-2 fs-12.5 font-semibold',
    on: 'border-line/30 bg-line/14 text-ink-100',
    off: 'border-transparent bg-transparent text-ink-500/80 hover:border-line/26',
  },
  /** canvas `Feature - Crew` 86d EDIT, IN PLACE — two words at the end of a row, 11px. */
  inline: {
    shell: 'inline-flex gap-0.5 rounded-[7px] border-line/16 p-0.5',
    item: 'whitespace-nowrap rounded-[5px] px-2 py-[3px] fs-11',
    on: 'bg-line/16 text-ink-100',
    off: 'bg-transparent text-ink-900/70 hover:text-ink-100',
  },
} as const satisfies Record<SegmentedSize, { shell: string; item: string; on: string; off: string }>

/** Each segment a chip of its own, so no hairline between them. */
const CHIPS: ReadonlySet<SegmentedSize> = new Set(['steps', 'steps-touch', 'levels', 'levels-touch', 'halves', 'inline'])
const SANS: ReadonlySet<SegmentedSize> = new Set(['steps-touch', 'halves', 'inline'])

export interface SegmentedOption<T extends string> {
  value: T
  label: ReactNode
  /**
   * What assistive tech announces, when `label` is a glyph rather than a
   * word. Defaults to the label.
   */
  ariaLabel?: string
  /** The segment's tooltip. */
  title?: string
  /** Shown but not choosable (canvas 44c: a Claude directory missing on disk, at .5). */
  disabled?: boolean
}

export interface SegmentedProps<T extends string> {
  /** Names the group. Required: a bare row of buttons is not a control. */
  label: string
  options: readonly SegmentedOption<T>[]
  value: T
  onChange: (value: T) => void
  size?: SegmentedSize
  /**
   * Floor for each segment's width, in px. For a stepper whose labels are
   * single characters, where the segments would otherwise be as ragged as
   * the glyphs in them.
   */
  minItemWidth?: number
  /** Layout only, per web/CLAUDE.md — the chrome is this component's. */
  className?: string
}

/**
 * One choice out of a few, all of them visible at once (canvas 1h's steppers,
 * 10a's window filter and panel tabs, 44c's Claude directory).
 *
 * It is `aria-pressed` buttons inside a `role="group"` rather than a radio
 * group: that is the shape all three of the hand-rolled copies this replaces
 * already had, and it is the one that matches what the control looks like —
 * a row of toggles where exactly one is down.
 *
 * `Select` remains the answer whenever the options do not all fit on the
 * line, or there are more than a handful of them.
 */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  size = 'row',
  minItemWidth,
  className,
}: SegmentedProps<T>) {
  const s = SIZES[size]
  return (
    <div
      role="group"
      aria-label={label}
      className={['overflow-hidden border bg-space/50', s.shell, className ?? ''].filter(Boolean).join(' ')}
    >
      {options.map((option, index) => {
        const active = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            aria-label={option.ariaLabel}
            title={option.title}
            disabled={option.disabled}
            onClick={() => onChange(option.value)}
            className={[
              // One family per size: two font utilities would be settled by stylesheet order.
              `cursor-pointer text-center ${SANS.has(size) ? 'font-sans' : 'font-mono'} transition-colors disabled:cursor-default disabled:opacity-50`,
              s.item,
              // The divider belongs to the segment on its right, so the
              // shell's own border is never doubled at either end.
              index > 0 && !CHIPS.has(size) ? 'border-l border-line/12' : '',
              // Selection is a tint, an ink and a weight — three channels, so
              // it survives both colour blindness and the neutral hover
              // underneath it. NOT the accent as a fill: 1h and 10a draw this
              // one filled, which made it the single loudest selected state in
              // the app while every other control that picks one of a few
              // (ModeCards, ModelCards, Select's rows) tints. See the ADR.
              active ? s.on : s.off,
            ]
              .filter(Boolean)
              .join(' ')}
            style={minItemWidth ? { minWidth: `${minItemWidth}px` } : undefined}
          >
            {size === 'field' ? <span>{option.label}</span> : option.label}
          </button>
        )
      })}
    </div>
  )
}
