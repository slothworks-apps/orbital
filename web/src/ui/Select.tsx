import { Fragment, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, ReactNode, Ref } from 'react'
import { useEscapeLayer } from './escapeLayer'
import { POPUP_SHELL, usePopupPosition } from './usePopupPosition'

export interface SelectOption<T> {
  value: T
  label: string
  /** Leading dot, e.g. a tag hue (`oklch(80% .13 H)`). Also tints the `pill` trigger's border. */
  dotColor?: string
  /** Trailing count, muted and right-aligned before the ✓ column (canvas 3b). */
  count?: number
  /**
   * Shown on the trigger instead of `label` — for a control that sits
   * somewhere too tight to spell the option out (canvas 3a's origin filter:
   * `other terminals · read-only` in the menu, `read-only` on the trigger).
   * Type-ahead still matches `label`, which is what the user can read while
   * the menu is open.
   */
  short?: string
  /** Leading glyph (canvas 50g: the device's kind glyph), on the row and on the `device` trigger. */
  glyph?: ReactNode
  /** Mono line after the label (canvas 50g: `headless · Linux`, or why the device cannot be picked). */
  sub?: string
  /** Listed but not pickable (canvas 50g: an offline or too-old device): muted, and a click or ⏎ does nothing. */
  inert?: boolean
  /**
   * Mono value after the label, on the row's right and on the `field`
   * trigger (canvas `Feature - Text size` 6a: the percentage a text step
   * gives).
   */
  trail?: string
  /** The trigger's `trail`, where the chosen row's own would mislead (6a: the size that results, not the one saved). */
  triggerTrail?: string
  /**
   * The heading of the group the option belongs to (artboard 1f's DARK /
   * LIGHT). Consecutive options with the same `group` sit under one heading,
   * wrapped in a `role="group"` it labels; type-ahead and the arrows skip it.
   */
  group?: string
  /**
   * A strip of colour blocks leading the row and the `swatch` trigger
   * (artboard 1f: a colour theme's space · panel · accent). The one place a
   * colour literal belongs in the chrome: it shows another palette, not this one.
   */
  swatch?: readonly string[]
  /**
   * A leading part of `label` drawn in muted ink on the `branch` rows and
   * trigger (canvas 63c: a remote branch's `origin/`). `label` still holds
   * the whole name, which is what search and type-ahead match.
   */
  labelLead?: string
}

/**
 * A search over the options of one group (canvas 63c, New session's BASE):
 * every other group's options stay above a search field under their
 * headings; `group`'s sit in a list under it, without a heading, narrowed
 * by `match` as the user types and scrolling past `maxHeight`. The field
 * holds focus while the popup is open: the arrows walk the rows shown, ⏎
 * picks, Tab leaves.
 */
export interface SelectSearch<T> {
  group: string
  placeholder: string
  match: (option: SelectOption<T>, query: string) => boolean
  /** The list's line when nothing matches. */
  empty: (query: string) => string
  maxHeight: number
}

export interface SelectProps<T> {
  options: ReadonlyArray<SelectOption<T>>
  value: T
  /** Fires only on commit (click, Enter, Space). Arrowing around and Escape never commit. */
  onChange: (value: T) => void
  id?: string
  'aria-label'?: string
  'aria-labelledby'?: string
  /** Native hover title on the trigger — where a control names the shortcut that opens it. */
  title?: string
  disabled?: boolean
  /** Typeface: mono for technical values (rules), sans for prose options (settings, canvas 1h). */
  font?: 'mono' | 'sans'
  /**
   * `field` is the boxed control of artboards 1h/1e; `pill` is 1e's
   * rounded-full target-tag pill, tinted with the selected option's hue;
   * `tag` is 1b's session-tag pill — the same hue, but FILLED and with the
   * chevron inline, so the trigger reads as the tag it carries; `ghost` is
   * 3a's origin filter — a bare label inside a list heading, which grows
   * chrome only while it is open or `active`; `device` is 50g's DEVICE
   * field — the glyph, the name and its sub-line on one roomier row;
   * `chip` is 61h's model chip in the report dialog (`Feature - Feedback`) — a
   * small mono pill whose menu hangs off its right edge, the ✓ leading each
   * row and the option's `sub` trailing it as a short description;
   * `swatch` is artboard 1f's colour theme picker (`Feature - Colour themes`) —
   * a roomier field carrying the option's swatch, its name and its
   * `triggerTrail`, over a menu with the ✓ leading each row and capped at
   * `SWATCH_LIST_MAX_HEIGHT`;
   * `branch` is 63c's BASE field (`Feature - Work in a worktree`, Worktree
   * Group) — a mono field the width of its column carrying the name and its
   * `triggerTrail` note, over a menu as wide as the field whose rows put an
   * option's `sub` under its name and its `trail` on its right, ✓ trailing;
   * `answer` is a value in Houston's forms (`Feature - Houston` 88e) — the
   * name with its `sub` quiet after it, over 50g's rows; `answer-touch` is
   * the phone's (88g). `font="mono"` sets the name in mono: a folder.
   */
  variant?: 'field' | 'pill' | 'tag' | 'ghost' | 'device' | 'chip' | 'swatch' | 'branch' | 'answer' | 'answer-touch'
  /** `branch` only: an error stands on the field — its edge takes the soft error ink. */
  invalid?: boolean
  /** A search field over one group of the options (`SelectSearch`). */
  search?: SelectSearch<T>
  /**
   * `ghost` only: keep the lit chrome while the control is closed, because
   * its value is doing something visible (a filter that is narrowing a list).
   */
  active?: boolean
  /** Shown when `value` matches no option. */
  placeholder?: string
  /**
   * Hint pinned under the options (canvas 1b: `ONE TAG PER SESSION · SETS
   * PLANET HUE`). It sits outside the listbox and is wired to the trigger
   * with `aria-describedby`, so it is a description of the control rather
   * than an option nobody can pick.
   */
  footer?: string
  /** Layout-only passthrough (width, margin). Never use to override control styling. */
  className?: string
  /** For a keyboard shortcut that opens the control from outside it (`session.tag`). */
  ref?: Ref<SelectHandle>
}

