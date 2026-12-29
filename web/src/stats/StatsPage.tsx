import { DEFAULT_PROVIDER, type ApiProvider } from '@orbital/shared/providers'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, ApiError } from '../lib/api'
import { providerCatalog } from '../lib/providers'
import type { OrbitalModel, StatsOverview } from '../lib/types'
import { NEW_SESSION_PARAM } from '../lib/sessionUrl'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { PageBar } from '../ui/PageBar'
import { BusyPerDayChart } from './BusyPerDayChart'
import { CacheRatioChart } from './CacheRatioChart'
import { StatsEmpty } from './StatsEmpty'
import { StatsFilterBar } from './StatsFilterBar'
import { StatsShell } from './StatsShell'
import { StatsTiles } from './StatsTiles'
import { SessionDrilldown } from './SessionDrilldown'
import { ToolLeaderboard } from './ToolLeaderboard'
import { readStatsFilters, statsUrl, type StatsFilters } from './filters'
import type { StatsRoute } from './route'
import { fillDaySeries } from './series'
import { useShowHumanWait } from './WaitParts'

/**
 * `/stats` — the two stats screens, mounted INSTEAD of `App` (see `main.tsx`),
 * the same way `/sandbox` is. Their own screen, not a panel over the map: they
 * open no WebSocket and load no session state, so they cost nothing while the
 * map is the thing being used, and a broken map cannot take the stats down
 * with it.
 *
 * The drilldown is a sibling rather than a section of the dashboard: it reads
 * a different endpoint, and the dashboard's window request has no business
 * running while one session is being read.
 */
export function StatsPage({ route }: { route: StatsRoute }) {
  if (route.kind === 'session') return <SessionDrilldown id={route.id} />
  return <StatsDashboard />
}

/**
 * The dashboard of canvas 10a. One request feeds every panel: the filters
 * apply to all of them, and two requests could answer from two different
 * windows.
 */
function StatsDashboard() {
  const [filters, setFilters] = useState<StatsFilters>(() => readStatsFilters())
  const [overview, setOverview] = useState<StatsOverview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [projects, setProjects] = useState<Array<{ cwd: string }>>([])
  const [models, setModels] = useState<OrbitalModel[]>([])
  const [providers, setProviders] = useState<ApiProvider[]>([])
  const [showWaits, setShowWaits] = useShowHumanWait()

  // Only the newest request may write: filters can change faster than the
  // server answers, and an older response landing last would show a window
  // nobody is looking at.
  const requestSeq = useRef(0)

  useEffect(() => {
    const seq = ++requestSeq.current
    api
      .statsOverview(filters)
      .then((data) => {
        if (requestSeq.current !== seq) return
        setOverview(data)
        setError(null)
      })
      .catch((err: unknown) => {
        if (requestSeq.current !== seq) return
        // Shown on the page rather than pushed through `lib/errors`: that
        // helper posts a toast into the store, and this screen renders no
        // toast surface (the map owns it).
        setError(err instanceof ApiError ? err.message || 'request failed' : String(err))
      })
  }, [filters])

  useEffect(() => {
    void api.listProjects().then(setProjects).catch(() => setProjects([]))
    void api.listModels().then((r) => setModels(r.models)).catch(() => setModels([]))
  }, [])

  // Another provider's models are only wanted once it has sessions here.
  const byProvider = overview?.byProvider
  const several = filters.provider !== null || (byProvider ?? []).some((p) => p.provider !== DEFAULT_PROVIDER)
  useEffect(() => {
    if (several) void api.listProviders().then(setProviders).catch(() => setProviders([]))
  }, [several])
  const modelChoices = useMemo(
    () => [
      ...(filters.provider === null || filters.provider === DEFAULT_PROVIDER ? models : []),
      ...providers
        .filter((p) => filters.provider === null || p.id === filters.provider)
        .flatMap((p) => providerCatalog(p) ?? []),
    ],
    [models, providers, filters.provider],
  )

  // Filters live in the URL (10e): a filtered dashboard survives a reload and
  // can be pasted. Pushed rather than replaced, so Back undoes a filter change
  // the way it undoes any other step.
  const applyFilters = useCallback((next: StatsFilters) => {
    setFilters(next)
    window.history.pushState(null, '', statsUrl(next))
  }, [])

  useEffect(() => {
    const onPopState = () => setFilters(readStatsFilters())
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  // The empty state is its own artboard, sky included: 10c lights one soft
  // radial behind the middle of the page, where the unmeasured planet sits,
  // instead of 10a's two off-centre washes behind panels that are not there.
  const empty = overview !== null && overview.sessionCount === 0

  return (
    // ORBITAL / STATS, and esc as the only item on the right: the ORBITAL
    // crumb and esc replace the MAP · STATS switch (canvas `Feature - Page
    // headers` 25b).
    <StatsShell sky={empty ? 'empty' : 'dashboard'} bar={<PageBar route={{ page: 'stats' }} surface="sky" />}>
      <StatsFilterBar
        filters={filters}
        projects={projects}
        models={modelChoices}
        byProvider={byProvider ?? []}
        summary={
          overview === null
            ? null
            : {
                sessionCount: overview.sessionCount,
                windowStart: overview.windowStart,
                windowEnd: overview.windowEnd,
              }
        }
        onChange={applyFilters}
        showWaits={showWaits}
        onShowWaits={setShowWaits}
      />

      {error !== null && (
        <div className="rounded-[14px] border border-danger-soft/35 bg-space/45 px-[14px] py-3 font-mono fs-11.5 text-danger-soft">
          stats unavailable — {error}
        </div>
      )}

      {overview === null && error === null && (
        <div className="flex flex-1 items-center justify-center font-mono fs-11.5 text-ink-900/50">
          reading transcripts…
        </div>
      )}

      {overview !== null &&
        (overview.sessionCount === 0 ? (
          <StatsEmpty onStartSession={() => window.location.assign(`/?${NEW_SESSION_PARAM}=1`)} />
        ) : (
          <ErrorBoundary label="Stats">
            <Dashboard overview={overview} showWaits={showWaits} />
          </ErrorBoundary>
        ))}
    </StatsShell>
  )
}

/**
 * The 80a grid: the busy chart and the cache trend side by side in the
 * canvas's own 880 / 448 proportion over its 1360px content width, and the
 * tool leaderboard across the full width under them.
 */
function Dashboard({ overview, showWaits }: { overview: StatsOverview; showWaits: boolean }) {
  const days = fillDaySeries(overview.daySeries, overview.windowStart, overview.windowEnd)

  return (
    <div className="flex flex-1 flex-col gap-4">
      <StatsTiles
        totals={overview.totals}
        costDeltaPct={overview.costDeltaPct}
        window={overview.filters.window}
        byProvider={overview.byProvider}
        showWaits={showWaits}
      />

      <div className="flex gap-8">
        <div className="flex min-w-0 flex-col" style={{ flex: '880 1 0' }}>
          <BusyPerDayChart days={days} showWaits={showWaits} />
        </div>
        <div className="flex min-w-0 flex-col" style={{ flex: '448 1 0' }}>
          <CacheRatioChart series={overview.cacheRatioSeries} ratio={overview.totals.cachedRatio} />
        </div>
      </div>

      <ToolLeaderboard
        leaderboard={overview.toolLeaderboard}
        totals={overview.totals}
        showWaits={showWaits}
      />
    </div>
  )
}
