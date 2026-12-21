import { swatch } from '../lib/palette'
import type { StatsMessage } from '../lib/types'
import { formatTokens } from './format'
import { contextSeries } from './messages'

/**
 * CONTEXT BY MESSAGE (canvas 80b), in the title row: the context size after
 * each message, "peak" and "now", a compaction drawn as a vertical drop with
 * a small "compact" over it. No threshold, no colour change, no warning — it
 * only shows the shape.
 */

/** 80b's line: its drawn width and height, and the headroom left over the peak. */
const WIDTH = 300
const HEIGHT = 28
const TOP_PAD = 4

export function ContextByMessage({ messages }: { messages: StatsMessage[] }) {
  const { points, peak, now } = contextSeries(messages)
  // One point is not a line, and a session that never priced input has no shape.
  if (points.length < 2 || peak <= 0) return null

  const x = (fraction: number) => (fraction * WIDTH).toFixed(1)
  const y = (tokens: number) => (HEIGHT - (tokens / peak) * (HEIGHT - TOP_PAD)).toFixed(1)

  // A compaction drops straight down: the previous size is held to the
  // message's x, then the line falls to its own.
  const vertices: string[] = []
  points.forEach((point, i) => {
    if (point.compacted && i > 0) vertices.push(`${x(point.x)},${y(points[i - 1].tokens)}`)
    vertices.push(`${x(point.x)},${y(point.tokens)}`)
  })
  const line = vertices.join(' ')

  return (
    <div className="mb-0.5 mr-[22px] flex flex-col gap-1">
      <div className="flex items-baseline gap-2.5 font-mono fs-9.5 tracking-[0.16em] text-ink-900/55">
        CONTEXT BY MESSAGE
        <span className="flex-1" />
        <span className="tracking-normal text-ink-300/75">
          peak {formatTokens(peak)} · now {formatTokens(now)}
        </span>
      </div>
      <div className="relative mt-2.5" style={{ width: WIDTH, height: HEIGHT }}>
        {points.map((point, i) =>
          point.compacted && i > 0 ? (
            <span
              key={i}
              className="absolute -top-[11px] -translate-x-1/2 font-mono fs-8 text-ink-900/45"
              style={{ left: Number(x(point.x)) }}
            >
              compact
            </span>
          ) : null
        )}
        <svg
          aria-hidden
          width={WIDTH}
          height={HEIGHT}
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          className="block overflow-visible"
        >
          <path d={`M0,${HEIGHT} L${vertices.join(' L')} L${WIDTH},${HEIGHT} Z`} fill={swatch('accent', 0.1)} />
          <polyline
            points={line}
            fill="none"
            stroke={swatch('accent')}
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          <line x1="0" y1={HEIGHT} x2={WIDTH} y2={HEIGHT} stroke={swatch('line', 0.18)} />
        </svg>
      </div>
    </div>
  )
}