export interface SelectHandle {
  /** Focuses the trigger and opens the popup, exactly as pressing ↓ on it would. */
  open(): void
}

/** Gap between the trigger and the popup. The viewport margin and the height
 * floor live with the mechanics, in `usePopupPosition`. */
const POPUP_GAP = 4
/** Width floor for the `tag` popup (canvas 1b) — its trigger is narrower. */
const TAG_POPUP_MIN_WIDTH = 168
/** Width floor for the `ghost` popup (canvas 3a) — its trigger is narrower still. */
const GHOST_POPUP_MIN_WIDTH = 186
/** The `chip` popup's width (canvas 61h's model menu). */
const CHIP_POPUP_MIN_WIDTH = 220
/** The `swatch` menu scrolls past this height (artboard 1f). */
const SWATCH_LIST_MAX_HEIGHT = 330
/** The `branch` menu hangs this far under its field (canvas 63c, Worktree Group). */
const BRANCH_POPUP_GAP = 6
/** Type-ahead buffer lifetime, the same window the platform controls use. */
const TYPEAHEAD_MS = 500

/**
 * A tag hue arrives as a solid `oklch(80% .13 H)`; 1e's pill border is the
 * same hue at `.4`. `color-mix` with transparent is premultiplied, so mixing
 * 40% of the colour yields exactly that colour at alpha .4 — which keeps the
 * call site passing ONE colour instead of a colour and its faded twin.
 */
const tint = (color: string, pct: number) => `color-mix(in oklab, ${color} ${pct}%, transparent)`

const triggerFont: Record<NonNullable<SelectProps<unknown>['font']>, string> = {
  mono: 'font-mono fs-12 leading-(--text-xs--line-height)',
  sans: 'font-sans fs-12.5',
}

/**
 * Custom listbox — deliberately NOT a `<select>`. See `web/CLAUDE.md`: the
 * native popup is OS-drawn, so it ignores the app's typography, spacing and
 * dark theme and looks different on every platform.
 *
 * The closed field is verbatim from canvas 1h (8px/10px padding, a 26px right
 * gutter for the chevron, 8px radius over the `rgba(4,8,16,.6)` field fill);
 * the popup follows canvas 1b, which is the one artboard that draws an open
 * listbox (5px padding, 10px radius, flat `rgba(10,16,28,.96)` fill, rows
 * inset at a 7px radius).
 *
 * Focus never leaves the trigger: the active option is tracked with
 * `aria-activedescendant`, and the popup swallows its own pointer-downs so a
 * click cannot pull focus out of the control (which is what keeps an open
 * rule row in `TagsRules` from closing underneath it).
 */
