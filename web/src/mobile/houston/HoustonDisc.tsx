import type { ButtonHTMLAttributes } from 'react'

/** `Feature - Houston` 88g: the round button of the list and of the sheet, in the same place in both. `lit` while it listens. */
export function HoustonDisc({ label, lit = false, small = false, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'aria-label'> & {
  label: string
  lit?: boolean
  /** Over the keyboard. */
  small?: boolean
}) {
  return (
    <button
      type="button"
      aria-label={label}
      // Keeps the field focused, so the keyboard stays where it was.
      onPointerDown={(e) => e.preventDefault()}
      className={[
        'grid shrink-0 place-items-center rounded-full border-[1.5px] p-0 transition-colors duration-[180ms] disabled:opacity-40',
        small ? 'size-13' : 'size-16',
        lit ? 'border-accent/70 bg-accent/18 text-accent' : 'border-line/28 bg-line/7 text-ink-100',
      ].join(' ')}
      {...rest}
    />
  )
}
