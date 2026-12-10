import { useEffect, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { ContextMenu } from '../ui/ContextMenu'
import { Tooltip } from '../ui/Tooltip'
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
  /** The gap between the path and the reading — the row's own, which its fit measures with. */
  gapPx: number
}

export function WhereButton({ children, popup, menu, label, clampWithin, gapPx }: WhereButtonProps) {
  const pressable = menu !== null
  const [hot, setHot] = useState(false)
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | Element | null>(null)
  const [receipt, setReceipt] = useState<string | null>(null)
  const button = useRef<HTMLElement | null>(null)
  const wrapper = useRef<HTMLSpanElement | null>(null)

  // A row that stops being pressable — the session went back to setting up —
  // takes its open menu with it, or the menu would stay "open" with nothing
  // drawn and come back by itself later.
  useEffect(() => {
    if (!pressable) setMenuAt(null)
  }, [pressable])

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
  const openMenu = (at: { x: number; y: number } | Element) => {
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

  const lit = hot || menuOpen || receipt !== null
  const content = (
    <span className="flex min-w-0 items-center" style={{ gap: gapPx }}>
      {children(pressable && lit)}
    </span>
  )
  const hover = { onMouseEnter: () => setHot(true), onMouseLeave: () => setHot(false) }

  return (
    <span ref={wrapper} className="flex min-w-0 flex-[0_1_auto]">
      <Tooltip
        variant="panel"
        widthPx={POPUP_WIDTH_PX}
        insetPx={POPUP_INSET_PX}
        delayMs={WHERE_POPUP_DELAY_MS}
        clampWithin={clampWithin}
        wrapperClassName="flex min-w-0"
        suppressed={menuOpen}
        held={receipt !== null}
        onPointerLeave={() => setReceipt(null)}
        keyboardFocusOnly
        content={popup(receipt)}
      >
        {pressable ? (
          <button
            ref={(el) => {
              button.current = el
            }}
            type="button"
            data-no-drag
            data-testid="where-button"
            aria-label={label}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={onClick}
            onContextMenu={onContextMenu}
            {...hover}
            className={[
              '-mx-1 flex min-w-0 cursor-pointer items-center overflow-hidden rounded-[5px] px-1 py-0.5 text-left font-mono fs-11 leading-[calc(14px*var(--text-scale,1))] transition-colors duration-[120ms] ease-in-out',
              'focus-visible:shadow-[0_0_0_1px_color-mix(in_oklab,var(--color-accent)_70%,transparent)] focus-visible:outline-none',
              // 76a: the #PR button's hover fill, and the pressed fill while the menu is open.
              menuOpen ? 'bg-line/12' : lit ? 'bg-line/9' : '',
            ].join(' ')}
          >
            {content}
          </button>
        ) : (
          <span
            data-no-drag
            data-testid="where-button"
            aria-label={label}
            className="-mx-1 flex min-w-0 cursor-default items-center overflow-hidden px-1 py-0.5"
          >
            {content}
          </span>
        )}
      </Tooltip>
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
