import { useId } from 'react'
import { GALAXY_DUST } from '../../map/galaxyDust'
import { swatch } from '../../lib/palette'
import { tagColor } from '../../lib/types'

/** Canvas `Feature - Crew` 86h: the mark's box, and how far the map's dust is drawn down to fit it. */
const BOX = 30
const DUST_SCALE = 'scale(.125 .072)'
const LEAN = 'rotate(-17deg)'
/** A grain on the map is 1.5 px across, each plus its own spread. */
const GRAIN_PX = 1.5
/** 86h `gturn`: once round, while something in it works or waits. */
const TURN = 'orbital-spin 260s linear infinite'
/** 86h: the dust with something going on, and at rest. */
const DUST = { busy: 1, rest: 0.75 }

const RING_MASK = 'radial-gradient(closest-side, transparent 77.8%, #000 78.8%)'
const UNTAGGED_INK = swatch('ink-600', 0.7)

/** A layer's grains as one path of dots: two strokes a mark, however many grains. */
const LAYERS = GALAXY_DUST.map(({ opacity, grains }) => {
  let [fine, wide] = ['', '']
  for (let i = 0; i < grains.length; i += 3) {
    const dot = `M${grains[i]} ${grains[i + 1]}h0`
    if (grains[i + 2] > 0) wide += dot
    else fine += dot
  }
  return { opacity, fine, wide }
})

/**
 * A group's mark in the list, where a session has its planet: the map's
 * leaning spiral in the tag's hue, a ring of ticks round it while something
 * in it works or waits. `lead`: a crew's, with the lead's planet in the
 * middle (canvas `Feature - Crew` 86h).
 */
export function GalaxyGlyph({ hue, busy, offline, lead = false }: { hue?: number; busy: boolean; offline: boolean; lead?: boolean }) {
  const glow = useId()
  const color = hue !== undefined ? tagColor(hue) : UNTAGGED_INK
  const mix = (share: number) => `color-mix(in oklab, ${color} ${share}%, transparent)`
  const animation = busy && !offline ? TURN : undefined
  return (
    <span aria-hidden className="grid h-11 w-11 shrink-0 place-items-center">
      <span className={['relative block', offline ? 'opacity-60' : ''].join(' ')} style={{ width: BOX, height: BOX }}>
        <svg className="absolute inset-0 block" width={BOX} height={BOX} viewBox={`${-BOX / 2} ${-BOX / 2} ${BOX} ${BOX}`}>
          <radialGradient id={glow}>
            <stop offset="0" stopColor={color} stopOpacity=".24" />
            <stop offset=".32" stopColor={color} stopOpacity=".12" />
            <stop offset="1" stopColor={color} stopOpacity="0" />
          </radialGradient>
          <ellipse rx="14.4" ry="8.5" fill={`url(#${glow})`} style={{ transform: LEAN }} />
          <g style={{ transform: LEAN }} opacity={busy ? DUST.busy : DUST.rest}>
            <g transform={DUST_SCALE} stroke={color} strokeLinecap="round" fill="none">
              <g style={{ animation }}>
                {LAYERS.map((layer, i) => (
                  <g key={i} opacity={layer.opacity}>
                    <path d={layer.fine} strokeWidth={GRAIN_PX * 2} />
                    <path d={layer.wide} strokeWidth={GRAIN_PX * 3} />
                  </g>
                ))}
              </g>
            </g>
          </g>
        </svg>
        {busy && (
          <span className="absolute inset-0 block" style={{ transform: `${LEAN} scaleY(.62)` }}>
            <span
              className="absolute inset-[0.9px] block rounded-full"
              style={{
                background: `repeating-conic-gradient(${mix(95)} 0 13deg, transparent 13deg 24deg)`,
                WebkitMask: RING_MASK,
                mask: RING_MASK,
                animation,
              }}
            />
          </span>
        )}
        {lead && (
          // Its own gap in the dust, then the planet with its core: 86h's 5.1, 3.8 and 1.1 px.
          <span className="absolute left-1/2 top-1/2 grid h-[5.1px] w-[5.1px] -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-space">
            <span className="box-border block h-[3.8px] w-[3.8px] rounded-full" style={{ background: color, border: `1px solid ${mix(85)}` }} />
          </span>
        )}
      </span>
    </span>
  )
}
