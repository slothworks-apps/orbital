import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { KeyboardEvent as ReactKeyboardEvent, ReactElement, ReactNode, Ref, RefObject } from 'react'
import { useEscapeLayer } from './escapeLayer'
import { POPUP_SHELL, usePopupPosition } from './usePopupPosition'
import type { PopupAnchor, PopupPositionOptions } from './usePopupPosition'

export interface MenuItem {
  key: string
  label: string
  /** A glyph for the 20px column in front of the label (23c: "the 23b glyphs double as menu-row icons"). */
  icon?: ReactNode
  /** Mono read-out at the row's right end — 23c's stats row carries its numbers here. */
  detail?: ReactNode
  /** Still in the list and still focusable (a menu keeps its shape), but it does nothing. */
  disabled?: boolean
  /**
   * The row stands for what is already open (the subagent list's agent in the
   * panel): `aria-current` and a trailing ✓. Once any row in the menu sets
   * this — true or false — every row reserves the ✓ column, so marking one
   * does not shift the others.
   */
  selected?: boolean
  /**
   * Drawn as the row's content in place of icon, label and detail, so a caller
   * can draw a row `Menu` knows nothing about. The row keeps focus, keys,
   * `disabled`, `selected` and `onSelect`; `label` still drives type-ahead and
   * becomes the row's accessible name.
   */
  body?: ReactNode
  /**
   * Choosing the row leaves the menu open: it changes the menu's own rows
   * rather than acting (the context menu's Change tag, which swaps the tag
   * list in, and its back row).
   */
  keepsOpen?: boolean
  /**
   * The row's box, where the canvas draws it other than 23c's action row:
   * `option` is a switch row with a line under its label, 8px/10px
   * (canvas `Feature - Armed alert` 81c's moments); `dense` a list row at
   * least 28px tall, 3px/10px (81c's steps). Both go with a `body`.
   */
  size?: 'action' | 'option' | 'dense'
  /** The row is switched on: the hover fill at rest (81c, an armed moment's row). */
  lit?: boolean
  onSelect: () => void
}

/** A group title over the rows that follow it — not focusable, not an item. */
export interface MenuHeading {
  heading: string
  /**
   * Drawn as the path menu's caption instead (canvas `Feature - Path menu
   * glyphs` 1c, 1d): the text as written, not in caps — a file name or a path —
   * over a hairline of its own.
   */
  caption?: boolean
  /** A quiet read-out at the heading's right end (81c's `sound · Glass`). */
  detail?: ReactNode
  /**
   * A sub-heading inside a group, a notch smaller and fainter, with a
   * hairline running on after it (81c's IT FINISHES A STEP).
   */
  ruled?: boolean
}

/**
 * One fact in the menu's place of rows (canvas `Feature - Path menu glyphs`
 * 1c `+14 more`, NO MATCH, 1e NO ANSWER): mono, muted, never focused, hovered
 * or picked. `inset` lines it up with the labels past the glyph column.
 */
export interface MenuNote {
  note: string
  inset?: boolean
  /**
   * A sentence rather than a fact: sans 11.5 in the muted ink, inset past
   * the glyph column (81c's "Steps and the checklist can be picked when…").
   */
  prose?: boolean
}

/** A hairline between groups of rows. */
export const MENU_SEPARATOR = 'separator'

export type MenuEntry = MenuItem | MenuHeading | MenuNote | typeof MENU_SEPARATOR

/** What the trigger has to carry — spread it onto the button that opens the menu. */
export interface MenuTriggerProps {
  ref: Ref<HTMLButtonElement>
  'aria-haspopup': 'menu'
  'aria-expanded': boolean
  'aria-controls': string | undefined
  onClick: () => void
  onKeyDown: (e: ReactKeyboardEvent<HTMLButtonElement>) => void
}

