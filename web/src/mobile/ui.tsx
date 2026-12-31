import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { usePresence } from '../ui/usePresence'
import { registerSheet } from './state'

/**
 * One phone screen (9a–9i): the header pinned at the top, the body
 * scrolling under it (or, with `scroll={false}`, handing the height to a
 * child that scrolls itself — the transcript), an optional footer pinned
 * at the bottom.
 */
export function MobileScreen({
  header,
  children,
  footer,
  scroll = true,
  divider = true,
  glow = false,
}: {
  header?: ReactNode
  children: ReactNode
  footer?: ReactNode
  scroll?: boolean
  /** The header's bottom rule; 9a's list header runs straight into its chips without one. */
  divider?: boolean
  /** 9a's faint violet and cyan light behind the list. */
  glow?: boolean
}) {
  return (
    <main className="relative flex h-full min-h-0 flex-col">
      {glow && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_320px_260px_at_20%_10%,color-mix(in_oklab,var(--color-nebula-a)_13%,transparent),transparent),radial-gradient(ellipse_360px_300px_at_90%_85%,color-mix(in_oklab,var(--color-nebula-b)_8%,transparent),transparent)]"
        />
      )}
      {header && (
        <header className={['relative shrink-0', divider ? 'border-b border-line/14 bg-space/92' : ''].join(' ')}>
          {header}
        </header>
      )}
      <div className={['relative', scroll ? 'min-h-0 flex-1 overflow-y-auto' : 'flex min-h-0 flex-1 flex-col'].join(' ')}>
        {children}
      </div>
      {footer && <div className="relative shrink-0">{footer}</div>}
    </main>
  )
}

/**
 * 9a–9i's two button kinds: filled cyan for the screen's one action, outlined
 * for the rest. `sheet` is the pair inside a bottom sheet (canvas 10b, 10g):
 * a tighter glow on the primary, a smaller label and a brighter rule on the
 * secondary.
 */
type ButtonProps = {
  children: ReactNode
  onClick?: () => void
  disabled?: boolean
  type?: 'button' | 'submit'
  variant?: 'screen' | 'sheet'
  /** For a button whose label is a glyph (‹, ›). */
  'aria-label'?: string
}

/**
 * `ready={false}` is the primary that cannot be pressed yet because the
 * user still has something to choose (canvas `Feature - MCP approval`
 * 47c/47d): an outline in the muted ink rather than the faded fill
 * `disabled` gives, announced as `aria-disabled`. A press does nothing.
 *
 * `tone="light"` is the confirming action that is no accent action — Remove,
 * Leave group, Update <device> (canvas 50i, 50s): filled with the bright
 * ink, dark text, no bloom.
 *
 * `explains` is the disabled primary whose label is the reason it cannot be
 * pressed (canvas `Feature - New session harness` 65d START: "Add a task
 * link to start"): a faint fill with the label in a readable ink, rather
 * than the whole button faded.
 *
 * `variant="compact"` is the one at the end of a row (`Feature - Views` 69f
 * PHONE's Add beside its field): 44px tall, as wide as its word, no bloom.
 */