export function Select<T extends string | number>({
  options,
  value,
  onChange,
  id,
  disabled = false,
  font = 'mono',
  variant = 'field',
  active = false,
  placeholder,
  footer,
  className,
  ref,
  title,
  invalid = false,
  search,
  ...aria
}: SelectProps<T>) {
  const baseId = useId()
  const listboxId = `${baseId}-listbox`
  const footerId = `${baseId}-footer`
  // Memoised so the scroll-into-view effect below can depend on it by name
  // rather than on the `listboxId` it closes over.
  const optionId = useCallback((index: number) => `${listboxId}-opt-${index}`, [listboxId])

  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popupRef = useRef<HTMLDivElement | null>(null)
  const typed = useRef({ query: '', at: 0 })

  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const selectedIndex = options.findIndex((o) => o.value === value)
  /** With a search, the options the popup shows: every other group's, and the searched group's that match. */
  const shown = (index: number) => {
    if (!search) return true
    const option = options[index]
    return option.group !== search.group || search.match(option, query)
  }
  const [activeIndex, setActiveIndex] = useState(selectedIndex < 0 ? 0 : selectedIndex)

  const selected = selectedIndex < 0 ? undefined : options[selectedIndex]
  const label = selected?.short ?? selected?.label ?? placeholder ?? ''

  const openPopup = useCallback(
    (index?: number) => {
      if (disabled) return
      setActiveIndex(index ?? (selectedIndex < 0 ? 0 : selectedIndex))
      setOpen(true)
    },
    [disabled, selectedIndex],
  )

  // Focus first: the popup's keyboard (arrows, type-ahead, ⏎) is the
  // trigger's own `onKeyDown`, so an open popup without a focused trigger
  // could only be driven by the mouse.
  useImperativeHandle(
    ref,
    () => ({
      open() {
        triggerRef.current?.focus()
        openPopup()
      },
    }),
    [openPopup],
  )

  const closePopup = useCallback((restoreFocus: boolean) => {
    setOpen(false)
    setQuery('')
    typed.current = { query: '', at: 0 }
    if (restoreFocus) triggerRef.current?.focus()
  }, [])

  // Innermost escape layer: an open popup outranks the row, panel or dialog
  // it sits in, so one press closes the popup and stops there. Closing never
  // commits — the value is whatever it was before the popup opened.
  useEscapeLayer(open, () => closePopup(true))

  const commit = useCallback(
    (index: number) => {
      const option = options[index]
      if (option?.inert) return
      closePopup(true)
      if (option && option.value !== value) onChange(option.value)
    },
    [closePopup, onChange, options, value],
  )

  // Portalled to `<body>` and positioned from the trigger's rect — see
  // `usePopupPosition`, which owns the flip/clamp/re-measure mechanics this
  // control and the composer's completion list share.
  //
  // The tag pill is narrower than its own menu, so 1b gives that popup a 168px
  // floor rather than letting it shrink to the trigger; 3a's origin trigger is
  // a word and a caret, and its menu is a sentence wide — and 3a hangs that
  // menu off the trigger's RIGHT edge, because the trigger sits at the right
  // end of a 300px panel and a left-aligned menu would spill onto the map.
  usePopupPosition(open, triggerRef, popupRef, {
    gap: variant === 'branch' ? BRANCH_POPUP_GAP : POPUP_GAP,
    matchAnchorWidth: variant === 'branch' || variant === 'answer' || variant === 'answer-touch',
    align: variant === 'ghost' || variant === 'chip' ? 'right' : 'left',
    minWidth:
      variant === 'tag'
        ? TAG_POPUP_MIN_WIDTH
        : variant === 'ghost'
          ? GHOST_POPUP_MIN_WIDTH
          : variant === 'chip'
            ? CHIP_POPUP_MIN_WIDTH
            : 0,
  })

  // Opening lands on the selected row even when the list is longer than the
  // popup. `scrollIntoView` is absent in jsdom, hence the optional call.
  useLayoutEffect(() => {
    if (!open) return
    const el = document.getElementById(optionId(activeIndex))
    el?.scrollIntoView?.({ block: 'nearest' })
  }, [open, activeIndex, optionId])

  // `pointerdown`, not `click`: closing on click would land after the next
  // control had already been pressed, so the dismissal would fight it.
  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent | MouseEvent) => {
      const target = e.target
      if (!(target instanceof Node)) return
      if (triggerRef.current?.contains(target) || popupRef.current?.contains(target)) return
      setOpen(false)
      setQuery('')
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [open])

  function typeahead(char: string) {
    const now = Date.now()
    const query = (now - typed.current.at > TYPEAHEAD_MS ? '' : typed.current.query) + char.toLowerCase()
    typed.current = { query, at: now }
    // A repeated single character cycles through the options starting with
    // it; a longer buffer re-matches from the current row.
    const from = query.length === 1 ? activeIndex + 1 : activeIndex
    for (let i = 0; i < options.length; i++) {
      const index = (from + i + options.length) % options.length
      if (options[index].label.toLowerCase().startsWith(query)) return index
    }
    return -1
  }

  function handleKeyDown(e: ReactKeyboardEvent<HTMLButtonElement>) {
    if (disabled) return
    const last = options.length - 1

    if (!open) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        openPopup(e.key === 'ArrowUp' && !e.altKey ? last : undefined)
        return
      }
      if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault()
        openPopup(e.key === 'Home' ? 0 : last)
        return
      }
      if (isTypeaheadKey(e)) {
        e.preventDefault()
        // With a search, the key starts the search rather than a type-ahead.
        if (search) {
          openPopup()
          changeQuery(e.key)
          return
        }
        const match = typeahead(e.key)
        openPopup(match < 0 ? undefined : match)
      }
      return
    }

    switch (e.key) {
      case 'Escape':
        // Handled by the popup's escape layer, which is registered above the
        // panels' — see `ui/escapeLayer`. Swallowing it here as well would be
        // harmless but misleading: the layer stack is what makes one press
        // peel exactly one surface.
        return
      case 'Tab':
        // Let focus move on — just don't leave the popup hanging.
        closePopup(false)
        return
      case 'Enter':
        e.preventDefault()
        e.stopPropagation()
        commit(activeIndex)
        return
      case ' ':
        // Space only commits when it isn't part of a type-ahead buffer.
        if (typed.current.query && Date.now() - typed.current.at <= TYPEAHEAD_MS) break
        e.preventDefault()
        e.stopPropagation()
        commit(activeIndex)
        return
      case 'ArrowDown':
        e.preventDefault()
        if (e.altKey) return closePopup(true)
        setActiveIndex((i) => Math.min(last, i + 1))
        return
      case 'ArrowUp':
        e.preventDefault()
        if (e.altKey) return closePopup(true)
        setActiveIndex((i) => Math.max(0, i - 1))
        return
      case 'Home':
        e.preventDefault()
        setActiveIndex(0)
        return
      case 'End':
        e.preventDefault()
        setActiveIndex(last)
        return
      default:
        break
    }

    if (isTypeaheadKey(e)) {
      e.preventDefault()
      const match = typeahead(e.key)
      if (match >= 0) setActiveIndex(match)
    }
  }

  /**
   * The search field's keys: the arrows walk the rows shown, ⏎ picks, Tab
   * leaves; Escape is the popup's escape layer's. Typing is the field's own.
   */
  function handleSearchKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    const visible = options.map((_, i) => i).filter(shown)
    const at = visible.indexOf(activeIndex)
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        e.preventDefault()
        if (visible.length === 0) return
        const next = e.key === 'ArrowDown' ? Math.min(visible.length - 1, at + 1) : Math.max(0, at - 1)
        setActiveIndex(visible[next])
        return
      }
      case 'Enter':
        e.preventDefault()
        e.stopPropagation()
        if (at >= 0) commit(activeIndex)
        return
      case 'Tab':
        closePopup(false)
        return
    }
  }

  /** A new query lands on the first match in the searched group; an emptied one keeps the row. */
  function changeQuery(next: string) {
    setQuery(next)
    if (!search || !next.trim()) return
    const first = options.findIndex((o) => o.group === search.group && search.match(o, next))
    if (first >= 0) setActiveIndex(first)
  }

  const isPill = variant === 'pill'
  const isTag = variant === 'tag'
  const isGhost = variant === 'ghost'
  const isDevice = variant === 'device'
  const isChip = variant === 'chip'
  const isSwatch = variant === 'swatch'
  const isBranch = variant === 'branch'
  const isAnswer = variant === 'answer' || variant === 'answer-touch'
  // 3a paints the ghost trigger in two states only: bare, or lit. Open and
  // "narrowing something" are the same state — both mean it has the floor.
  const lit = isGhost && (open || active)
  // Counts need a column that does not move between rows, so the ✓ gutter is
  // reserved for every row as soon as one option carries a count (3b).
  const reserveCheck = options.some((o) => o.count !== undefined || o.trail !== undefined)
  // 1e's pill borrows the hue for its border only; 1b's tag pill is filled
  // with it, and brightens on open (border .4 -> .7, fill .1 -> .16).
  const hue = selected?.dotColor
  const triggerStyle: CSSProperties | undefined = !hue
    ? undefined
    : isTag
      ? { borderColor: tint(hue, open ? 70 : 40), background: tint(hue, open ? 16 : 10) }
      : isPill
        ? { borderColor: tint(hue, 40) }
        : undefined

  /** One option's row, in the variant's own drawing. */
  const renderRow = (index: number) => {
    const option = options[index]
    const isSelected = option.value === value
    const isActive = index === activeIndex
    if (isChip) {
      return (
        <ChipRow
          key={String(option.value)}
          id={optionId(index)}
          option={option}
          selected={isSelected}
          active={isActive}
          onHover={() => setActiveIndex(index)}
          onPick={() => commit(index)}
        />
      )
    }
    if (isSwatch) {
      return (
        <SwatchRow
          key={String(option.value)}
          id={optionId(index)}
          option={option}
          selected={isSelected}
          active={isActive}
          onHover={() => setActiveIndex(index)}
          onPick={() => commit(index)}
        />
      )
    }
    if (isBranch) {
      return (
        <BranchRow
          key={String(option.value)}
          id={optionId(index)}
          option={option}
          selected={isSelected}
          active={isActive}
          onHover={() => setActiveIndex(index)}
          onPick={() => commit(index)}
        />
      )
    }
    if (isDevice || isAnswer) {
      return (
        <DeviceRow
          key={String(option.value)}
          id={optionId(index)}
          option={option}
          selected={isSelected}
          active={isActive}
          onHover={() => setActiveIndex(index)}
          onPick={() => commit(index)}
        />
      )
    }
    return (
      <div
        key={String(option.value)}
        id={optionId(index)}
        role="option"
        aria-selected={isSelected}
        data-label={option.label}
        data-active={isActive || undefined}
        onMouseMove={() => setActiveIndex(index)}
        onClick={() => commit(index)}
        // 1b rows: 7px/9px inside a 7px radius, 8px gap. The
        // canvas paints hover and selection the SAME tint, which
        // would leave an arrowing keyboard user unable to tell
        // the two apart — so the active row keeps the accent
        // tint and only selection uses the canvas's.
        aria-disabled={option.inert || undefined}
        className={[
          'flex shrink-0 items-center gap-2 rounded-[7px] px-[9px] py-[7px]',
          option.inert ? 'cursor-default opacity-[.38]' : 'cursor-pointer',
          isActive && !option.inert
            ? 'bg-accent/10'
            : isSelected
              ? 'bg-line/9'
              : '',
          isSelected ? 'text-accent' : 'text-ink-100',
        ]
          .filter(Boolean)
          .join(' ')}
      >
        {option.dotColor && (
          <span
            aria-hidden
            className="block h-1.5 w-1.5 shrink-0 rounded-full"
            style={{ background: option.dotColor }}
          />
        )}
        <span className="min-w-0 flex-1 truncate">{option.label}</span>
        {option.count !== undefined && (
          <span aria-hidden className="shrink-0 text-ink-900/60">
            {option.count}
          </span>
        )}
        {option.trail && (
          <span className="shrink-0 font-mono fs-10 tracking-[0.04em] text-ink-900/60">
            {option.trail}
          </span>
        )}
        {(isSelected || reserveCheck) && (
          <span
            aria-hidden
            className={`shrink-0 fs-10 text-accent ${isSelected ? '' : 'opacity-0'}`}
          >
            ✓
          </span>
        )}
      </div>
    )
  }

  /** Rows in runs that share a `group`, each run under its heading. */
  const renderRuns = (indices: readonly number[]) =>
    groupRuns(options, indices).map((run) => {
      const rows = run.indices.map(renderRow)
      if (run.group === undefined) return <Fragment key={`run-${run.indices[0]}`}>{rows}</Fragment>
      const headingId = `${listboxId}-group-${run.indices[0]}`
      return (
        <div key={headingId} role="group" aria-labelledby={headingId} className="flex shrink-0 flex-col gap-0.5">
          <div
            id={headingId}
            role="presentation"
            className={
              isBranch
                ? // 63c: 6px/9px/3px, mono 9.5 at .12em.
                  'px-[9px] pb-[3px] pt-1.5 font-mono fs-9.5 tracking-[0.12em] text-ink-900/50'
                : // 1f: 8px/10px/4px, mono 9.5 at .18em in muted ink.
                  'px-2.5 pb-1 pt-2 font-mono fs-9.5 tracking-[0.18em] text-ink-900/60'
            }
          >
            {run.group}
          </div>
          {rows}
        </div>
      )
    })

  const allIndices = options.map((_, i) => i)
  const searched = search ? allIndices.filter((i) => options[i].group === search.group && shown(i)) : []

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        id={id}
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={listboxId}
        aria-activedescendant={open && options.length > 0 ? optionId(activeIndex) : undefined}
        aria-label={aria['aria-label']}
        aria-labelledby={aria['aria-labelledby']}
        aria-describedby={open && footer ? footerId : undefined}
        title={title}
        disabled={disabled}
        data-value={String(value)}
        data-variant={variant}
        onClick={() => (open ? closePopup(true) : openPopup())}
        onKeyDown={handleKeyDown}
        style={triggerStyle}
        aria-invalid={(isBranch && invalid) || undefined}
        className={[
          // No width here on purpose: `className` is the only source of one,
          // so a caller's `w-[200px]` never has to out-order a built-in
          // `w-full` in the stylesheet (see the v4 footguns in web/CLAUDE.md).
          'relative inline-flex min-w-0 cursor-pointer items-center text-left disabled:cursor-not-allowed disabled:opacity-50',
          isGhost || isChip ? 'gap-[5px]' : isDevice || isSwatch ? 'gap-2.5' : isBranch || isAnswer ? 'gap-2' : 'gap-1.5',
          // The ghost branch owns its own ink in both states, so it must not
          // also inherit `text-ink-100` — two colour utilities on one
          // element are settled by stylesheet order, not by this array's.
          isGhost || isChip ? '' : 'text-ink-100',
          isChip
            ? // 61h's model chip: 4px/8px/4px/10px in a 999px hairline, mono
              // 10.5px; open lights the border to .3 over a .14 fill.
              [
                'whitespace-nowrap rounded-full border py-1 pl-2.5 pr-2 font-mono fs-10.5 text-ink-400/85',
                'transition-[background-color,border-color] duration-[180ms] ease-out',
                open
                  ? 'border-line/30 bg-line/14'
                  : 'border-line/14 bg-transparent hover:bg-line/6',
              ].join(' ')
            : isGhost
            ? // 3a's origin trigger: 3px/7px inside a 6px radius, the heading's
              // own mono face at a looser .04em, transparent until it is lit.
              [
                'rounded-md border px-[7px] py-[3px] font-mono fs-10 tracking-[0.04em]',
                'transition-[background-color,border-color,color] duration-[180ms] ease-out',
                lit
                  ? 'border-line/22 bg-line/12 text-sky-soft'
                  : 'border-transparent bg-transparent text-inherit hover:bg-line/10',
              ].join(' ')
            : isBranch
            ? // 63c's BASE field: 9px/12px inside a 9px radius over the well,
              // mono 12px, so it lines up with BRANCH above it; the edge is the
              // soft error ink while an error stands, the accent while open.
              [
                'overflow-hidden rounded-[9px] border bg-space/60 px-3 py-[9px] font-mono fs-12',
                'transition-[border-color] duration-[180ms] ease-[ease]',
                invalid ? 'border-danger-pale/50' : open ? 'border-accent/50' : 'border-line/18',
              ].join(' ')
            : isSwatch
            ? // 1f's colour field: 9px/12px inside a 10px radius, a .3 border
              // over the input well (space at .6), the dialog's 13px sans.
              [
                'rounded-[10px] border border-line/30 bg-space/60 px-3 py-[9px] font-sans fs-13',
                'transition-colors hover:border-accent/40 focus:border-accent/60 focus:outline-none',
              ].join(' ')
            : isDevice
              ? // 50g's DEVICE field: 9px/12px inside a 9px radius over the
                // field fill; the border lights to the accent at .5 while open,
                // `border-color .18s ease`.
                [
                  'rounded-[9px] border bg-space/60 px-3 py-[9px] font-sans',
                  'transition-[border-color] duration-[180ms] ease-[ease]',
                  open ? 'border-accent/50' : 'border-line/18',
                ].join(' ')
            : isAnswer
              ? // 88e: 34px, 11px sides, radius 8; 88g: 46px, radius 12.
                [
                  'border bg-space/45 px-[11px] font-sans transition-[border-color] duration-[180ms] ease-[ease]',
                  variant === 'answer' ? 'h-[34px] rounded-lg' : 'h-[46px] rounded-[12px]',
                  open ? 'border-accent/50' : 'border-line/18 hover:border-line/34',
                ].join(' ')
            : isTag
              ? // 1b's session-tag pill: 4px/9px/4px/10px inside a 999px
                // hue-tinted border over a hue fill, 11px/600 label, chevron
                // inline rather than in a gutter.
                [
                  'rounded-full border py-1 pl-2.5 pr-[9px] fs-11 font-semibold',
                  'transition-[background-color,border-color] duration-[180ms] ease-out',
                  font === 'mono' ? 'font-mono' : 'font-sans',
                ].join(' ')
              : isPill
                ? // 1e's target-tag pill: 3px/9px inside a 999px hue-tinted
                  // border, 11px/600 label, chevron in the right gutter.
                  [
                    'rounded-full border border-line/14 py-[3px] pl-[9px] pr-6 fs-11 font-semibold',
                    font === 'mono' ? 'font-mono' : 'font-sans',
                  ].join(' ')
                : // 1h's field: 8px/10px padding, a 26px right gutter for the
                  // chevron, 8px radius over the rgba(4,8,16,.6) fill.
                  [
                    'rounded-lg border border-line/14 bg-space/60 py-2 pl-2.5 pr-[26px] transition-colors',
                    'hover:border-accent/40 focus:border-accent/60 focus:outline-none',
                    triggerFont[font],
                  ].join(' '),
          className ?? '',
        ]
          .filter(Boolean)
          .join(' ')}
      >
        {selected?.dotColor && (
          <span
            aria-hidden
            className="block h-1.5 w-1.5 shrink-0 rounded-full"
            style={{ background: selected.dotColor }}
          />
        )}
        {isBranch ? (
          // 63c: the name, its note muted after it, then the caret pushed right.
          <>
            <span className="min-w-0 shrink truncate">{label}</span>
            {selected?.triggerTrail && (
              <span className="min-w-0 shrink-[100] truncate fs-10.5 text-ink-900/55">{selected.triggerTrail}</span>
            )}
            <span aria-hidden className="flex-1" />
          </>
        ) : isSwatch ? (
          // 1f: the swatch at 12×14 a block, the name at 600, the kind in mono 10.5.
          <>
            {selected?.swatch && <SwatchStrip colours={selected.swatch} size="trigger" />}
            <span className="min-w-0 truncate font-semibold">{label}</span>
            {(selected?.triggerTrail ?? selected?.trail) && (
              <span className="shrink-0 font-mono fs-10.5 text-ink-900/60">
                {selected?.triggerTrail ?? selected?.trail}
              </span>
            )}
            <span aria-hidden className="flex-1" />
          </>
        ) : isAnswer ? (
          <>
            <span
              className={[
                'min-w-0 shrink truncate',
                // A long name leaves its note a share.
                selected?.sub ? 'max-w-[70%]' : '',
                font === 'mono' ? 'font-mono font-medium' : 'font-semibold',
                variant === 'answer' ? (font === 'mono' ? 'fs-12.5' : 'fs-13') : font === 'mono' ? 'fs-13' : 'fs-14',
              ].join(' ')}
            >
              {label}
            </span>
            {selected?.sub && (
              <span className="min-w-0 shrink-[100] truncate fs-12 text-ink-900/85">{selected.sub}</span>
            )}
            <span aria-hidden className="flex-1" />
          </>
        ) : isDevice ? (
          // 50g: glyph, the name at 13px/600, the sub-line in mono 11px, then
          // the caret pushed right.
          <>
            {selected?.glyph && <span aria-hidden className="flex shrink-0 text-ink-100">{selected.glyph}</span>}
            <span className="shrink-0 fs-13 font-semibold text-ink-100">{label}</span>
            {selected?.sub && (
              <span className="min-w-0 truncate font-mono fs-11 text-ink-900/60">{selected.sub}</span>
            )}
            <span aria-hidden className="flex-1" />
          </>
        ) : (selected?.triggerTrail ?? selected?.trail) ? (
          // 6a: the choice at 600, the value it gives in mono after it.
          <>
            <span className="min-w-0 truncate font-semibold">{label}</span>
            <span className="shrink-0 font-mono fs-10.5 text-ink-900/60">{selected.triggerTrail ?? selected.trail}</span>
            <span aria-hidden className="flex-1" />
          </>
        ) : (
          <span className="min-w-0 flex-1 truncate">{label}</span>
        )}
        <span
          aria-hidden
          data-caret
          className={
            isChip
              ? 'block shrink-0 fs-8 text-ink-900/60'
              : isSwatch
              ? // 1f: 9px, inline at the right end.
                'block shrink-0 fs-9 text-ink-900/60'
              : isDevice || isBranch || isAnswer
              ? // 50g and 63c: 8px, inline, flips while open (`transform .2s ease`).
                `block shrink-0 fs-8 text-ink-900/60 transition-transform duration-200 ease-[ease] ${open ? 'rotate-180' : ''}`
              : isTag || isGhost
              ? // Inline, and it flips while the popup is open (1b, 3a).
                `block shrink-0 fs-8 opacity-70 transition-transform duration-200 ease-out ${open ? 'rotate-180' : ''}`
              : [
                  'pointer-events-none absolute top-1/2 -translate-y-1/2',
                  isPill
                    ? 'right-2 fs-9 text-ink-900/70'
                    : 'right-2.5 fs-11 text-ink-900/60',
                ].join(' ')
          }
        >
          ▾
        </span>
      </button>

      {open &&
        createPortal(
          <div
            ref={popupRef}
            // Keeps DOM focus on the trigger (or the search field) through a
            // click, so the control never fires a focusout that an ancestor
            // reads as "left the row". A press in the search field is its own.
            onMouseDown={(e) => {
              if (!(e.target instanceof HTMLInputElement)) e.preventDefault()
            }}
            className={[
              'orbital-no-drag orbital-popover-in fixed z-[60] flex max-w-[calc(100vw-16px)] flex-col p-[5px]',
              // Canvas 1b's shell, shared with `MenuButton` (see `POPUP_SHELL`).
              POPUP_SHELL,
              triggerFont[font],
            ].join(' ')}
          >
            <div
              role="listbox"
              id={listboxId}
              aria-label={aria['aria-label']}
              aria-labelledby={aria['aria-labelledby']}
              aria-activedescendant={options.length > 0 && shown(activeIndex) ? optionId(activeIndex) : undefined}
              className="flex min-h-0 flex-col gap-0.5 overflow-y-auto overscroll-contain"
              style={isSwatch ? { maxHeight: SWATCH_LIST_MAX_HEIGHT } : undefined}
            >
              {!search ? (
                renderRuns(allIndices)
              ) : (
                <>
                  {renderRuns(allIndices.filter((i) => options[i].group !== search.group))}
                  {/* 63c: a hairline, the search, then the searched group's list. */}
                  <div aria-hidden className="mx-[5px] my-[3px] h-px shrink-0 bg-line/10" />
                  <input
                    type="text"
                    autoFocus
                    spellCheck={false}
                    autoComplete="off"
                    aria-label={search.placeholder}
                    aria-controls={listboxId}
                    aria-activedescendant={shown(activeIndex) ? optionId(activeIndex) : undefined}
                    placeholder={search.placeholder}
                    value={query}
                    onChange={(e) => changeQuery(e.target.value)}
                    onKeyDown={handleSearchKeyDown}
                    className="mx-1 mb-1 mt-0.5 shrink-0 rounded-[7px] border border-line/14 bg-space/60 px-[9px] py-[7px] font-mono fs-11.5 text-ink-100 outline-none placeholder:text-ink-900/45"
                  />
                  <div
                    className="flex flex-col gap-0.5 overflow-y-auto overflow-x-hidden overscroll-contain"
                    style={{ maxHeight: search.maxHeight }}
                  >
                    {searched.map(renderRow)}
                    {searched.length === 0 && (
                      <div className="px-[9px] py-2 font-mono fs-10.5 text-ink-900/55">{search.empty(query.trim())}</div>
                    )}
                  </div>
                </>
              )}
            </div>
            {footer && isChip ? (
              // 61h: 6px/9px/4px under a .08 rule, mono 10px at .5.
              <div
                id={footerId}
                className="mt-0.5 shrink-0 border-t border-line/8 px-[9px] pb-1 pt-1.5 font-mono fs-10 leading-normal text-ink-900/50"
              >
                {footer}
              </div>
            ) : footer && (
              <div
                id={footerId}
                className="mx-[5px] mt-[3px] mb-0.5 shrink-0 border-t border-line/10 pt-1.5 font-mono fs-9.5 leading-[1.4] tracking-[.1em] text-ink-900/50"
              >
                {footer}
              </div>
            )}
          </div>,
          document.body,
        )}
    </>
  )
}