export interface MenuButtonProps {
  entries: readonly MenuEntry[]
  /** The menu's accessible name. */
  'aria-label': string
  /** The trigger, drawn by the caller: the menu owns behaviour, not the button's look. */
  renderTrigger: (props: MenuTriggerProps, open: boolean) => ReactElement
  /** Told whenever the menu opens or closes — the header strip holds its form while it is open. */
  onOpenChange?: (open: boolean) => void
  /** Pin the popup's width (23c: 252px). Without it the popup takes its content's width. */
  widthPx?: number
  /** Which of the trigger's edges the popup lines up with. */
  align?: 'left' | 'right'
  /**
   * Which side of the trigger the popup takes when both fit (`usePopupPosition`'s
   * `prefer`). `above` for a trigger at the foot of a column — Settings' Send
   * feedback (canvas `Feature - Feedback` 61c) opens upward.
   */
  prefer?: 'below' | 'above'
  /** Keep the popup inside this element's horizontal extent (`usePopupPosition`'s `withinRef`). */
  withinRef?: RefObject<HTMLElement | null>
  /** Trigger to popup, where the canvas draws it other than `POPUP_GAP`. */
  gapPx?: number
  /** Drawn in the shell under the list, outside its scroll and outside `role="menu"`: a key-hint strip. */
  footer?: ReactNode
  /**
   * At most this many items visible; past it the list scrolls inside the
   * shell. The ceiling is measured off the rendered rows, so it holds for
   * any row height — a custom `body` included. Without it the list takes
   * its content's height.
   */
  maxRows?: number
}

/** Trigger to popup, the same 4px as `Select`'s (23c: the menu starts 4px under the ⋯). */
const POPUP_GAP = 4
/** Type-ahead buffer lifetime, the same as `Select`'s. */
const TYPEAHEAD_MS = 500

const isItem = (entry: MenuEntry): entry is MenuItem =>
  entry !== MENU_SEPARATOR && !('heading' in entry) && !('note' in entry)

/** Focus a row and bring it into the list's scrolled view, as little as it takes. */
function focusRow(row: HTMLElement | null | undefined) {
  if (!row) return
  row.focus({ preventScroll: true })
  // Optional: jsdom does not implement it.
  row.scrollIntoView?.({ block: 'nearest' })
}

/**
 * A menu button: a trigger, and a `role="menu"` of actions under it. The
 * sibling of `ui/Select` for a list of things to DO rather than a value to
 * pick — same portalled, positioned shell (`usePopupPosition`, `POPUP_SHELL`),
 * same escape layer, same outside-press dismissal.
 *
 * Unlike `Select`, focus moves INTO the menu (the WAI-ARIA menu button
 * pattern): each row is a real focus target, so a screen reader announces the
 * row it lands on, and closing hands focus back to the trigger.
 *
 * Keys — on the trigger: Enter, Space and ArrowDown open on the first row,
 * ArrowUp on the last. In the menu: arrows move and wrap, Home/End jump,
 * Enter/Space run the row, a letter jumps to the next row starting with it,
 * Escape and Tab close back to the trigger.
 *
 * Besides rows, `entries` can hold hairlines (`MENU_SEPARATOR`) and group
 * headings (`MenuHeading`); neither is an item, so the keys above — arrows,
 * Home/End, type-ahead — never land on one. A row can mark itself `selected`
 * and draw its own `body`; `maxRows` caps the list and scrolls it inside the
 * shell, the focused row kept in view.
 *
 * The open menu itself is `MenuPopup`, which `ContextMenu` shares.
 */
