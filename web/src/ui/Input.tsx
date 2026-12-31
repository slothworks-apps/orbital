import type { CodeToken } from '../lib/highlight'
import { useRef, type InputHTMLAttributes, type Ref, type TextareaHTMLAttributes } from 'react'

export type FieldSize = 'sm' | 'md' | 'lg'
/** `answer`: the text of Houston's forms (`Feature - Houston` 88e), `answer-touch` the phone's (88g). */
export type TextAreaSize = FieldSize | 'answer' | 'answer-touch'

/**
 * Field geometry per artboard. `md` is the app-wide default (sidebar,
 * detail panel, rules table); `sm` is the settings row control from canvas
 * 1h (8px/10px, radius 8, 12px) and `lg` the dialog field from canvas 1d
 * (10px/12px, radius 9, 12.5px) — both on the darker `rgba(4,8,16,.6)` fill
 * the export uses inside glass panels.
 */
const sizeClasses: Record<FieldSize, string> = {
  sm: 'rounded-lg bg-space/60 px-2.5 py-2 fs-12 leading-(--text-xs--line-height)',
  md: 'rounded-md bg-panel/88 px-3 py-1.5 fs-14 leading-(--text-sm--line-height)',
  lg: 'rounded-[9px] bg-space/60 px-3 py-2.5 fs-12.5',
}

/** Canvas 1d's textarea: 12px/14px padding, radius 10, 13.5px / 1.55. */
const textAreaSizeClasses: Record<TextAreaSize, string> = {
  ...sizeClasses,
  lg: 'rounded-[10px] bg-space/60 px-3.5 py-3 fs-13.5 leading-[1.55]',
  answer: 'block resize-none rounded-lg bg-space/45 px-[11px] py-2 fs-13 leading-normal',
  'answer-touch': 'block resize-none rounded-[12px] bg-space/45 px-[13px] py-[11px] fs-14.5 leading-normal',
}