export function PrimaryButton({
  children, onClick, disabled, type = 'button', variant = 'screen', ready = true, tone = 'accent', explains = false,
}: Omit<ButtonProps, 'variant'> & {
  /**
   * `plain` and `plain-tall` are `Feature - Move session folder` 75c's
   * choices: the full-width fill without the bloom, 52px, and at least 56px
   * for a label with a line under it. `tall` is `Feature - Houston` 88g's
   * New session, 64px beside Houston's disc.
   */
  variant?: ButtonProps['variant'] | 'compact' | 'plain' | 'plain-tall' | 'tall'
  ready?: boolean; tone?: 'accent' | 'light'; explains?: boolean
}) {
  const fill = tone === 'light'
    ? 'bg-ink-100 text-space disabled:opacity-40'
    : explains
      ? 'bg-accent text-space-deep disabled:bg-accent/25 disabled:text-ink-100/60 disabled:shadow-none'
      : 'bg-accent text-space-deep disabled:opacity-35 disabled:shadow-none'
  return (
    <button
      type={type}
      onClick={ready ? onClick : undefined}
      disabled={disabled}
      aria-disabled={ready ? undefined : true}
      className={[
        variant === 'compact'
          ? 'flex h-11 shrink-0 items-center justify-center rounded-[10px] px-4 fs-14 font-bold'
          : variant === 'tall'
            ? 'flex h-16 min-w-0 flex-1 items-center justify-center gap-2.5 rounded-[18px] px-4 fs-15 font-bold'
          : variant === 'plain-tall'
            ? 'flex min-h-14 w-full items-center justify-center gap-2.5 rounded-[14px] px-4 py-2 fs-15 font-bold'
            : 'flex h-13 w-full items-center justify-center gap-2.5 rounded-[14px] px-4 fs-15 font-bold',
        ready ? fill : 'cursor-default border border-line/14 bg-transparent text-ink-900/50',
        !ready || tone === 'light' || variant === 'compact' || variant === 'plain' || variant === 'plain-tall' || variant === 'tall' ? '' : variant === 'sheet' ? 'shadow-[0_0_18px_color-mix(in_oklab,var(--color-accent)_30%,transparent)]' : 'shadow-[0_0_22px_color-mix(in_oklab,var(--color-accent)_30%,transparent)]',
      ].join(' ')}
    >
      {children}
    </button>
  )
}

/**
 * `variant="compact"` is the one inside a row (60d's Read again): as tall as
 * a touch target, as wide as its word.
 *
 * `variant="row-pill"` is the action of a one-line row (`Feature - Stop hook`
 * 1d PHONE): a 28px pill drawn inside a 44 × 64 target, which the caller
 * lays out at the pill's height with a negative margin.
 *
 * `variant="text"` is `compact` without its outline (`Feature - Views` 69f
 * PHONE's Remove on a host row): a 44px target at 14px, the word alone.
 *
 * `variant="square"` and `variant="bar"` are a pager's controls (`Feature -
 * Views` 69e): ‹ and › in a 44px square, and the wide ↩ between them, in a
 * fainter outline with 12px corners.
 *
 * `variant="tall"` and `variant="tall-narrow"` stand beside Houston's disc
 * (`Feature - Houston` 88g): 64px tall, sharing the row or 120px wide.
 *
 * `tone="loses"` is the outlined action that throws something away
 * (`Feature - Work in a worktree` 63f/63g: *Discard, remove*): the soft error
 * ink on its border and label, never a red fill. On `text`, the softer error
 * ink of 69f's Remove.
 */