export function MenuButton({
  entries,
  renderTrigger,
  onOpenChange,
  widthPx,
  align = 'right',
  prefer = 'below',
  withinRef,
  gapPx = POPUP_GAP,
  footer,
  maxRows,
  ...aria
}: MenuButtonProps) {
  const menuId = useId()
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const [open, setOpen] = useState(false)
  /** Which row takes focus when the menu has just opened. */
  const [initial, setInitial] = useState<'first' | 'last'>('first')

  const latestOnOpenChange = useRef(onOpenChange)
  latestOnOpenChange.current = onOpenChange
  useEffect(() => {
    latestOnOpenChange.current?.(open)
    // A menu that unmounts while open closes as far as its owner knows too —
    // otherwise whatever it holds (the strip's form) would stay held.
    return () => {
      if (open) latestOnOpenChange.current?.(false)
    }
  }, [open])

  const openMenu = useCallback((at: 'first' | 'last') => {
    setInitial(at)
    setOpen(true)
  }, [])

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false)
    if (restoreFocus) triggerRef.current?.focus()
  }, [])

  function handleTriggerKeyDown(e: ReactKeyboardEvent<HTMLButtonElement>) {
    if (open) return
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      openMenu('first')
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      openMenu('last')
    }
  }

  const trigger = renderTrigger(
    {
      ref: triggerRef,
      'aria-haspopup': 'menu',
      'aria-expanded': open,
      'aria-controls': open ? menuId : undefined,
      onClick: () => (open ? close(true) : openMenu('first')),
      onKeyDown: handleTriggerKeyDown,
    },
    open,
  )

  return (
    <>
      {trigger}
      {open && (
        <MenuPopup
          id={menuId}
          aria-label={aria['aria-label']}
          entries={entries}
          anchorRef={triggerRef}
          position={{ gap: gapPx, prefer, align, withinRef }}
          widthPx={widthPx}
          footer={footer}
          maxRows={maxRows}
          initial={initial}
          onClose={close}
          // The trigger toggles the menu itself; a press on it is not outside.
          insideRef={triggerRef}
        />
      )}
    </>
  )
}

export interface MenuPopupProps {
  id?: string
  entries: readonly MenuEntry[]
  /** The menu's accessible name. */
  'aria-label': string
  /** What the shell hangs off — the trigger, or the context menu's point. */
  anchorRef: RefObject<PopupAnchor | null>
  position: PopupPositionOptions
  widthPx?: number
  footer?: ReactNode
  maxRows?: number
  /** Which row takes focus as the menu appears. */
  initial: 'first' | 'last'
  /**
   * Names the set of rows on show. When it changes, the rows were swapped in
   * place (the context menu's tag view) and focus goes to the new first row.
   */
  view?: string
  /** Asked to close: Escape, Tab, a press outside, or a row that ran. Focus goes back where it came from on `restoreFocus`. */
  onClose: (restoreFocus: boolean) => void
  /** A press on this element is not a press outside (`MenuButton`'s trigger). */
  insideRef?: RefObject<Element | null>
  /**
   * Leave focus where it is: the rows light under the pointer instead of
   * taking focus, and a press on one does not move focus either. For a menu
   * over a text field (the text context menu), which would otherwise blur
   * the field — and a field that commits or closes on blur is gone before
   * any row runs. Its keys are Escape alone.
   */
  keepsFocus?: boolean
  /** ⌫ or ← in the menu: the rows on show were swapped in, and this puts the earlier ones back. */
  onBack?: () => void
}

/**
 * The open menu: the portalled shell, its rows and their keys — everything
 * `MenuButton` describes once the trigger has done its part. Mounted only
 * while open, so the type-ahead buffer and the focused-row memory start
 * fresh with every opening.
 */
