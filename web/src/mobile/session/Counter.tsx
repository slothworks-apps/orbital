import type { ReactNode } from 'react'

/**
 * A counter of header row 2 (canvas `Feature - Phone session header` 89a
 * THREE COUNTERS, ONE FORM): an icon and a number, no word, no frame, a
 * 44 × 44 target that opens its own sheet. Its owner draws none when there is
 * nothing to count.
 */
export function Counter({
  label,
  open = false,
  disabled,
  onPress,
  children,
}: {
  /** What a screen reader says: "Progress, 4 of 7". */
  label: string
  /** Its sheet is up: the target keeps a fill. */
  open?: boolean
  disabled?: boolean
  onPress: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-haspopup="dialog"
      aria-expanded={open}
      disabled={disabled}
      onClick={onPress}
      className={[
        'flex h-11 min-w-11 shrink-0 items-center justify-center gap-[5px] rounded-[9px] px-[3px] font-mono fs-11.5 text-ink-100',
        open ? 'bg-line/14' : '',
      ].join(' ')}
    >
      {children}
    </button>
  )
}

const STROKE = {
  fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
} as const

/** 89b's counter icons, 13 px on a 16 grid. */
const ICONS = {
  progress: <path d="M2.5 4H13.5M2.5 8H13.5M2.5 12H9" {...STROKE} />,
  subagents: <circle cx="8" cy="8" r="4.6" {...STROKE} />,
  tasks: (
    <>
      <path d="M3 3H13V13H3Z" {...STROKE} />
      <rect x="6" y="6" width="4" height="4" fill="currentColor" />
    </>
  ),
  notes: (
    <>
      <path d="M3.6 1.8H12.4V14.2H3.6Z" {...STROKE} />
      <path d="M6 5.4H10M6 8.4H9" {...STROKE} />
    </>
  ),
} satisfies Record<string, ReactNode>

export function CounterIcon({ kind }: { kind: keyof typeof ICONS }) {
  return (
    <svg aria-hidden width="13" height="13" viewBox="0 0 16 16" className="block shrink-0 text-ink-500/85">
      {ICONS[kind]}
    </svg>
  )
}
