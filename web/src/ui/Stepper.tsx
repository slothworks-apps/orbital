/**
 * A small whole number changed by one: − value + (canvas `Feature - Crew`).
 * `field` is a form field's box (86f AT MOST), `inline` stands in a sentence
 * (86d EDIT, IN PLACE).
 */
export function Stepper({ value, min, max, onChange, label, unit = '', size = 'field', className = '' }: {
  value: number
  min: number
  max: number
  onChange: (value: number) => void
  /** Names the group, and with it both buttons. */
  label: string
  /** After the number, in the `field`'s box. */
  unit?: string
  size?: 'field' | 'inline'
  /** Layout only. */
  className?: string
}) {
  const field = size === 'field'
  const step = (by: number, glyph: string, word: string) => (
    <button
      type="button"
      aria-label={`${word}: ${label}`}
      disabled={value + by < min || value + by > max}
      onClick={() => onChange(value + by)}
      className={`grid place-items-center text-ink-100 hover:bg-line/10 disabled:opacity-35 disabled:hover:bg-transparent ${field ? 'size-7 rounded-md fs-14' : 'size-5 rounded-[5px] fs-12'}`}
    >
      {glyph}
    </button>
  )
  return (
    <span
      role="group"
      aria-label={label}
      className={`${field ? 'flex h-[38px] gap-2 rounded-[9px] bg-space/60 px-1.5 fs-13' : 'inline-flex gap-1 rounded-[7px] px-1 py-0.5 font-mono fs-12'} items-center border border-line/18 text-ink-100 ${className}`}
    >
      {step(-1, '−', 'One less')}
      <span className={field ? 'flex-1 font-semibold' : 'min-w-[2ch] text-center'}>{value}{field && unit ? ` ${unit}` : ''}</span>
      {step(1, '+', 'One more')}
    </span>
  )
}