export function SecondaryButton({
  children, onClick, disabled, type = 'button', variant = 'screen', tone, 'aria-label': ariaLabel,
}: Omit<ButtonProps, 'variant'> & {
  variant?: ButtonProps['variant'] | 'compact' | 'row-pill' | 'text' | 'square' | 'bar' | 'tall' | 'tall-narrow'
  /**
   * `loses` for what destroys something. On `text`, `accent` and `muted` are
   * `Feature - Move session folder` 75c's sheet: Continue in accent ink at
   * 15px, Not now in the muted ink at 14.5px and 500 weight, each a full-width
   * 44px target.
   */
  tone?: 'loses' | 'accent' | 'muted'
}) {
  if (variant === 'text') {
    return (
      <button
        type={type}
        onClick={onClick}
        disabled={disabled}
        aria-label={ariaLabel}
        className={[
          'grid h-11 shrink-0 place-items-center px-3 disabled:opacity-40',
          tone === 'accent'
            ? 'w-full rounded-[12px] fs-15 font-semibold text-accent'
            : tone === 'muted'
              ? 'w-full rounded-[12px] fs-14.5 font-medium text-ink-900/70'
              : `rounded-[10px] fs-14 font-semibold ${tone === 'loses' ? 'text-danger-soft' : 'text-ink-100'}`,
        ].join(' ')}
      >
        {children}
      </button>
    )
  }
  if (variant === 'tall' || variant === 'tall-narrow') {
    return (
      <button
        type={type}
        onClick={onClick}
        disabled={disabled}
        aria-label={ariaLabel}
        className={`flex h-16 items-center justify-center gap-2 rounded-[18px] border border-line/24 bg-transparent p-0 fs-15 font-semibold text-ink-100 disabled:opacity-40 ${variant === 'tall' ? 'min-w-0 flex-1' : 'w-[120px] flex-none'}`}
      >
        {children}
      </button>
    )
  }
  if (variant === 'square' || variant === 'bar') {
    return (
      <button
        type={type}
        onClick={onClick}
        disabled={disabled}
        aria-label={ariaLabel}
        className={[
          'grid h-11 place-items-center rounded-[12px] border border-line/16 text-ink-100 disabled:opacity-40',
          variant === 'square' ? 'w-11 shrink-0 fs-20' : 'w-full font-mono fs-11.5',
        ].join(' ')}
      >
        {children}
      </button>
    )
  }
  if (variant === 'row-pill') {
    return (
      <button
        type={type}
        onClick={onClick}
        disabled={disabled}
        aria-label={ariaLabel}
        className="grid h-11 min-w-16 shrink-0 place-items-center px-0.5 disabled:opacity-55"
      >
        <span className="flex h-7 items-center rounded-[8px] border border-line/18 px-[11px] fs-13 font-semibold text-ink-200/90">
          {children}
        </span>
      </button>
    )
  }
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      aria-label={ariaLabel}
      className={[
        'flex items-center justify-center border font-semibold disabled:opacity-40',
        variant === 'compact'
          ? 'h-11 shrink-0 rounded-[10px] px-3 fs-13'
          : variant === 'sheet'
            ? 'h-13 w-full rounded-[14px] px-4 fs-14'
            : 'h-13 w-full rounded-[14px] px-4 fs-15',
        tone === 'loses'
          ? 'border-danger-pale/45 text-danger-pale'
          : variant === 'sheet'
            ? 'border-line/22 text-ink-100'
            : 'border-line/20 text-ink-100',
      ].join(' ')}
    >
      {children}
    </button>
  )
}

/**
 * 9f's switch: a 40×24 track inside a 56×44 target. On, the track is lit cyan
 * and the knob goes dark; off, a faint track and a pale knob.
 *
 * `size="lg"` is New session's worktree switch (`Feature - Work in a worktree`
 * 63g): a 44×26 track and a 20px knob, 3px in, in the same target.
 */
export function Toggle({
  checked,
  onChange,
  disabled,
  label,
  size = 'md',
}: {
  checked: boolean
  onChange: (next: boolean) => void
  disabled?: boolean
  label: string
  size?: 'md' | 'lg'
}) {
  const lg = size === 'lg'
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="grid h-11 w-14 shrink-0 place-items-center disabled:opacity-40"
    >
      <span
        aria-hidden
        className={[
          'relative block rounded-full transition-[background-color] duration-[180ms] ease-out',
          lg ? 'h-[26px] w-11' : 'h-6 w-10',
          checked ? 'bg-accent shadow-[0_0_10px_color-mix(in_oklab,var(--color-accent)_45%,transparent)]' : 'bg-line/16',
        ].join(' ')}
      >
        <span
          className={[
            'absolute top-[3px] block rounded-full transition-[left] duration-[180ms] ease-out',
            lg ? 'h-5 w-5' : 'h-[18px] w-[18px]',
            checked ? (lg ? 'left-[21px]' : 'left-[19px]') + ' bg-space-deep' : 'left-[3px] bg-ink-200/85',
          ].join(' ')}
        />
      </span>
    </button>
  )
}

/** 9f's section label over a card: mono caps, indented to the card's text. */
export function SectionLabel({ children, first = false }: { children: ReactNode; first?: boolean }) {
  return (
    <div className={['px-1 pb-2 font-mono fs-10 tracking-[0.16em] text-ink-900/60', first ? 'pt-3' : 'pt-5'].join(' ')}>
      {children}
    </div>
  )
}

/** 9d's section label, with the list's hint on its right. */
export function FieldLabel({ children, hint }: { children: string; hint?: string }) {
  return (
    <div className="flex items-baseline font-mono fs-10 tracking-[0.16em] text-ink-900/60">
      {children}
      {hint && <span className="ml-auto min-w-0 truncate pl-3 tracking-[0.04em] text-ink-900/60">{hint}</span>}
    </div>
  )
}