// The border colour is picked here, in one place, rather than concatenated
// from a size class plus an invalid override — two same-property utilities
// in one class string resolve by stylesheet order, not string order (see
// web/CLAUDE.md), so the winner would be arbitrary.
const fieldClass = (
  font: 'sans' | 'mono',
  variant: InputVariant,
  size: TextAreaSize,
  sizes: Partial<Record<TextAreaSize, string>>,
  invalid: boolean,
  className?: string,
  seam?: InputSeam,
  lit?: boolean,
) =>
  [
    'w-full text-ink-100 focus:outline-none',
    variant === 'combobox' || variant === 'ringed' || variant === 'in-list' || variant === 'in-list-touch' ? 'placeholder:text-ink-900/45' : 'placeholder:text-ink-900/70',
    variant === 'naming' || variant === 'title' || variant === 'bare' || variant === 'chip' || variant === 'combobox' || variant === 'ringed' || variant === 'in-list' || variant === 'in-list-touch'
      ? ''
      : `focus:ring-1 ${invalid ? 'focus:ring-red-400/70' : 'focus:ring-ink-300'}`,
    variant === 'combobox'
      ? comboboxClass(seam)
      : variant === 'ringed'
      ? ringedClass(lit ?? false)
      : variant === 'in-list' || variant === 'in-list-touch'
      ? // In-list variant: a field that takes a list row's place (canvas 72b's
        // Custom ID…, typed in place) — 32px tall, 10px sides, 7px radius at
        // 12px, the accent edge and ring worn whenever it shows: it only shows focused.
        // In-list-touch is the phone sheet's (72d draws no frame for it): 72b's
        // field at 40px for a finger, at the sheet rows' 13px mono.
        `block ${variant === 'in-list-touch' ? 'h-10 fs-13' : 'h-8 fs-12'} rounded-[7px] border bg-space/60 px-2.5 shadow-[0_0_0_3px_color-mix(in_oklab,var(--color-accent)_10%,transparent)] ${
          invalid ? 'border-red-400/60' : 'border-accent/50'
        }`
      : variant === 'naming'
      ? // Naming variant: the field that takes a label's place on the map
        // (canvas `Feature - Galaxy` 85d MAKE 3) — 32px tall, centred, 12px
        // mono, the accent edge worn whenever it shows, as it only shows focused.
        'block h-8 rounded-lg border border-accent/60 bg-space/70 px-2 text-center fs-12 selection:bg-accent/25'
      : variant === 'title'
      ? // Title variant: a name edited in place in a bar (85a) — 16px bold, no
        // box until it is hovered or focused.
        'rounded-[7px] border border-transparent bg-transparent px-1.5 py-1 fs-16 font-bold hover:border-line/20 focus:border-accent/60 focus:bg-space/60'
      : variant === 'bare'
      ? // Bare variant: no box at all — the caller's frame draws the edge
        // (canvas 50a's device name over a dashed underline), 14px semibold.
        'border-0 bg-transparent p-0 fs-14 font-semibold'
      : variant === 'chip'
      ? // Chip variant: bare too, in a chip's type — New Session's + New tag
        // field (canvas `Feature - Tag chips` 80c), 11.5px semibold on a 16px line.
        'border-0 bg-transparent p-0 fs-11.5 font-semibold leading-[calc(1rem*var(--text-scale,1))]'
      : variant === 'field'
      ? `border ${invalid ? 'border-red-400/60' : 'border-line/14'} ${sizes[size]}`
      : // Inline variant: borderless until focused — for editing a value in
        // place (e.g. DetailPanel's title) rather than a standalone field.
        `rounded-md border bg-transparent px-1 py-0.5 fs-14 leading-(--text-sm--line-height) font-semibold ${
          invalid ? 'border-red-400/60' : 'border-transparent focus:border-line/14'
        }`,
    font === 'mono' ? 'font-mono' : 'font-sans',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ')

/**
 * Combobox variant: New session's PROJECT DIRECTORY field (canvas `Feature -
 * Directory suggestions` 1a–1c) — the `lg` field at a fixed 38px, with an
 * accent border and ring while focused. Canvas 1a/1c ONE SHAPE: while its list
 * is open, the corners on the list's side go square and that border drops to
 * the hairline the list continues from. The seam colour is a `focus:` utility
 * too, or the focus border (a later variant in the stylesheet) would cover it;
 * the list only opens on a focused field.
 */
const comboboxClass = (seam?: InputSeam) =>
  [
    'block h-[38px] border border-line/18 bg-space/60 px-3 fs-12.5 transition-[border-color,box-shadow] duration-[120ms] ease-out',
    'focus:border-accent/50 focus:shadow-[0_0_0_3px_color-mix(in_oklab,var(--color-accent)_10%,transparent)]',
    seam === 'top'
      ? 'rounded-b-[9px] rounded-t-none focus:border-t-line/10'
      : seam === 'bottom'
      ? 'rounded-t-[9px] rounded-b-none focus:border-b-line/10'
      : 'rounded-[9px]',
  ].join(' ')

/**
 * Ringed variant: New session's harness inputs (canvas `Feature - New session
 * harness` 65a) — the combobox's 38px field and accent focus ring without a
 * list. `lit` wears the ring at rest: the first required input still empty,
 * which is what Launch with harness waits for. Never red.
 */
const ringedClass = (lit: boolean) =>
  [
    'block h-[38px] rounded-[9px] border bg-space/60 px-3 fs-12.5 transition-[border-color,box-shadow] duration-[120ms] ease-out',
    'focus:border-accent/50 focus:shadow-[0_0_0_3px_color-mix(in_oklab,var(--color-accent)_10%,transparent)]',
    lit
      ? 'border-accent/50 shadow-[0_0_0_3px_color-mix(in_oklab,var(--color-accent)_10%,transparent)]'
      : 'border-line/18',
  ].join(' ')

type InputVariant = 'field' | 'inline' | 'bare' | 'chip' | 'combobox' | 'ringed' | 'in-list' | 'in-list-touch' | 'naming' | 'title'

/** The edge of a combobox field an open list hangs from. */
export type InputSeam = 'top' | 'bottom'

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  font?: 'sans' | 'mono'
  /**
   * 'field' (default) is the standard bordered input; 'inline' is for editing a value in place (borderless until
   * focused); 'bare' has no box of its own, for a field whose frame is drawn around it; 'chip' is 'bare' in a
   * chip's type, for a field inside a chip; 'combobox' is a field with a suggestion list hanging from it;
   * 'naming' takes a label's place on the map; 'title' is a name edited in place in a bar;
   * 'in-list' is a field typed into in place of a list row, 'in-list-touch' the same on the phone.
   */
  variant?: InputVariant
  ref?: Ref<HTMLInputElement>
  /** The combobox variant's edge its open list hangs from; unset while the list is closed. */
  seam?: InputSeam
  /** The ringed variant wears its focus ring at rest. */
  lit?: boolean
  /** Field geometry: 'md' (default, app-wide), 'sm' (settings rows, canvas 1h), 'lg' (dialog fields, canvas 1d). */
  size?: FieldSize
  /** Marks the value as failing validation: red border + `aria-invalid`. Pair with `title` to say what's wrong. */
  invalid?: boolean
  /**
   * Colours for the value as typed, one token after another covering it whole
   * (a regex pattern's syntax, say). They are drawn over the field, whose own
   * text goes transparent and keeps the caret and the selection. A field that
   * is ever highlighted passes null while it has no colours (still loading, or
   * a value that cannot be coloured), never leaves it unset: the two render
   * different elements, and switching between them takes the field's focus.
   */
  highlight?: readonly CodeToken[] | null
  /** Layout-only passthrough (margin, grid-area). Never use to override the field styling. */
  className?: string
}

