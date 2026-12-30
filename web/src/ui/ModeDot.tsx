import { permissionMode } from '../lib/permissionModes'

/**
 * The permission mode expressed as colour alone — 7px in a card (canvas 2d),
 * 8px in a readout (2e), with the canvas's 8px glow.
 *
 * Purely decorative: every place that draws one also says the mode in words,
 * so the dot is `aria-hidden` and never the only channel.
 */
export function ModeDot({
  mode,
  size = 7,
  className = '',
  fallback,
}: {
  mode: string
  size?: number
  className?: string
  /** The colour of a mode this build has none for; without one such a mode is not drawn. */
  fallback?: string
}) {
  const color = permissionMode(mode)?.dot ?? fallback
  if (!color) return null
  return (
    <span
      aria-hidden
      data-mode={mode}
      // `block` because a bare span ignores width/height — see web/CLAUDE.md.
      className={`block shrink-0 rounded-full ${className}`}
      style={{
        width: size,
        height: size,
        background: color,
        boxShadow: `0 0 8px ${color}`,
      }}
    />
  )
}
