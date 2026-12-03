import type { ReactNode } from 'react'

/** Group kicker from canvas 1d: mono 10px, .16em tracking, 8px to the control. New session's and Fork's. */
export function FieldLabel({ children, htmlFor }: { children: ReactNode; htmlFor?: string }) {
  const className =
    'flex items-center gap-2 font-mono fs-10 tracking-[0.16em] text-ink-900/60'
  return htmlFor ? (
    <label htmlFor={htmlFor} className={className}>
      {children}
    </label>
  ) : (
    <span className={className}>{children}</span>
  )
}
