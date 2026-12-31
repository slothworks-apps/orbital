import { swatch } from '../lib/palette'
import type { ModifierEventLike } from '../lib/keymap'
import type { CSSProperties, KeyboardEvent, MouseEvent, ReactNode } from 'react'
import { tagColor } from '../lib/types'
import { HideGlyph, ShowGlyph } from './UtilityButton'

/**
 * The session header's state-row chip (canvas 25a/25c, 77d): the subagent,
 * task and notes chips — a button as tall as the state badge beside it, so
 * the row does not grow, with a glyph and a mono figure; `active` (its
 * popover or panel open) is the standard active chip. Not a `Chip`: these
 * are popover triggers that take the trigger's props.
 */
export function headerChipClass(active: boolean): string {
  return [
    'orbital-no-drag flex h-fit min-h-[22px] shrink-0 items-center gap-[7px] rounded-md border px-2 font-mono fs-10.5',
    'transition-[background-color,border-color,color] duration-[180ms] ease-[ease] focus-visible:outline-none',
    active
      ? 'border-line/30 bg-line/14 text-ink-100'
      : 'border-line/14 text-ink-900/75 hover:border-line/30 hover:text-ink-100 focus-visible:border-accent/70 focus-visible:text-ink-100',
  ].join(' ')
}

export interface ChipProps {
  label: string
  active?: boolean
  /** Hue (0-360). When given, the dot and border are tinted via tagColor(hue) — never via a state/hue swap. */
  hue?: number
  /** Renders a leading dot without hue tinting (neutral, `currentColor`) — for non-tag indicators (e.g. a subagent's live state) that have no hue of their own. Implied when `hue` is set. */
  dot?: boolean
  /** Animates the dot with the shared pulse treatment (e.g. a subagent still working). Only visible when a dot is actually rendered (`hue` or `dot`). */
  pulse?: boolean
  /**
   * A leading glyph in place of a dot (a device chip's `KindGlyph`, canvas
   * 50e: glyph first, so it reads apart from a tag chip without a label). A
   * glyph chip is a toggle: it carries `aria-pressed`, and rests in the muted
   * ink of the canvas's `chip(off)` rather than a tag chip's.
   */
  glyph?: ReactNode
  /** A quiet mono word after the label — a device chip's `update` (canvas 50e). */
  note?: string
  /** Half opacity: a device that is offline (canvas 50e). */
  dimmed?: boolean
  /**
   * How many sessions of an offline device are hidden until it is back (canvas
   * `Feature - Hide offline sessions` 87e): a closed eye and the number, in
   * full ink beside the dimmed name; hover or focus opens the eye. A click
   * shows them, so it is no toggle then, and `title` names it whole. `active`
   * keeps the fill, for a device that still shows something.
   */
  hidden?: number
  /**
   * How an active chip with a hue shows it: `hue` tints border and fill
   * (canvas 1b, and 1d at .5/.12 for `size="field"`); `neutral` keeps the
   * accent-blue pressed look of a filter (canvas `Feature - Tag chips` 80a).
   */
  activeTint?: 'hue' | 'neutral'
  /** Muted ink and no dot: Clear and + New tag, the chips that are not tags (80e). */
  muted?: boolean
  /** The copy that follows the pointer while a chip is dragged: the dropdown panel colour and a shadow (80e). */
  lifted?: boolean
  /**
   * A field in place of the label — New Session's + New tag name field
   * (canvas 80c): the active chip around it, with an empty dot.
   */
  input?: ReactNode
  /** `field` is New Session's 26 px chip (canvas 80c): every chip in that row, the name field included. `touch` is Houston's 40 px one on the phone (88g). */
  size?: 'row' | 'field' | 'touch'
  /** Native tooltip — e.g. the full path behind a shortened label. */
  title?: string
  /** Gets the event, so a caller can read ⌘/ctrl from a click or a key press alike. */
  onClick?: (e: ModifierEventLike) => void
  onRemove?: () => void
}

