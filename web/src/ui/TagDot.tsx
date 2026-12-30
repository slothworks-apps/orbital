import { tagColor } from '../lib/types'

/** A session's or a tag's dot before its name: the tag's colour, neutral without one (canvas 9a, 84d). */
export function TagDot({ hue, dim = false }: { hue: number | null | undefined; dim?: boolean }) {
  return (
    <span
      aria-hidden
      className={`block size-1.5 flex-none rounded-full ${dim ? 'opacity-70' : ''}`}
      style={{ background: hue == null ? 'var(--state-neutral)' : tagColor(hue) }}
    />
  )
}
