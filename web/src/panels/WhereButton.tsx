import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { ContextMenu } from '../ui/ContextMenu'
import type { MenuEntry } from '../ui/Menu'

/**
 * The where-row's path · mark · branch as one control (canvas `Feature -
 * Where row` 76a–76e; spec 2026-12-10-where-row-popup-and-menu-design).
 *
 * At rest it is the read-out it always was: no fill, no underline. Under the
 * pointer it takes the #PR button's hover (fill, ink, pointer) and, after
 * `WHERE_POPUP_DELAY_MS`, one popup that names the checkout in words and
 * holds every value the row cut. A click or a right-click opens the menu —
 * under the row's left edge or at the pointer — and a copy from it brings the
 * popup back with its receipt, which stays until the pointer leaves the
 * button (76c: "no timer").
 *
 * A stand-in ("naming…", "no worktree") is not pressable: no folder to act
 * on. It still answers the pointer with its popup, which says why.
 */

/** 76b: the popup waits this long under the pointer — the #PR tooltip's delay. */
export const WHERE_POPUP_DELAY_MS = 300

/** 76b: the popup's fixed width. */
const POPUP_WIDTH_PX = 300

/** The popup's left edge sits this far left of the button's, so its padding lines up with the path (76a `tipLeft`). */
const POPUP_INSET_PX = 4

/** 76c: the menu's floor — the transcript path menu's width. */
const MENU_MIN_WIDTH_PX = 232

export interface WhereButtonProps {
  /** Path, mark and branch as the row draws them; `hot` lifts their ink to the #PR hover's (76a). */
  children: (hot: boolean) => ReactNode
  /** The popup's rows, given whether a copy has just landed and what it was. */
  popup: (receipt: string | null) => ReactNode
  /**
   * The menu's rows; null for a stand-in, which has no menu. `onCopied` takes
   * the receipt's words once a copy landed.
   */
  menu: ((onCopied: (receipt: string) => void) => MenuEntry[]) | null
  /** The whole reading, for the screen reader. */
  label: string
  /** The box the popup must stay inside — the header row. */
  clampWithin: () => HTMLElement | null
}

export function WhereButton({ children, popup, menu, label, clampWithin }: WhereButtonProps) {
  const pressable = menu !== null
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | Element | null>(null)
  const [receipt, setReceipt] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const button = useRef<HTMLElement | null>(null)
  const wrapper = useRef<HTMLSpanElement | null>(null)
  const [popupLeft, setPopupLeft] = useState(-POPUP_INSET_PX)

  const cancel = () => {
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = null
  }
  useEffect(() => cancel, [])

  // A receipt lives until the pointer leaves the button; a press anywhere
  // else also puts it away, for when the pointer never came back to it.
  useEffect(() => {
    if (receipt === null) return
    const away = (e: PointerEvent) => {
      if (!wrapper.current?.contains(e.target as Node)) setReceipt(null)
    }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [receipt])

  const menuOpen = menuAt !== null
  const open = !menuOpen && (hovered || focused || receipt !== null)

  useLayoutEffect(() => {
    if (!open || !wrapper.current) return
    const bounds = clampWithin()?.getBoundingClientRect()
    if (!bounds) return
    const trigger = wrapper.current.getBoundingClientRect().left
    const left = Math.max(bounds.left - POPUP_INSET_PX, Math.min(trigger - POPUP_INSET_PX, bounds.right - POPUP_WIDTH_PX))
    setPopupLeft(left - trigger)
  }, [open, clampWithin])

  const onMouseEnter = () => {
    cancel()
    timer.current = setTimeout(() => setHovered(true), WHERE_POPUP_DELAY_MS)
  }
  const onMouseLeave = () => {
    cancel()
    setHovered(false)
    setReceipt(null)
  }
  const openMenu = (at: { x: number; y: number } | Element) => {
    cancel()
    setHovered(false)
    setReceipt(null)
    setMenuAt(at)
  }
  const onClick = () => {
    if (menuOpen) setMenuAt(null)
    else if (button.current) openMenu(button.current)
  }
  const onContextMenu = (e: ReactMouseEvent) => {
    e.preventDefault()
    openMenu({ x: e.clientX, y: e.clientY })
  }

  // Focus raises the popup only when it came from the keyboard: the menu
  // hands focus back to the button when it closes, and a popup rising then
  // would answer a press nobody made.
  const onFocus = (e: { currentTarget: Element }) => {
    let visible: boolean
    try {
      visible = e.currentTarget.matches(':focus-visible')
    } catch {
      visible = false
    }
    setFocused(visible)
  }

  const hot = hovered || focused || menuOpen || receipt !== null
  const content = (
    <span className="flex min-w-0 items-center gap-[9px]">{children(pressable && hot)}</span>
  )

  return (
    <span ref={wrapper} className="relative flex min-w-0 flex-[0_1_auto]">
      {pressable ? (
        <button
          ref={(el) => {
            button.current = el
          }}
          type="button"
          data-no-drag
          data-testid="where-button"
          data-hot={hot || undefined}
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={onClick}
          onContextMenu={onContextMenu}
          onMouseEnter={onMouseEnter}
          onMouseLeave={onMouseLeave}
          onFocus={onFocus}
          onBlur={() => setFocused(false)}
          className={[
            'group/where -mx-1 flex min-w-0 cursor-pointer items-center overflow-hidden rounded-[5px] px-1 py-0.5 text-left font-mono fs-11 leading-[calc(14px*var(--text-scale,1))] transition-colors duration-[120ms] ease-in-out',
            'focus-visible:shadow-[0_0_0_1px_color-mix(in_oklab,var(--color-accent)_70%,transparent)] focus-visible:outline-none',
            menuOpen ? 'bg-line/12' : hot ? 'bg-line/9' : '',
          ].join(' ')}
        >
          {content}
        </button>
      ) : (
        <span
          data-no-drag
          data-testid="where-button"
          aria-label={label}
          onMouseEnter={onMouseEnter}
          onMouseLeave={onMouseLeave}
          className="-mx-1 flex min-w-0 cursor-default items-center overflow-hidden px-1 py-0.5"
        >
          {content}
        </span>
      )}
      {open && (
        <span
          role="tooltip"
          style={{ left: popupLeft, width: POPUP_WIDTH_PX }}
          className="orbital-tooltip-in orbital-no-drag pointer-events-none absolute top-full z-20 mt-2 box-border flex flex-col gap-[9px] whitespace-normal rounded-lg border border-line/20 bg-panel/96 px-3 py-2.5 text-left shadow-[0_10px_26px_color-mix(in_oklab,_var(--color-shadow)_50%,_transparent)]"
        >
          {popup(receipt)}
        </span>
      )}
      {menu && menuAt && (
        <ContextMenu
          key={menuAt instanceof Element ? 'under' : `${menuAt.x},${menuAt.y}`}
          at={menuAt}
          entries={menu((words) => setReceipt(words))}
          aria-label="Where this session works"
          minWidthPx={MENU_MIN_WIDTH_PX}
          onClose={() => setMenuAt(null)}
        />
      )}
    </span>
  )
}
