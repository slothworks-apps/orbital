import type { ReactNode } from 'react'

/** The provider's name keeps this ink in every line it opens (canvas 84a, 84b). */
export const PROVIDER_INK = 'text-ink-500/85'

/**
 * A line opened by the provider's name (canvas 84b "One form everywhere"):
 * the name, a dot, then the model or the path in the line's own ink. What
 * follows is what shortens; the name never does. Without a name the line is
 * the rest alone.
 */
export function ProviderLine({
  name,
  dot = true,
  className = '',
  children,
}: {
  name: string | null
  /** The Desk card leaves the dot out: its line already has one. */
  dot?: boolean
  /** Layout only. */
  className?: string
  children: ReactNode
}) {
  if (name === null) return <span className={`block min-w-0 truncate ${className}`}>{children}</span>
  return (
    <span className={`flex min-w-0 gap-1.5 ${className}`}>
      <span data-provider-mark className={`flex-none ${PROVIDER_INK}`}>
        {name}
      </span>
      {children !== null && (
        <>
          {dot && (
            <span aria-hidden className="flex-none opacity-60">
              ·
            </span>
          )}
          <span className="min-w-0 truncate">{children}</span>
        </>
      )}
    </span>
  )
}