/**
 * One row of the `device` menu (canvas 50g `gOpts`): 8px/10px inside a 7px
 * radius, 10px gaps; the glyph, the name in sans 13px/600, the sub-line in
 * mono 10.5px filling the row, and the ✓ column. Inert rows are muted to
 * .5 and keep the default cursor. The selected row rests at .07, the active
 * one (hover or arrows) at .09 — 50g's hover tint.
 */
function DeviceRow<T>({
  id,
  option,
  selected,
  active,
  onHover,
  onPick,
}: {
  id: string
  option: SelectOption<T>
  selected: boolean
  active: boolean
  onHover: () => void
  onPick: () => void
}) {
  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      aria-disabled={option.inert || undefined}
      data-label={option.label}
      data-active={active || undefined}
      onMouseMove={onHover}
      onClick={onPick}
      className={[
        'flex shrink-0 items-center gap-2.5 rounded-[7px] px-2.5 py-2',
        option.inert ? 'cursor-default text-ink-900/50' : 'cursor-pointer text-ink-100',
        active ? 'bg-line/9' : selected ? 'bg-line/7' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {option.glyph && <span aria-hidden className="flex shrink-0">{option.glyph}</span>}
      {option.dotColor && (
        <span aria-hidden className="block h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: option.dotColor }} />
      )}
      {/* A folder or a title can be longer than the menu, and leaves its note a share; a device's name never is. */}
      <span className={`min-w-0 shrink truncate font-sans fs-13 font-semibold ${option.sub ? 'max-w-[65%]' : ''}`}>{option.label}</span>
      <span
        className={[
          'min-w-0 flex-1 truncate font-mono fs-10.5',
          option.inert ? 'text-ink-900/50' : 'text-ink-900/60',
        ].join(' ')}
      >
        {option.sub}
      </span>
      <span aria-hidden className={`shrink-0 font-mono fs-10 text-accent ${selected ? '' : 'opacity-0'}`}>
        ✓
      </span>
    </div>
  )
}

/**
 * The options at `indices` in runs that share a `group`, in their order: one
 * run per heading, and a run with no group for options that carry none.
 */
function groupRuns<T>(
  options: ReadonlyArray<SelectOption<T>>,
  indices: readonly number[],
): Array<{ group?: string; indices: number[] }> {
  const runs: Array<{ group?: string; indices: number[] }> = []
  for (const index of indices) {
    const option = options[index]
    const last = runs[runs.length - 1]
    if (last && last.group === option.group) last.indices.push(index)
    else runs.push({ group: option.group, indices: [index] })
  }
  return runs
}

/**
 * Artboard 1f's swatch: the colours side by side, 12×14 a block on the
 * trigger and 10×12 in the menu, inside a 4px radius ringed by the control
 * hairline.
 */
function SwatchStrip({ colours, size }: { colours: readonly string[]; size: 'trigger' | 'row' }) {
  const block = size === 'trigger' ? 'h-3.5 w-3' : 'h-3 w-2.5'
  return (
    <span aria-hidden className="flex shrink-0 overflow-hidden rounded-[4px] ring-1 ring-line/16">
      {colours.map((colour, i) => (
        <span key={i} className={`block ${block}`} style={{ background: colour }} />
      ))}
    </span>
  )
}

/**
 * One row of the `swatch` menu (artboard 1f): 7px/10px inside a 7px radius,
 * 9px gaps; a 14px ✓ column first, the swatch, the name (600 on the chosen
 * row, 500 on the rest), and the `trail` pushed right in mono 10px. The
 * chosen row rests on the row fill; the active one (hover or arrows) a step
 * brighter.
 */
function SwatchRow<T>({
  id,
  option,
  selected,
  active,
  onHover,
  onPick,
}: {
  id: string
  option: SelectOption<T>
  selected: boolean
  active: boolean
  onHover: () => void
  onPick: () => void
}) {
  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      aria-disabled={option.inert || undefined}
      data-label={option.label}
      data-active={active || undefined}
      onMouseMove={onHover}
      onClick={onPick}
      className={[
        'flex shrink-0 items-center gap-[9px] rounded-[7px] px-2.5 py-[7px] font-sans fs-13 text-ink-100',
        option.inert ? 'cursor-default opacity-[.38]' : 'cursor-pointer',
        active && !option.inert ? 'bg-line/10' : selected ? 'bg-line/7' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <span aria-hidden className={`w-3.5 shrink-0 text-accent ${selected ? '' : 'invisible'}`}>
        ✓
      </span>
      {option.swatch && <SwatchStrip colours={option.swatch} size="row" />}
      <span className={`min-w-0 truncate ${selected ? 'font-semibold' : 'font-medium'}`}>{option.label}</span>
      <span aria-hidden className="flex-1" />
      {option.trail && <span className="shrink-0 font-mono fs-10 text-ink-900/60">{option.trail}</span>}
    </div>
  )
}

/** A label with its `labelLead` stepped back into muted ink (canvas 63c: `origin/`). */
function LeadLabel<T>({ option }: { option: SelectOption<T> }) {
  const lead = option.labelLead
  if (!lead || !option.label.startsWith(lead)) return <>{option.label}</>
  return (
    <>
      <span className="text-ink-900/60">{lead}</span>
      {option.label.slice(lead.length)}
    </>
  )
}

/**
 * One row of the `branch` menu (canvas 63c, Worktree Group): 7px/9px inside a
 * 7px radius, the name in mono 11.5px with its `sub` under it in sans 11px,
 * or 6px/9px with its `trail` on the right in mono 10px; the ✓ trails. The
 * selected row rests at .07, the active one (hover or arrows) at .09.
 */
function BranchRow<T>({
  id,
  option,
  selected,
  active,
  onHover,
  onPick,
}: {
  id: string
  option: SelectOption<T>
  selected: boolean
  active: boolean
  onHover: () => void
  onPick: () => void
}) {
  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      data-label={option.label}
      data-active={active || undefined}
      onMouseMove={onHover}
      onClick={onPick}
      className={[
        'flex shrink-0 cursor-pointer items-center gap-2 rounded-[7px] px-[9px]',
        option.sub ? 'py-[7px]' : 'py-1.5',
        active ? 'bg-line/9' : selected ? 'bg-line/7' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="truncate whitespace-nowrap font-mono fs-11.5 text-ink-100">
          <LeadLabel option={option} />
        </span>
        {option.sub && <span className="truncate font-sans fs-11 text-ink-900/65">{option.sub}</span>}
      </span>
      {option.trail && <span className="flex-none font-mono fs-10 text-ink-900/50">{option.trail}</span>}
      <span aria-hidden className={`flex-none font-mono fs-10 text-accent ${selected ? '' : 'opacity-0'}`}>
        ✓
      </span>
    </div>
  )
}

/** A single printable character — anything else is a command key, not a search. */
function isTypeaheadKey(e: ReactKeyboardEvent): boolean {
  return e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey
}

/**
 * One row of the `chip` menu (canvas 61h): 7px/9px inside a 7px radius, 8px
 * gaps on the baseline; a 10px ✓ column first, the name in mono 11.5px, and
 * the `sub` description pushed right in sans 11px.
 */
function ChipRow<T>({
  id,
  option,
  selected,
  active,
  onHover,
  onPick,
}: {
  id: string
  option: SelectOption<T>
  selected: boolean
  active: boolean
  onHover: () => void
  onPick: () => void
}) {
  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      data-label={option.label}
      data-active={active || undefined}
      onMouseMove={onHover}
      onClick={onPick}
      className={[
        'flex shrink-0 cursor-pointer items-baseline gap-2 rounded-[7px] px-[9px] py-[7px] text-ink-100',
        active ? 'bg-line/8' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <span aria-hidden className="w-2.5 shrink-0 font-sans fs-11 text-accent">
        {selected ? '✓' : ''}
      </span>
      <span className="font-mono fs-11.5">{option.label}</span>
      <span aria-hidden className="flex-1" />
      {option.sub && <span className="whitespace-nowrap font-sans fs-11 text-ink-900/60">{option.sub}</span>}
    </div>
  )
}
