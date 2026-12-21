/**
 * `/stats` and `/stats/session/<id>` — real paths, branched on
 * `window.location.pathname` in `main.tsx` exactly the way `/sandbox` is (and
 * for the same reason: vite's SPA fallback already rewrites unknown paths to
 * `index.html`, so a refresh on either survives).
 *
 * The parser lives here rather than in `main.tsx` so the two screens share one
 * definition of what a stats URL is — `main.tsx` only has to ask whether the
 * path is one, and the page decides which of the two it is.
 */

export const STATS_PATH = '/stats'

export type StatsRoute = { kind: 'dashboard' } | { kind: 'session'; id: string }

/**
 * The stats route a pathname names, or null when it names none.
 *
 * A `/stats/…` path that matches no known shape resolves to the dashboard
 * rather than to null: the app has one screen per branch and no 404 page, so
 * a mistyped stats URL should land on the stats the user was after.
 */
export function parseStatsRoute(pathname: string): StatsRoute | null {
  if (pathname !== STATS_PATH && !pathname.startsWith(`${STATS_PATH}/`)) return null

  const rest = pathname.slice(STATS_PATH.length).replace(/^\/+|\/+$/g, '')
  if (rest === '') return { kind: 'dashboard' }

  const segments = rest.split('/')
  if (segments.length === 2 && segments[0] === 'session' && segments[1] !== '') {
    return { kind: 'session', id: decodeURIComponent(segments[1]) }
  }
  return { kind: 'dashboard' }
}

/** The session page's path for one session. */
export function sessionStatsPath(id: string): string {
  return `${STATS_PATH}/session/${encodeURIComponent(id)}`
}