/** 9f's grouped card: rows inside, hairlines between them. */
export const CARD = 'overflow-hidden rounded-[14px] border border-line/12 bg-panel/60'

/**
 * 9h and 9i's mark: the Orbital ring and its moon drawn in grey — news, not
 * an error, so no red and no warning icon.
 */
export function QuietMark() {
  return (
    <span aria-hidden className="relative block h-16 w-16 rounded-full border-[1.5px] border-ink-600/40">
      <span className="absolute -right-1.5 top-1 block h-3 w-3 rounded-full border-[1.5px] border-ink-600/40 bg-space" />
    </span>
  )
}

/**
 * The message's inset inside a notice screen: `default` is canvas 9i
 * (0 28px 40px); `wide` is 9s (0 32px 60px), a shorter message held a
 * little higher and narrower.
 */
const NOTICE_INSETS = {
  default: 'px-7 pb-10',
  wide: 'px-8 pb-15',
} as const

/** A 9h/9i/9s screen: the message centred in the space, the actions pinned at the bottom. */
export function NoticeScreen({
  children, actions, inset = 'default',
}: { children: ReactNode; actions: ReactNode; inset?: keyof typeof NOTICE_INSETS }) {
  return (
    <MobileScreen footer={<div className="flex flex-col gap-2 px-4 pb-1.5 pt-2.5">{actions}</div>}>
      <div className={['flex min-h-full flex-col items-center justify-center gap-4 text-center', NOTICE_INSETS[inset]].join(' ')}>
        <QuietMark />
        {children}
      </div>
    </MobileScreen>
  )
}

/**
 * The Orbital mark lit in the accent: a ring with its moon on the rim.
 * `paired` is 9e's paired step, with the check inside; `lock` is 9t, the
 * bare mark with a slightly softer glow.
 */
export function LitMark({ variant }: { variant: 'paired' | 'lock' }) {
  return (
    <span
      aria-hidden
      className={[
        'relative grid h-[72px] w-[72px] place-items-center rounded-full border-2 border-accent fs-26 text-accent',
        variant === 'paired' ? 'shadow-[0_0_30px_color-mix(in_oklab,var(--color-accent)_40%,transparent)]' : 'shadow-[0_0_30px_color-mix(in_oklab,var(--color-accent)_35%,transparent)]',
      ].join(' ')}
    >
      {variant === 'paired' && '✓'}
      <span className="absolute right-0.5 top-0.5 block h-3.5 w-3.5 rounded-full bg-accent shadow-[0_0_12px_var(--color-accent)]" />
    </span>
  )
}

/**
 * The dropdown shell every phone sheet is drawn in (canvas 10i, "ONE SHEET";
 * 10b and 10g's confirms use the same one): a dimmed backdrop whose tap
 * dismisses, and a panel rising from the bottom edge with a grab handle.
 * Render it inside a `SheetPresence` while open, and drop it to close; the
 * presence keeps it long enough to sink out. What is inside is the caller's
 * and can be swapped in place — 10i's End and Clear replace the menu with
 * their confirm in the same sheet, no second layer.
 */
/** How far down a touch on a `swipeToDismiss` sheet must travel before it goes. */
const SHEET_SWIPE_DISMISS_PX = 60

/**
 * Per variant: the backdrop, the panel and the grab handle's row.
 * `menu` is canvas 10i (the shell; 10b and 10g use the same values).
 * `question` is `Feature - MCP approval` 47c/47d: a step on top of a filled-in
 * form, so the form shows through a lighter dim with a slight blur, and the
 * panel is a column whose middle scrolls between a fixed head and foot, up
 * to 752 of 844 px — 92 px of the form always shows above it.
 */
