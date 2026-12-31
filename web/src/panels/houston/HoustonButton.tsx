import { HoustonGlyph } from '../../houston/glyphs'
import { toggleHouston, useHouston } from '../../houston/store'
import { houstonEnabled } from '../../lib/experimental'
import { shortcutLabel } from '../../lib/keymap'
import { useOrbital } from '../../store/store'

/** The way in (`Feature - Houston` 88b): beside Search, and in the collapsed rail. Lit while the field is open. */
export function HoustonButton() {
  const on = useOrbital((s) => houstonEnabled(s.settings))
  const open = useHouston((s) => s.open)
  if (!on) return null
  return (
    <button
      type="button"
      aria-label="Houston"
      aria-expanded={open}
      title={`Houston · ${shortcutLabel('global.houston')}`}
      onClick={toggleHouston}
      data-houston-button
      className={[
        'grid size-[38px] flex-none cursor-pointer place-items-center rounded-[9px] border p-0 text-ink-100 transition-colors duration-[180ms]',
        open ? 'border-line/34 bg-line/14' : 'border-line/14 bg-space/45 hover:border-line/34',
      ].join(' ')}
    >
      <HoustonGlyph />
    </button>
  )
}
