import { dotMotionClass, STATE_DOT_RING_PX, type StateDot as Dot } from '../lib/stateStyle'

/**
 * A session state's dot (canvas `Feature - State colours` 24a–24e): solid or
 * hollow, breathing, pulsing or steady, as `stateDot` decides for the
 * surface. Every state surface draws it through here, so the shapes cannot
 * drift apart; only the size differs per surface, and each surface passes
 * the canvas's own for both shapes.
 */
export function StateDot({
  dot,
  color,
  solidPx,
  hollowPx,
  ringPx = STATE_DOT_RING_PX,
  glow = false,
  glowPx = 8,
}: {
  dot: Dot
  color: string
  solidPx: number
  hollowPx: number
  /** The hollow ring's width, where a surface's canvas draws it finer than a state's (31b's limit pill). */
  ringPx?: number
  /**
   * A glow in the dot's colour, solid or hollow: the detail chip's WORKING
   * dot (`0 0 8px`, 24c), and the `#` list's ring of a working session
   * (`0 0 6px`, canvas `Feature - Mention list` 79c).
   */
  glow?: boolean
  /** The glow's blur, CSS px. */
  glowPx?: number
}) {
  if (dot.shape === 'none') return null
  const size = dot.shape === 'solid' ? solidPx : hollowPx
  return (
    <span
      aria-hidden
      className={dotMotionClass(dot.motion)}
      style={{
        display: 'block',
        flex: 'none',
        width: size,
        height: size,
        boxSizing: 'border-box',
        borderRadius: '50%',
        boxShadow: glow ? `0 0 ${glowPx}px ${color}` : undefined,
        ...(dot.shape === 'solid'
          ? { background: color }
          : {
              border: `${ringPx}px solid ${color}`,
              // Canvas 66c: SETTING UP's ring, its left half filled.
              ...(dot.shape === 'half' ? { background: `linear-gradient(90deg, ${color} 50%, transparent 50%)` } : {}),
            }),
      }}
    />
  )
}