const SHEET_VARIANTS = {
  menu: {
    backdrop: 'bg-space/62',
    panel:
      'rounded-t-[22px] border border-b-0 border-line/16 bg-panel/96 px-2.5 shadow-[0_-20px_60px_color-mix(in_oklab,_var(--color-shadow)_60%,_transparent)]',
    handle: 'h-[22px]',
  },
  /**
   * `Feature - Phone session header` 89c: Session details and its pages, as
   * tall as what is in it up to 92 % of the screen, a fixed head over a
   * middle that scrolls. The inside pads itself.
   */
  details: {
    backdrop: 'bg-shade/62',
    panel:
      'flex max-h-[92%] flex-col rounded-t-[22px] border border-b-0 border-line/18 bg-panel-solid shadow-[0_-20px_60px_color-mix(in_oklab,_var(--color-shadow)_60%,_transparent)]',
    handle: 'h-[18px] shrink-0',
  },
  /**
   * `Feature - Move session folder` 75c: the menu's shell with 18px sides,
   * never taller than 60 % of the screen.
   */
  folder: {
    backdrop: 'bg-space/62',
    panel:
      'flex max-h-[60%] flex-col rounded-t-[22px] border border-b-0 border-line/16 bg-panel/96 px-[18px] shadow-[0_-20px_60px_color-mix(in_oklab,_var(--color-shadow)_60%,_transparent)]',
    handle: 'h-[22px] shrink-0',
  },
  question: {
    backdrop: 'bg-space/60 backdrop-blur-[2px]',
    panel:
      'flex max-h-[calc(100%-92px)] flex-col rounded-t-[24px] border-t border-line/20 bg-[linear-gradient(180deg,color-mix(in_oklab,_var(--color-raised)_97%,_transparent),color-mix(in_oklab,_var(--color-space-deep)_99%,_transparent))] shadow-[0_-20px_60px_color-mix(in_oklab,_var(--color-shadow)_60%,_transparent),inset_0_1px_0_color-mix(in_oklab,_var(--color-highlight)_7%,_transparent)]',
    handle: 'h-5 shrink-0',
  },
  /** Canvas 50i: a device's sheet, the join request and the confirms of Settings → Devices. */
  device: {
    backdrop: 'bg-space/62',
    panel:
      'rounded-t-[26px] border-t border-line/18 bg-panel/98 px-4 shadow-[0_-20px_60px_color-mix(in_oklab,_var(--color-shadow)_50%,_transparent)]',
    handle: 'h-5',
  },
  /**
   * `Feature - Notice toast` 2b: WHAT'S NEW's sheet, 84% of the screen tall,
   * a column whose middle scrolls between a fixed head and Done.
   */
  notes: {
    backdrop: 'bg-space/55',
    panel:
      'flex h-[84%] flex-col rounded-t-[26px] border-t border-line/20 bg-[linear-gradient(180deg,color-mix(in_oklab,_var(--color-raised)_98%,_transparent),color-mix(in_oklab,_var(--color-space-deep)_99%,_transparent))]',
    handle: 'h-5 shrink-0',
  },
  /**
   * `Feature - Context report` 70f: the /context report, the sheet of 50o /
   * StopTask as a column — a fixed head, a middle that scrolls at the full
   * detent, a fixed Close. Its height is the caller's (`height`): the detent.
   */
  report: {
    backdrop: 'bg-space/62',
    panel:
      'flex flex-col overflow-hidden rounded-t-[26px] border-t border-line/18 bg-panel/98 shadow-[0_-20px_60px_color-mix(in_oklab,_var(--color-shadow)_50%,_transparent)] transition-[height] duration-200 ease-out',
    handle: 'h-5 shrink-0',
  },
  /**
   * `Feature - Houston` 88g: Houston's sheet, a column whose answer scrolls
   * between its header and the field. No handle: the header has its ×.
   */
  houston: {
    backdrop: 'bg-shade/55',
    panel:
      'flex max-h-[calc(100%-60px)] flex-col rounded-t-[24px] border border-b-0 border-accent/42 bg-panel-solid shadow-[inset_0_1px_0_color-mix(in_oklab,_var(--color-highlight)_6%,_transparent),0_-8px_40px_color-mix(in_oklab,_var(--color-accent)_10%,_transparent)]',
    handle: null,
  },
  /** `Feature - Feedback` 61i: Settings → Send feedback, a short sheet of two choices. */
  feedback: {
    backdrop: 'bg-space/55',
    panel:
      'rounded-t-[26px] border-t border-line/20 bg-[linear-gradient(180deg,color-mix(in_oklab,_var(--color-raised)_98%,_transparent),color-mix(in_oklab,_var(--color-space-deep)_99%,_transparent))] px-4',
    handle: 'h-5',
  },
} as const