export function Chip({
  label, active = false, hue, dot = false, pulse = false, glyph, note, dimmed = false, hidden, activeTint = 'hue', muted = false,
  lifted = false, input, size = 'row', title, onClick, onRemove,
}: ChipProps) {
  const interactive = Boolean(onClick)
  const showDot = glyph === undefined && !muted && (hue !== undefined || dot || input !== undefined)
  // Canvas 1a/1b: resting chips are neutral (hue lives only in the dot);
  // an ACTIVE hued chip gets a hue-tinted border + faint hue fill.
  const field = size !== 'row'
  const hueStyle: CSSProperties | undefined =
    active && hue !== undefined && activeTint === 'hue'
      ? {
          borderColor: `oklch(var(--tb-l) var(--tb-c) ${hue} / ${field ? '.5' : '.4'})`,
          background: `oklch(var(--tb-l) var(--tb-c) ${hue} / ${field ? '.12' : '.1'})`,
          color: swatch('ink-100'),
        }
      : undefined
  const hides = hidden !== undefined
  const style = dimmed && !hides ? { ...hueStyle, opacity: 0.5 } : hueStyle

  const handleKeyDown = (e: KeyboardEvent<HTMLSpanElement>) => {
    if (!interactive) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onClick?.(e)
    }
  }

  const handleRemove = (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation()
    onRemove?.()
  }

  return (
    <span
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      aria-pressed={glyph !== undefined && interactive && !hides ? active : undefined}
      aria-label={hides ? title : undefined}
      data-active={active}
      title={title}
      onClick={onClick}
      onKeyDown={handleKeyDown}
      style={style}
      className={[
        'inline-flex items-center rounded-full border font-semibold transition-colors',
        hides ? 'group max-w-full gap-[7px]' : 'gap-1.5',
        size === 'touch'
          ? 'box-border h-fit min-h-10 px-3.5 fs-13.5'
          : field
            ? 'box-border h-fit min-h-[26px] px-[11px] fs-11.5'
            : 'px-2.5 py-1 fs-11',
        interactive ? 'cursor-pointer select-none' : '',
        lifted
          ? 'whitespace-nowrap border-line/30 bg-panel/96 text-ink-100 shadow-[0_10px_24px_color-mix(in_oklab,_var(--color-shadow)_50%,_transparent)]'
          : hides
            ? `border-line/32 text-ink-100 outline-none hover:border-line/50 hover:bg-line/20 focus-visible:shadow-[0_0_0_1.5px_var(--color-accent)] ${active ? 'bg-line/14' : ''}`
          : active
            ? 'border-line/30 bg-line/14 text-ink-100'
            : glyph !== undefined || muted
              ? 'border-line/14 text-ink-900/60'
              : 'border-line/14 text-ink-200/80',
        muted && interactive ? 'hover:border-line/30 hover:text-ink-100' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {showDot &&
        (input !== undefined && hue === undefined ? (
          // 80c: the dot is empty until the tag it names exists.
          <span aria-hidden className="box-border block h-1.5 w-1.5 rounded-full border border-ink-900/60" />
        ) : (
          <span
            aria-hidden
            className={['h-1.5 w-1.5 rounded-full', pulse ? 'orbital-pulse' : ''].filter(Boolean).join(' ')}
            style={{ background: hue !== undefined ? tagColor(hue) : 'currentColor' }}
          />
        ))}
      {hides ? (
        <>
          {/* 87e: the device stays dim as an offline one is; its name is cut before the eye and the number are. */}
          <span className="flex min-w-0 items-center gap-1.5 opacity-62">
            {glyph}
            <span className="truncate">{label}</span>
          </span>
          <span aria-hidden className="h-[11px] w-px flex-none bg-line/30" />
          <span className="flex flex-none items-center gap-[5px] font-mono fs-10 font-medium">
            <span className="group-hover:hidden group-focus-visible:hidden">
              <HideGlyph size={12} />
            </span>
            <span className="hidden group-hover:block group-focus-visible:block">
              <ShowGlyph size={12} />
            </span>
            {hidden}
          </span>
        </>
      ) : (
        <>
          {glyph}
          {input ?? <span>{label}</span>}
        </>
      )}
      {note && (
        <span className="font-mono fs-9.5 font-normal tracking-[0.06em] text-ink-900/75">
          {note}
        </span>
      )}
      {onRemove && (
        <button
          type="button"
          aria-label={`Remove ${label}`}
          onClick={handleRemove}
          className="ml-0.5 leading-none text-ink-900/70 hover:text-ink-100"
        >
          ×
        </button>
      )}
    </span>
  )
}