export function Input({
  font = 'sans',
  variant = 'field',
  size = 'md',
  invalid = false,
  className,
  seam,
  lit,
  highlight,
  ...rest
}: InputProps) {
  const field = fieldClass(font, variant, size, sizeClasses, invalid, undefined, seam, lit)
  const attrs = {
    'data-font': font,
    'data-variant': variant,
    'data-size': size,
    'aria-invalid': invalid || undefined,
  }
  if (highlight === undefined) {
    return <input {...attrs} className={className ? `${field} ${className}` : field} {...rest} />
  }
  return <HighlightedInput {...rest} attrs={attrs} field={field} className={className} highlight={highlight} />
}

/**
 * The field with its value's colours laid over it: the same box drawn twice,
 * the input below with transparent text (its caret, selection and
 * placeholder stay), a copy above that only paints the tokens and lets the
 * pointer through. The copy follows the input's horizontal scroll, so a
 * value longer than the field stays under its caret.
 *
 * The tree is the same with tokens or without (null): swapping elements
 * while the field is typed in would take its focus and caret, and a pattern
 * goes in and out of compiling with nearly every bracket typed.
 */
function HighlightedInput({
  attrs,
  field,
  className,
  highlight,
  ref,
  style,
  onScroll,
  onKeyUp,
  onSelect,
  onInput,
  ...rest
}: Omit<InputProps, 'font' | 'variant' | 'size' | 'invalid' | 'seam' | 'lit'> & {
  attrs: Record<string, unknown>
  field: string
  highlight: NonNullable<InputProps['highlight']> | null
}) {
  const overlay = useRef<HTMLSpanElement>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const follow = () => {
    if (overlay.current && inputRef.current) overlay.current.scrollLeft = inputRef.current.scrollLeft
  }
  return (
    <span className={`relative block ${className ?? ''}`}>
      <input
        {...attrs}
        className={field}
        // Inline, so no colour utility in the field's class string can
        // outrank it (web/CLAUDE.md: same-property utilities).
        style={highlight ? { ...style, color: 'transparent' } : style}
        ref={(el) => {
          inputRef.current = el
          if (typeof ref === 'function') ref(el)
          else if (ref) ref.current = el
        }}
        onScroll={(e) => {
          follow()
          onScroll?.(e)
        }}
        onKeyUp={(e) => {
          follow()
          onKeyUp?.(e)
        }}
        onSelect={(e) => {
          follow()
          onSelect?.(e)
        }}
        onInput={(e) => {
          follow()
          onInput?.(e)
        }}
        {...rest}
      />
      {/* The copy keeps the field's geometry and drops its fill, edge and
          ring by inline style, for the same reason. */}
      <span
        ref={overlay}
        aria-hidden
        className={`${field} pointer-events-none absolute inset-0 overflow-hidden whitespace-pre`}
        style={{ background: 'transparent', borderColor: 'transparent', boxShadow: 'none' }}
      >
        {highlight?.map((t, i) => (
          <span key={i} style={t.color ? { color: t.color } : undefined}>
            {t.content}
          </span>
        ))}
      </span>
    </span>
  )
}

export interface TextAreaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  font?: 'sans' | 'mono'
  /** Field geometry: 'md' (default, app-wide), 'sm', 'lg' (dialog composer, canvas 1d). */
  size?: TextAreaSize
  /** Layout-only passthrough (margin, grid-area). Never use to override the field styling. */
  className?: string
}

export function TextArea({ font = 'sans', size = 'md', className, ...rest }: TextAreaProps) {
  return (
    <textarea
      data-font={font}
      data-size={size}
      className={fieldClass(font, 'field', size, textAreaSizeClasses, false, className)}
      {...rest}
    />
  )
}