export function BottomSheet({
  label,
  onDismiss,
  variant = 'menu',
  swipeToDismiss = false,
  onBack,
  height,
  children,
}: {
  /** The sheet's accessible name: its title, or what its menu is for. */
  label: string
  /** Backdrop tap and the hardware back button (`onBack` aside) — and a swipe down, with `swipeToDismiss`. */
  onDismiss: () => void
  variant?: keyof typeof SHEET_VARIANTS
  /**
   * A downward swipe on the sheet dismisses it too (47c "WHY A SHEET"). A
   * swipe that starts inside a list scrolled away from its top scrolls the
   * list instead; mark such a list `data-sheet-scroll`.
   */
  swipeToDismiss?: boolean
  /** On a page inside the sheet: the hardware back button leaves the page, not the sheet. */
  onBack?: () => void
  /** A fixed height for the panel (a CSS length): a sheet with detents sets it. */
  height?: string
  children: ReactNode
}) {
  const entry = useRef({ dismiss: onBack ?? onDismiss })
  entry.current.dismiss = onBack ?? onDismiss
  useEffect(() => registerSheet(entry.current), [])
  const touchY = useRef<number | null>(null)
  const look = SHEET_VARIANTS[variant]

  // The canvas's bottom row is the phone's home indicator, so it becomes the
  // safe-area inset, and never less than that row.
  return (
    <div className="fixed inset-0 z-20 flex flex-col justify-end">
      <div aria-hidden onClick={onDismiss} className={['orbital-sheet-backdrop absolute inset-0', look.backdrop].join(' ')} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={label}
        onTouchStart={
          swipeToDismiss
            ? (event) => {
                const scroller = (event.target as Element).closest('[data-sheet-scroll]')
                touchY.current = scroller && scroller.scrollTop > 0 ? null : event.touches[0].clientY
              }
            : undefined
        }
        onTouchMove={
          swipeToDismiss
            ? (event) => {
                if (touchY.current === null) return
                if (event.touches[0].clientY - touchY.current > SHEET_SWIPE_DISMISS_PX) {
                  touchY.current = null
                  onDismiss()
                }
              }
            : undefined
        }
        onTouchEnd={swipeToDismiss ? () => (touchY.current = null) : undefined}
        style={height ? { height } : undefined}
        className={['orbital-sheet-panel relative pb-[max(22px,env(safe-area-inset-bottom))]', look.panel].join(' ')}
      >
        {look.handle && (
          <div aria-hidden className={['grid place-items-center', look.handle].join(' ')}>
            <span className="block h-1 w-9 rounded-[2px] bg-ink-500/30" />
          </div>
        )}
        {children}
      </div>
    </div>
  )
}

/** How long a closing sheet stays mounted while it sinks (`--sheet-exit` in `mobile.css`). */
export const SHEET_EXIT_MS = 200

function present(node: ReactNode): boolean {
  return node !== null && node !== undefined && node !== false
}

/**
 * Where a sheet is opened: `<SheetPresence>{open && <SomeSheet … />}</SheetPresence>`.
 * When the condition turns false, the sheet it last rendered stays for
 * `SHEET_EXIT_MS` under `data-sheet-leaving`, so it sinks out instead of
 * vanishing — however it was closed: the backdrop, the back button, a swipe,
 * or the caller's own state after an action. Reopened meanwhile, it rises
 * again. An overlay that is not a `BottomSheet` opts in with the
 * `orbital-sheet-backdrop` and `orbital-sheet-panel` classes.
 */
export function SheetPresence({ children }: { children: ReactNode }) {
  const open = present(children)
  // The way in is a CSS animation that runs on mount, so it needs no hold.
  const { mounted } = usePresence(open, 0, SHEET_EXIT_MS)
  const [last, setLast] = useState(children)
  if (open && children !== last) setLast(children)
  if (!open && !mounted) return null

  return (
    <div
      className="contents"
      data-sheet-leaving={open ? undefined : ''}
      style={{ '--sheet-exit': `${SHEET_EXIT_MS}ms` } as CSSProperties}
    >
      {open ? children : last}
    </div>
  )
}

