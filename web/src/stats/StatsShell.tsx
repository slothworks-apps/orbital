import type { ReactNode } from 'react'
import { useWindowBand } from '../lib/windowChrome'
import { pageBarGeometry } from '../ui/PageBar'

/**
 * The chrome both `/stats` screens sit in: the sky, and the page bar.
 *
 * Each artboard lights its own sky — 10a washes behind the two panel corners,
 * 10c puts one soft glow behind the middle where the unmeasured planet sits,
 * and 10b moves both washes to the corners its panels do not occupy — so the
 * variant is a prop rather than a single background reused three times.
 */
export type StatsSky = 'dashboard' | 'empty' | 'session' | 'limits'

const WASH: Record<StatsSky, string> = {
  dashboard:
    'bg-[radial-gradient(ellipse_620px_420px_at_22%_18%,color-mix(in_oklab,var(--color-nebula-a)_12%,transparent),transparent),radial-gradient(ellipse_760px_520px_at_82%_78%,color-mix(in_oklab,var(--color-nebula-b)_7%,transparent),transparent)]',
  empty: 'bg-[radial-gradient(ellipse_700px_460px_at_50%_46%,rgba(70,90,220,.09),transparent)]',
  session:
    'bg-[radial-gradient(ellipse_620px_420px_at_78%_14%,color-mix(in_oklab,var(--color-nebula-a)_10%,transparent),transparent),radial-gradient(ellipse_700px_500px_at_18%_86%,color-mix(in_oklab,var(--color-nebula-b)_6%,transparent),transparent)]',
  // `Feature - Plan limits` 31a: the two washes, and no stars.
  limits:
    'bg-[radial-gradient(ellipse_620px_420px_at_28%_38%,color-mix(in_oklab,var(--color-nebula-a)_10%,transparent),transparent),radial-gradient(ellipse_760px_520px_at_74%_68%,color-mix(in_oklab,var(--color-nebula-b)_7%,transparent),transparent)]',
}

const STARS: Record<StatsSky, string> = {
  dashboard: 'orbital-stats-stars',
  empty: 'orbital-stats-stars-empty',
  session: 'orbital-stats-stars-session',
  limits: '',
}

/** The shortest a filled page gets before it scrolls: tiles, and a list worth reading. */
const FILL_MIN_HEIGHT_PX = 760

/**
 * `bar` is the page's `PageBar`, sticky over the content that scrolls under
 * it. The content's left edge follows the bar's mark, which moves with the
 * window's mode (canvas `Feature - Page headers` 25b, 25f).
 */
export function StatsShell({
  sky,
  bar,
  fill = false,
  children,
}: {
  sky: StatsSky
  bar: ReactNode
  /**
   * The content takes exactly the window under the bar, so a panel inside can
   * scroll in place (80b's message list) instead of lengthening the page. On
   * a window shorter than `FILL_MIN_HEIGHT_PX` the page scrolls after all.
   */
  fill?: boolean
  children: ReactNode
}) {
  const geometry = pageBarGeometry(useWindowBand())
  return (
    // `overflow-x: clip`, not `hidden`: a hidden overflow makes this box the
    // bar's scroll container, and the bar would stop sticking to the window.
    <div className="relative min-h-screen w-full overflow-x-clip bg-space">
      <div aria-hidden className={`pointer-events-none fixed inset-0 ${WASH[sky]}`} />
      <div aria-hidden className={`pointer-events-none fixed inset-0 ${STARS[sky]}`} />
      {bar}
      <div
        className="relative flex flex-col gap-4 pb-10 pr-10 pt-7"
        style={{
          paddingLeft: geometry.markXPx,
          ...(fill
            ? { height: `max(calc(100vh - ${geometry.heightPx}px), ${FILL_MIN_HEIGHT_PX}px)` }
            : { minHeight: `calc(100vh - ${geometry.heightPx}px)` }),
        }}
      >
        {children}
      </div>
    </div>
  )
}