export function MenuPopup({
  id,
  entries,
  anchorRef,
  position,
  widthPx,
  footer,
  maxRows,
  initial,
  view,
  onClose,
  insideRef,
  keepsFocus = false,
  onBack,
  ...aria
}: MenuPopupProps) {
  // The row under the pointer, when rows do not take focus (`keepsFocus`).
  const [pointed, setPointed] = useState<string | null>(null)
  const popupRef = useRef<HTMLDivElement | null>(null)
  const itemRefs = useRef<(HTMLDivElement | null)[]>([])
  const search = useRef({ query: '', at: 0 })
  /** The key of the row that last took focus; see the re-focus effect. */
  const focusedKey = useRef<string | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)

  const items = entries.filter(isItem)
  const marksSelection = items.some((item) => item.selected !== undefined)

  const latestOnClose = useRef(onClose)
  latestOnClose.current = onClose
  const close = useCallback((restoreFocus: boolean) => latestOnClose.current(restoreFocus), [])

  useEscapeLayer(true, () => close(true))

  // The ceiling: the bottom edge of the `maxRows`-th item, headings and
  // hairlines above it included, so it holds for any row height. The list is
  // the rows' offset parent, so its own scroll does not move the number.
  // Written straight onto the list, the way `usePopupPosition` writes the
  // shell, and on every commit, since rows can change under an open list.
  // Declared before the positioning and the focus-on-open effects, which
  // run in this order: the shell is placed at its capped height, and the
  // row focused on opening (the last one, from ArrowUp) is scrolled into a
  // list that is already capped.
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    const last = maxRows === undefined || items.length <= maxRows ? null : itemRefs.current[maxRows - 1]
    list.style.maxHeight = last ? `${last.offsetTop + last.offsetHeight}px` : ''
  })

  usePopupPosition(true, anchorRef, popupRef, position)

  // Into the menu on open. A layout effect, so the first row already holds
  // focus in the frame the menu appears.
  useLayoutEffect(() => {
    if (items.length === 0 || keepsFocus) return
    // A disabled row does nothing, so it is not where the menu starts
    // (canvas `Feature - Path menu glyphs` 1h); a menu of nothing but
    // disabled rows still takes focus, on its end row.
    const order = items.map((_, i) => i)
    if (initial === 'last') order.reverse()
    // A menu of switches (`lit`) starts on its first switched-on row. With
    // none on, the list takes focus and no row is highlighted: the focus
    // fill reads like a row that is on (canvas `Feature - Armed alert` 81c).
    if (items.some((item) => item.lit !== undefined)) {
      const on = order.find((i) => items[i].lit && !items[i].disabled)
      if (on === undefined) listRef.current?.focus({ preventScroll: true })
      else focusRow(itemRefs.current[on])
      return
    }
    const start = order.find((i) => !items[i].disabled) ?? order[0]
    focusRow(itemRefs.current[start])
    // Only on opening: re-running on every render would yank focus back to
    // the first row under a pointer that has moved on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Rows swapped in place: the row that had focus is gone, so the new set
  // starts at its top, and a half-typed type-ahead belongs to the old one.
  const shownView = useRef(view)
  useLayoutEffect(() => {
    if (shownView.current === view) return
    shownView.current = view
    search.current = { query: '', at: 0 }
    focusRow(itemRefs.current[0])
  }, [view])

  // Focus that falls out of an open list. An agent that ends while the list
  // is open moves its row to another group; React moves the node, and
  // Chromium blurs a focused node it moves, dropping focus to <body> and the
  // arrows with it (spec 2026-09-24-subagent-list-design § 2: keyboard focus
  // stays where it was). After every commit while open, focus that fell to
  // <body> goes back to the row that last had it (`focusedKey`). Focus the
  // user moved somewhere else is left there.
  useLayoutEffect(() => {
    if (focusedKey.current === null) return
    const active = document.activeElement
    if (active !== null && active !== document.body) return
    const index = items.findIndex((item) => item.key === focusedKey.current)
    if (index >= 0) focusRow(itemRefs.current[index])
  })

  // `pointerdown`, not `click`, like `Select`: closing on click would land
  // after the next control had already been pressed.
  useEffect(() => {
    const onPointerDown = (e: PointerEvent | MouseEvent) => {
      const target = e.target
      if (!(target instanceof Node)) return
      if (insideRef?.current?.contains(target) || popupRef.current?.contains(target)) return
      close(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [close, insideRef])

  function run(item: MenuItem) {
    if (item.disabled) return
    if (!item.keepsOpen) close(true)
    item.onSelect()
  }

  const focusedIndex = () => itemRefs.current.findIndex((el) => el === document.activeElement)
  const focusAt = (index: number) => focusRow(itemRefs.current[(index + items.length) % items.length])

  function typeahead(char: string): number {
    const now = Date.now()
    const query = (now - search.current.at > TYPEAHEAD_MS ? '' : search.current.query) + char.toLowerCase()
    search.current = { query, at: now }
    const current = focusedIndex()
    const from = query.length === 1 ? current + 1 : current
    for (let i = 0; i < items.length; i++) {
      const index = (from + i + items.length) % items.length
      if (items[index].label.toLowerCase().startsWith(query)) return index
    }
    return -1
  }

  function handleMenuKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    const current = focusedIndex()
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault()
        focusAt(current + 1)
        return
      case 'ArrowUp':
        e.preventDefault()
        focusAt(current < 0 ? items.length - 1 : current - 1)
        return
      case 'Home':
        e.preventDefault()
        focusAt(0)
        return
      case 'End':
        e.preventDefault()
        focusAt(items.length - 1)
        return
      case 'Enter':
      case ' ':
        e.preventDefault()
        if (current >= 0) run(items[current])
        return
      case 'Backspace':
      case 'ArrowLeft':
        if (!onBack) break
        e.preventDefault()
        onBack()
        return
      case 'Tab':
        // The menu is portalled to the end of <body>; letting Tab run from
        // there would drop focus outside the app. Back to the trigger instead.
        e.preventDefault()
        close(true)
        return
      default:
        break
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const match = typeahead(e.key)
      if (match >= 0) focusAt(match)
    }
  }

  let itemIndex = 0
  return createPortal(
    // The shell is what `usePopupPosition` places and caps against the
    // viewport; the list inside it is the menu, and the part that
    // scrolls — under `maxRows`, or when the viewport is the tighter cap.
    <div
      ref={popupRef}
      // 23c form 4: the shell's inset around the list, and the popup
      // shell Select's listbox wears (`POPUP_SHELL`).
      className={['orbital-no-drag orbital-popover-in fixed z-[60] flex max-w-[calc(100vw-16px)] flex-col p-1.5', POPUP_SHELL].join(' ')}
      style={widthPx === undefined ? undefined : { width: `${widthPx}px` }}
    >
      <div
        ref={listRef}
        id={id}
        role="menu"
        aria-label={aria['aria-label']}
        // Focusable, so a pointer over a disabled row can take focus off the lit one.
        tabIndex={-1}
        onKeyDown={handleMenuKeyDown}
        // 23c form 4's gap between rows. `relative` makes the list the
        // rows' offset parent, which the ceiling is measured against.
        className="relative flex min-h-0 flex-col gap-0.5 overflow-y-auto outline-none"
      >
        {entries.map((entry, i) => {
          if (entry === MENU_SEPARATOR) {
            return (
              <div
                key={`separator-${i}`}
                role="separator"
                className="mx-0.5 my-1 h-px shrink-0 bg-line/10"
              />
            )
          }
          if ('note' in entry) {
            return (
              <div
                key={`note-${i}`}
                role="presentation"
                // 1c's `more` row: mono 10.5 at .5, inset past the glyph
                // column; 1e's fact at .6, level with the rows' own padding.
                className={
                  entry.prose
                    ? 'shrink-0 cursor-default text-pretty pt-1.5 pb-1 pl-10 pr-3 font-sans fs-11.5 leading-[1.5] text-ink-900/60'
                    : [
                        'shrink-0 cursor-default pt-1.5 pb-[5px] pr-2 font-mono fs-10.5',
                        entry.inset ? 'pl-[38px] text-ink-900/50' : 'pl-2 text-ink-900/60',
                      ].join(' ')
                }
              >
                {entry.note}
              </div>
            )
          }
          if ('heading' in entry && entry.caption) {
            return (
              <div
                key={`caption-${i}`}
                role="presentation"
                // 1c/1d's caption: mono 9.5 at .1em in the soft ink, over a hairline.
                className="mx-[5px] mt-[3px] mb-0.5 shrink-0 truncate border-b border-line/10 pb-1.5 font-mono fs-9.5 tracking-[.1em] text-ink-900/55"
              >
                {entry.heading}
              </div>
            )
          }
          if (!isItem(entry) && entry.ruled) {
            return (
              <div
                key={`heading-${i}`}
                role="presentation"
                // 81c's sub-heading: mono 9 at .16em in the caption ink, a hairline after it.
                className="flex shrink-0 items-center gap-2 px-3 pt-[9px] pb-1 font-mono fs-9 uppercase tracking-[.16em] text-ink-900/45"
              >
                {entry.heading}
                <span aria-hidden className="block h-px flex-1 bg-line/10" />
              </div>
            )
          }
          if (!isItem(entry) && entry.detail !== undefined) {
            return (
              <div
                key={`heading-${i}`}
                role="presentation"
                // 81c's head: 25a's title with a read-out at its right end.
                className="flex shrink-0 items-center gap-2 pt-[7px] pr-2.5 pb-1.5 pl-3 font-mono fs-9.5 uppercase tracking-[.18em] text-ink-900/60"
              >
                {entry.heading}
                <span aria-hidden className="flex-1" />
                <span className="normal-case tracking-[.04em] text-ink-900/45">{entry.detail}</span>
              </div>
            )
          }
          if (!isItem(entry)) {
            return (
              <div
                key={`heading-${i}`}
                role="presentation"
                // 25a's group titles: mono caps in the soft ink, set in
                // from the rows' edge; the first one gets more room
                // above it than the ones between groups.
                className={[
                  'shrink-0 px-2.5 font-mono fs-9.5 uppercase tracking-[.18em] text-ink-900/60',
                  i === 0 ? 'pt-2 pb-1.5' : 'py-1.5',
                ].join(' ')}
              >
                {entry.heading}
              </div>
            )
          }
          const index = itemIndex++
          return (
            <div
              key={entry.key}
              ref={(el) => {
                itemRefs.current[index] = el
              }}
              role="menuitem"
              tabIndex={-1}
              aria-label={entry.body === undefined ? undefined : entry.label}
              aria-disabled={entry.disabled || undefined}
              aria-current={entry.selected ? 'true' : undefined}
              onClick={() => run(entry)}
              onFocus={() => {
                focusedKey.current = entry.key
              }}
              // Pointer and keyboard share one highlight: the row under
              // the pointer IS the focused row, so arrowing on from a
              // hover starts where the eye is. Without scrolling: a
              // list that moved under the pointer would hand the
              // highlight to the next row.
              // A disabled row does not answer the pointer (canvas
              // `Feature - Path menu glyphs` 1h): the list takes focus
              // instead, so no row is lit.
              onMouseMove={(e) => {
                if (keepsFocus) {
                  setPointed(entry.disabled ? null : entry.key)
                  return
                }
                const to = entry.disabled ? listRef.current : e.currentTarget
                if (to && document.activeElement !== to) to.focus({ preventScroll: true })
              }}
              onMouseLeave={keepsFocus ? () => setPointed(null) : undefined}
              // Pressing a row would move focus to it — out of the field
              // a `keepsFocus` menu was opened over.
              onMouseDown={keepsFocus ? (e) => e.preventDefault() : undefined}
              data-pointed={keepsFocus && pointed === entry.key ? '' : undefined}
              // 23c form 4's rows: padding, radius, gap, the icon column
              // and the label's type. The canvas lights the first row at
              // the strip's hover fill — that is the focused row. 25a/25c
              // give the selected row a fill of its own; a focused
              // selected row reads as focused, so it only applies while
              // the row is not focused.
              className={[
                'group flex shrink-0 cursor-pointer items-center gap-2.5 rounded-[7px] outline-none',
                // 81c's two row boxes; 23c's otherwise.
                entry.size === 'option' ? 'px-2.5 py-2' : entry.size === 'dense' ? 'min-h-7 px-2.5 py-[3px]' : 'px-2 py-[7px]',
                entry.lit ? 'bg-line/8' : '',
                'text-ink-200/90 focus:bg-line/9 focus:text-ink-100',
                'aria-[current=true]:not-focus:bg-line/10',
                'aria-disabled:cursor-default aria-disabled:opacity-50',
                'data-[pointed]:bg-line/9 data-[pointed]:text-ink-100',
              ].join(' ')}
            >
              {entry.body !== undefined ? (
                <div className="min-w-0 flex-1">{entry.body}</div>
              ) : (
                <>
                  <span
                    aria-hidden
                    className="grid w-5 shrink-0 place-items-center text-ink-500/70 group-focus:text-ink-500/85 group-data-[pointed]:text-ink-500/85"
                  >
                    {entry.icon}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-sans fs-12.5 font-semibold">{entry.label}</span>
                  {entry.detail !== undefined && (
                    <span className="shrink-0 font-mono fs-10 text-ink-900/50">{entry.detail}</span>
                  )}
                </>
              )}
              {marksSelection && (
                // 25a's mark: a fixed column in the accent, kept on
                // every row so marking one shifts none.
                <span aria-hidden className="block w-3 shrink-0 fs-11 text-accent">
                  {entry.selected ? '✓' : null}
                </span>
              )}
            </div>
          )
        })}
      </div>
      {footer}
    </div>,
    document.body,
  )
}