interface ConfirmProps {
  /** Mono caps over the title, in cyan: GO BACK · STEP 04, STOP TASK, /END, /CLEAR. */
  eyebrow: string
  title: string
  body: ReactNode
  /** 10b's mono well under the body (the commit range); absent elsewhere. */
  detail?: ReactNode
  /** Anything the confirm asks besides (canvas 63h: End's "Also remove worktree" row), under the detail. */
  extra?: ReactNode
  confirmLabel: string
  /** The outlined button's label: Cancel, or 10g's "Keep running". */
  cancelLabel?: string
  onConfirm: () => void
  onCancel: () => void
  /** While the confirmed action is on its way, so it is not sent twice. */
  busy?: boolean
  /** Cancel waits too while `busy` (63i ENDING…: End); elsewhere it stays live. */
  cancelWaits?: boolean
  /** An outlined button between the two (canvas 66d DISCARD SHEET: Copy prompt). */
  also?: { label: string; onPress: () => void }
}

/**
 * What a deliberate action asks before it happens (spec 2026-10-05-mobile-next
 * § 0): eyebrow, title, body, then a cyan primary with an outlined Cancel
 * directly below. No red. On its own inside a `BottomSheet` (`ConfirmSheet`),
 * or swapped in place of a menu's rows (10i's /END and /CLEAR).
 */
export function ConfirmBody({
  eyebrow, title, body, detail, extra, confirmLabel, cancelLabel = 'Cancel', onConfirm, onCancel, busy = false, cancelWaits = false, also,
}: ConfirmProps) {
  // canvas 10b GO BACK, 10g STOP TASK: the sheet's text sits 18 px in, the
  // shell's 10 plus this block's 8 (10i's confirms nest the same way).
  return (
    <div className="px-2">
      <div className="pt-1.5 font-mono fs-10 tracking-[0.2em] text-accent">{eyebrow}</div>
      <h2 className="mt-2 fs-19 font-bold tracking-[-0.01em]">{title}</h2>
      <div className="mt-2.5 fs-13.5 leading-[1.55] text-pretty text-ink-600/85">{body}</div>
      {detail && (
        <div className="mt-3 rounded-[10px] border border-line/12 bg-space/60 px-3 py-2.5 font-mono fs-11 leading-[1.6] text-ink-500/80">
          {detail}
        </div>
      )}
      {extra}
      <div className="flex flex-col gap-2 pb-2.5 pt-[18px]">
        <PrimaryButton variant="sheet" onClick={onConfirm} disabled={busy}>{confirmLabel}</PrimaryButton>
        {also && <SecondaryButton variant="sheet" onClick={also.onPress} disabled={busy}>{also.label}</SecondaryButton>}
        <SecondaryButton variant="sheet" onClick={onCancel} disabled={busy && cancelWaits}>{cancelLabel}</SecondaryButton>
      </div>
    </div>
  )
}

/** A confirm in a sheet of its own (canvas 10b GO BACK, 10g STOP TASK); the backdrop cancels. */
export function ConfirmSheet(props: ConfirmProps) {
  return (
    <BottomSheet label={props.title} onDismiss={props.onCancel}>
      <ConfirmBody {...props} />
    </BottomSheet>
  )
}

/**
 * The one cyan line an answer folds into at the end of the transcript (canvas
 * 10b `gateAck*`, 10i after End or Clear): a mark, then what just happened.
 */
export function AckLine({ mark, children, className = '' }: { mark: string; children: ReactNode; className?: string }) {
  return (
    <div
      role="status"
      className={`flex h-fit min-h-12 items-center gap-2.5 rounded-[12px] border border-accent/35 bg-accent/10 px-3 fs-13.5 ${className}`}
    >
      <span aria-hidden className="text-accent">{mark}</span>
      <span className="min-w-0 flex-1">{children}</span>
    </div>
  )
}
