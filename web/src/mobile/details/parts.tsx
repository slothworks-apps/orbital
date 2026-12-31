import type { ReactNode } from 'react'

/**
 * The pieces Session details and its pages are built from (canvas `Feature -
 * Phone session header` 89c, 89d).
 */

const MUTED = 'text-ink-900/85'

/** The sheet's fixed head. `onBack` is a page's ‹, back to the details. */
export function SheetHead({
  eyebrow, title, sub, onBack, onClose,
}: { eyebrow?: string; title: string; sub?: ReactNode; onBack?: () => void; onClose: () => void }) {
  return (
    <div className={['flex shrink-0 items-start pb-2 pr-1.5', onBack ? 'pl-1.5' : 'pl-[18px]'].join(' ')}>
      {onBack && (
        <button
          type="button"
          aria-label="Back"
          onClick={onBack}
          className="grid h-11 w-11 shrink-0 place-items-center fs-26 leading-none text-ink-200/85"
        >
          ‹
        </button>
      )}
      <div className={['min-w-0 flex-1', onBack ? 'pt-2.5' : 'pt-1'].join(' ')}>
        {eyebrow && <div className={`mb-[5px] font-mono fs-10 tracking-[0.16em] ${MUTED}`}>{eyebrow}</div>}
        <h2 className="fs-17 font-bold leading-[1.3] text-pretty [overflow-wrap:anywhere]">{title}</h2>
        {sub}
      </div>
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        className="grid h-11 w-11 shrink-0 place-items-center fs-20 text-ink-500/85"
      >
        ×
      </button>
    </div>
  )
}

/** A page's second line in the head: "Applies at once". */
export function HeadNote({ children }: { children: ReactNode }) {
  return <div className={`mt-[3px] fs-12.5 ${MUTED}`}>{children}</div>
}

export function Hairline() {
  return <div aria-hidden className="mx-[18px] my-[5px] h-px shrink-0 bg-line/12" />
}

/**
 * One fact: its name in a fixed column, the value and a line under it. With
 * `onPress` the whole row is the button and says so with ›; without, it is
 * only read — so a session that cannot be changed keeps its values.
 */
export function Fact({
  name, sub, onPress, end, children,
}: { name: string; sub?: ReactNode; onPress?: () => void; end?: ReactNode; children: ReactNode }) {
  const body = (
    <>
      <span className={`w-[calc(88px*var(--text-scale,1))] shrink-0 fs-13 ${MUTED}`}>{name}</span>
      <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-2">
        <span className="flex min-w-0 flex-[1_1_calc(100px*var(--text-scale,1))] flex-col gap-0.5">
          <span className="flex items-center gap-2 fs-14.5 font-semibold leading-[1.35] text-ink-100 [overflow-wrap:anywhere]">
            {children}
          </span>
          {sub && <span className={`fs-12 leading-[1.4] ${MUTED} [overflow-wrap:anywhere]`}>{sub}</span>}
        </span>
        {end}
      </span>
      {onPress && <span aria-hidden className={`w-3.5 shrink-0 text-center fs-16 ${MUTED}`}>›</span>}
    </>
  )
  const row = 'flex min-h-13 w-full items-center gap-2.5 px-[18px] py-[7px] text-left'
  return onPress ? (
    <button type="button" onClick={onPress} className={row}>{body}</button>
  ) : (
    <div className={row}>{body}</div>
  )
}

/** A value read as code: the branch, the line counts. */
export function Mono({ italic = false, children }: { italic?: boolean; children: ReactNode }) {
  return <span className={`font-mono fs-13 font-medium ${italic ? 'italic' : ''}`}>{children}</span>
}

/** A row of the Model, Permissions and Alert pages, ticked while chosen. `several`: more than one may be. */
export function Choice({
  mark, label, sub, on, several = false, disabled, onPress,
}: { mark?: ReactNode; label: string; sub?: string; on: boolean; several?: boolean; disabled?: boolean; onPress: () => void }) {
  return (
    <button
      type="button"
      role={several ? 'checkbox' : 'radio'}
      aria-checked={on}
      disabled={disabled}
      onClick={onPress}
      className="flex min-h-[54px] w-full items-center gap-3 px-[18px] py-2 text-left"
    >
      {mark}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="fs-14.5 font-semibold text-ink-100 [overflow-wrap:anywhere]">{label}</span>
        {sub && <span className={`fs-12 leading-[1.4] text-pretty ${MUTED}`}>{sub}</span>}
      </span>
      <span aria-hidden className="w-4 shrink-0 fs-14 text-accent">{on ? '✓' : ''}</span>
    </button>
  )
}

/** An action that can be taken back, as an icon over its word. */
export function Tile({ icon, label, disabled, onPress }: { icon: keyof typeof ICONS; label: string; disabled?: boolean; onPress: () => void }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onPress}
      className="flex min-h-[58px] flex-col items-center justify-center gap-1.5 rounded-[12px] text-center fs-12 font-semibold text-ink-100 disabled:opacity-42"
    >
      <svg aria-hidden width="18" height="18" viewBox="0 0 16 16" className="block shrink-0">
        {ICONS[icon]}
      </svg>
      {label}
    </button>
  )
}

/** An outlined action under the tiles: what asks first, and what needs more words than a tile holds. */
export function Deed({ label, wide, disabled, onPress }: { label: string; wide?: boolean; disabled?: boolean; onPress: () => void }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onPress}
      className={[
        'min-h-12 rounded-[14px] border border-line/22 px-3 text-center fs-14 font-semibold text-ink-100 disabled:opacity-42',
        wide ? 'basis-full' : 'flex-[1_1_calc(120px*var(--text-scale,1))]',
      ].join(' ')}
    >
      {label}
    </button>
  )
}

const STROKE = {
  fill: 'none', stroke: 'currentColor', strokeWidth: 1.35, strokeLinecap: 'round', strokeLinejoin: 'round',
} as const

/** 89c's tile icons, 18 px on a 16 grid. */
const ICONS = {
  media: (
    <>
      <path d="M2 3H14V13H2Z" {...STROKE} />
      <path d="M2 11 6 7.4 9 10 11 8.4 14 11" {...STROKE} />
    </>
  ),
  rename: <path d="M3 13 3.6 10.2 10.8 3 13 5.2 5.8 12.4Z" {...STROKE} />,
  tag: (
    <>
      <path d="M2.4 2.4H7.6L13.8 8.6 8.6 13.8 2.4 7.6Z" {...STROKE} />
      <circle cx="5.2" cy="5.2" r="1" fill="currentColor" />
    </>
  ),
  pin: (
    <>
      <circle cx="8" cy="5" r="3.2" {...STROKE} />
      <path d="M8 8.2V14" {...STROKE} />
    </>
  ),
  fork: (
    <>
      <circle cx="4.4" cy="3.4" r="1.6" {...STROKE} />
      <circle cx="11.6" cy="3.4" r="1.6" {...STROKE} />
      <circle cx="8" cy="12.6" r="1.6" {...STROKE} />
      <path d="M4.4 5V6.4C4.4 7.6 8 7.6 8 9V11M11.6 5V6.4C11.6 7.6 8 7.6 8 9" {...STROKE} />
    </>
  ),
  handoff: <path d="M2.4 8H12.6M8.8 4.2 12.6 8 8.8 11.8" {...STROKE} />,
  copy: (
    <>
      <path d="M5.4 5.4H13.6V13.6H5.4Z" {...STROKE} />
      <path d="M10.6 2.4H2.4V10.6" {...STROKE} />
    </>
  ),
} satisfies Record<string, ReactNode>
