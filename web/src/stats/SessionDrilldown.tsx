import { swatch } from '../lib/palette'
import { useEffect, useState, type ReactNode } from 'react'
import { api, ApiError } from '../lib/api'
import { modelNameForId } from '../lib/models'
import { SESSION_PARAM } from '../lib/sessionUrl'
import type { ApiSession, OrbitalModel, SessionStatsDetail } from '../lib/types'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { PageBar } from '../ui/PageBar'
import { PANEL_CLASS, PANEL_LABEL_CLASS, TIME_CATEGORIES, TRACK_COLOR } from './constants'
import {
  formatCostAmount,
  formatPercent,
  formatSessionSpan,
  formatStatsDuration,
  formatTokens,
  splitTokens,
} from './format'
import { projectLabeller } from './projects'
import { busyMsOf, spanOf } from './rollup'
import { STATS_PATH } from './route'
import { StatsShell } from './StatsShell'
import { ContextByMessage } from './ContextByMessage'
import { MessageList } from './MessageList'
import { listCounts } from './messages'
import { SessionToolsPanel } from './SessionToolsPanel'
import { sessionWaitCounts, waitCountLine } from './humanWait'
import { useShowHumanWait, WaitTile } from './WaitParts'

/**
 * A session whose last message has not finished: at work, or stopped on a
 * question or a prompt part-way through it.
 */
const IN_FLIGHT_STATUSES: ReadonlySet<string> = new Set(['working', 'needs_input'])

/** How often the page re-reads while the last message is in flight. */
const LIVE_REFRESH_MS = 15_000

/**
 * `/stats/session/<id>` — canvas 80b. One session: which of the user's
 * messages took the time and the money, what the tools and subagents did,
 * and what it cost.
 *
 * One request feeds the numbers, the same way the dashboard is fed by one:
 * the endpoint groups the turns into messages from the transcript on demand,
 * so a second read could answer from a transcript that has grown in between.
 */
export function SessionDrilldown({ id }: { id: string }) {
  const [detail, setDetail] = useState<SessionStatsDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [projects, setProjects] = useState<Array<{ cwd: string }>>([])
  const [models, setModels] = useState<OrbitalModel[]>([])
  // Read here, switched on the dashboard: the drilldown follows the preference.
  const [showWaits] = useShowHumanWait()

  // The session's own row: its tag, path and status for the bar (25c), and
  // whether its last message is still in flight. The stats endpoint carries
  // none of them. A session Orbital does not know leaves the bar with its
  // crumbs and esc.
  const [session, setSession] = useState<ApiSession | null>(null)
  const inFlight = session !== null && IN_FLIGHT_STATUSES.has(session.status)
  const working = session?.status === 'working'

  useEffect(() => {
    setDetail(null)
    setSession(null)
  }, [id])

  // Both reads together, and again on a slow beat while the last message is
  // in flight — the page has no socket of its own, and a row that says
  // "running" over numbers that stopped moving, or after the session ended,
  // is wrong either way. A settled session is read once.
  //
  // The stats read makes the server parse the whole transcript, so the beat
  // repeats it only while the session is at work. A session waiting on an
  // answer writes nothing: its beat reads the session alone, and the stats
  // are read again when its status changes.
  useEffect(() => {
    let current = true
    const readSession = () => {
      api.getSession(id).then(
        (data) => {
          if (current) setSession(data?.session ?? null)
        },
        () => {},
      )
    }
    const read = () => {
      api
        // The page draws the message list, so it is one of the two callers
        // that pays for the on-demand timeline.
        .sessionStats(id, { timeline: true })
        .then((data) => {
          if (!current) return
          setDetail(data)
          setError(null)
        })
        .catch((err: unknown) => {
          if (current) setError(err instanceof ApiError ? err.message || 'request failed' : String(err))
        })
      readSession()
    }
    read()
    const timer = inFlight ? window.setInterval(working ? read : readSession, LIVE_REFRESH_MS) : null
    return () => {
      current = false
      if (timer !== null) window.clearInterval(timer)
    }
  }, [id, inFlight, working])

  useEffect(() => {
    void api.listProjects().then(setProjects).catch(() => setProjects([]))
    void api.listModels().then((r) => setModels(r.models)).catch(() => setModels([]))
  }, [])

  // ORBITAL / STATS / <session>; right, path · status chip · esc (canvas
  // `Feature - Page headers` 25c). Until the stats answer, the crumb reads
  // the head of the uuid, as the meta line does.
  const bar = (
    <PageBar
      route={{ page: 'drilldown', title: detail?.session.title ?? session?.title ?? id.slice(0, 8) }}
      surface="sky"
      session={session}
      onCrumb={{ stats: backToStats }}
    />
  )

  return (
    <StatsShell sky="session" bar={bar} fill>
      {error !== null && (
        <div className="rounded-[14px] border border-danger-soft/35 bg-space/45 px-[14px] py-3 font-mono fs-11.5 text-danger-soft">
          session stats unavailable — {error}
        </div>
      )}

      {detail === null && error === null && (
        <div className="flex flex-1 items-center justify-center font-mono fs-11.5 text-ink-900/50">
          reading the transcript…
        </div>
      )}

      {detail !== null && (
        <ErrorBoundary label="Session stats">
          <SessionMeta
            detail={detail}
            projectLabel={projectLabeller(projects)(detail.session.projectDir)}
            modelName={modelNameForId(
              // The transcript's own id is what was actually billed; the
              // requested one (`opus[1m]`) is the fallback for a session the
              // indexer has not resolved yet.
              detail.session.resolvedModel ?? detail.session.model ?? '',
              models
            )}
          />
          <SessionTiles detail={detail} showWaits={showWaits} />

          {/* 80b's 880 / 448 columns over its 1360px content width; the list
              takes the full height that is left and scrolls inside. */}
          <div className="flex min-h-0 flex-1 gap-8">
            <div className="flex min-h-0 min-w-0 flex-col" style={{ flex: '880 1 0' }}>
              <MessageList
                messages={detail.messages}
                offMessageCost={detail.offMessageCost}
                unmatchedSubagentCost={detail.unmatchedSubagentCost}
                live={inFlight}
              />
            </div>
            <div className="flex min-h-0 min-w-0 flex-col gap-4" style={{ flex: '448 1 0' }}>
              <SessionToolsPanel detail={detail} />
              <MoneyPanel cost={detail.cost} />
            </div>
          </div>
        </ErrorBoundary>
      )}
    </StatsShell>
  )
}

/**
 * The way up, by the STATS crumb or `global.up` (canvas `Feature - Page headers` 25c).
 * When the dashboard is the previous entry it goes back through history,
 * which restores the scroll position the user left it at; otherwise it loads
 * `/stats`. The crumb stays a real link, so a ⌘-click still opens the
 * dashboard in a tab of its own.
 */
function backToStats(): void {
  const referrer = document.referrer
  const fromDashboard =
    referrer !== '' &&
    new URL(referrer).origin === window.location.origin &&
    new URL(referrer).pathname === STATS_PATH
  if (fromDashboard) window.history.back()
  else window.location.assign(STATS_PATH)
}

function SessionMeta({
  detail,
  projectLabel,
  modelName,
}: {
  detail: SessionStatsDetail
  projectLabel: string | null
  modelName: string
}) {
  const { session } = detail
  // Messages are counted, not turns (80b) — the same number the list's
  // header prints, from the same read.
  const messagesLabel = `${listCounts(detail.messages).messages} messages`
  const meta = [
    projectLabel,
    // The head of the uuid, as every transcript filename and the canvas print it.
    session.id.slice(0, 8),
    modelName || null,
    formatSessionSpan(session.firstAt, session.lastAt),
    messagesLabel,
  ].filter((part): part is string => part !== null && part !== '')

  return (
    <div className="flex items-end gap-[14px]">
      <span
        className="mb-1.5 block h-[11px] w-[11px] rounded-full"
        style={{
          background: 'oklch(var(--tb-l) var(--tb-c) 210)',
          boxShadow: '0 0 10px oklch(80% .13 210 / .7)',
        }}
      />
      <div className="min-w-0">
        <h1 className="truncate fs-21 font-bold tracking-[-0.01em]">{session.title}</h1>
        <div className="mt-[5px] truncate font-mono fs-10.5 text-ink-900/60">
          {meta.join(' · ')}
        </div>
      </div>
      <span className="flex-1" />
      <ContextByMessage messages={detail.messages} />
      {/* Leaves /stats for the map, which owns the transcript (ADR
          `selected-session-lives-in-the-url-query`). */}
      <a
        href={`/?${SESSION_PARAM}=${encodeURIComponent(session.id)}`}
        className="rounded-lg border border-line/16 bg-space/50 px-[13px] py-[7px] font-mono fs-11 text-ink-300 no-underline"
      >
        open transcript
      </a>
    </div>
  )
}

/** 10b's tile row: busy of elapsed, tokens, cost, the four-way split, and the wait on the user beside it (10j). */
function SessionTiles({ detail, showWaits }: { detail: SessionStatsDetail; showWaits: boolean }) {
  const { rollup, cost, session } = detail
  const busyMs = busyMsOf(rollup)
  const { elapsedMs, idleMs } = spanOf(session, busyMs, showWaits ? rollup.humanWaitMs : 0)

  const inputTotal = rollup.inputTokens + rollup.cacheReadTokens + rollup.cacheCreationTokens
  const tokens = splitTokens(inputTotal + rollup.outputTokens)
  const cachedRatio = inputTotal > 0 ? rollup.cacheReadTokens / inputTotal : null
  const share = (ms: number) => (busyMs > 0 ? ms / busyMs : 0)

  return (
    <div className="flex gap-3">
      <Tile label="BUSY TIME" weight={180}>
        <Hero value={formatStatsDuration(busyMs)} />
        <SubLine>
          {elapsedMs === null ? 'no measured span' : `of ${formatStatsDuration(elapsedMs)} elapsed`}
          {idleMs !== null && idleMs > 0 && ` · ${formatStatsDuration(idleMs)} idle`}
        </SubLine>
      </Tile>

      <Tile label="TOKENS" weight={180}>
        <Hero value={tokens.value} unit={tokens.unit} />
        <SubLine>
          out {formatTokens(rollup.outputTokens)}
          {cachedRatio !== null && ` · cached ${formatPercent(cachedRatio)}`}
        </SubLine>
      </Tile>

      {/* The cost tile is the one 10b borders in the critical hue: uncached
          input is what a drilldown is usually opened to explain. */}
      <Tile label="COST" weight={180} border={swatch('danger-soft', 0.3)}>
        <Hero value={formatCostAmount(cost.total)} unit="$" unitLeading />
        <SubLine tone={swatch('danger-soft')}>${formatCostAmount(cost.uncachedInput)} uncached input</SubLine>
      </Tile>

      <Tile label="SPLIT" weight={634}>
        <div
          className="mt-2.5 flex h-2.5 overflow-hidden rounded-[3px]"
          style={{ background: TRACK_COLOR }}
        >
          {TIME_CATEGORIES.map((category) => (
            <div
              key={category.field}
              style={{ width: `${share(rollup[category.field]) * 100}%`, background: category.color }}
            />
          ))}
        </div>
        <div className="mt-[9px] flex flex-wrap gap-4 font-mono fs-10.5 text-ink-900/80">
          {TIME_CATEGORIES.map((category) => (
            <span key={category.field} className="flex items-center gap-1.5">
              <span
                className="block h-2 w-2 rounded-[2px]"
                style={{ background: category.color }}
              />
              {formatStatsDuration(rollup[category.field])}
            </span>
          ))}
        </div>
      </Tile>

      <WaitTile
        variant="drilldown"
        timeShown={showWaits}
        ms={rollup.humanWaitMs}
        countLine={waitCountLine(sessionWaitCounts(rollup))}
      />
    </div>
  )
}

function Tile({
  label,
  weight,
  border,
  children,
}: {
  label: string
  weight: number
  border?: string
  children: ReactNode
}) {
  return (
    <section
      aria-label={label}
      // 10j's own widths (180 / 180 / 180 / 634, and the 138 wait tile, over
      // its 1360 content column) as weights, so the row keeps the proportions
      // at any window size.
      style={{ flex: `${weight} 1 0`, borderColor: border }}
      className={`${PANEL_CLASS} min-w-0 px-4 py-3.5`}
    >
      <div className={PANEL_LABEL_CLASS}>{label}</div>
      {children}
    </section>
  )
}

/** 10b's hero numeral: mono 30/1 at −.02em, the unit at 19 and .75 alpha — smaller than 10a's, which has three tiles to 10b's four. */
function Hero({
  value,
  unit,
  unitLeading = false,
}: {
  value: string
  unit?: string
  unitLeading?: boolean
}) {
  const unitSpan = unit ? (
    <span className="fs-19 text-ink-300/75">{unit}</span>
  ) : null
  return (
    <div className="mt-2 font-mono fs-30 leading-none tracking-[-0.02em] text-ink-100">
      {unitLeading && unitSpan}
      {value}
      {!unitLeading && unitSpan}
    </div>
  )
}

function SubLine({ children, tone }: { children: ReactNode; tone?: string }) {
  return (
    <div
      className="mt-[7px] font-mono fs-10.5"
      style={{ color: tone ?? swatch('ink-900', 0.6) }}
    >
      {children}
    </div>
  )
}

/** The four priced lines of 10b's WHERE THE MONEY WENT, plus what subagents added. */
const COST_ROWS: Array<{ label: string; field: Exclude<keyof SessionStatsDetail['cost'], 'known' | 'estimated' | 'partial' | 'split'>; color: string }> = [
  { label: 'uncached input', field: 'uncachedInput', color: swatch('danger-soft') },
  { label: 'cache read', field: 'cacheRead', color: swatch('accent') },
  { label: 'cache write', field: 'cacheWrite', color: swatch('accent') },
  { label: 'output', field: 'output', color: '#b18cff' },
  // Priced from the subagents' own usage, so it is not part of the four above
  // and would otherwise be a gap between the rows and the total.
  { label: 'subagents', field: 'subagentTotal', color: '#67e0a3' },
]

function MoneyPanel({ cost }: { cost: SessionStatsDetail['cost'] }) {
  const rows = COST_ROWS.filter((row) => row.field !== 'subagentTotal' || cost.subagentTotal > 0)

  return (
    <section aria-label="Where the money went" className={`${PANEL_CLASS} px-[18px] py-4`}>
      <div className={PANEL_LABEL_CLASS}>WHERE THE MONEY WENT</div>
      <div className="mt-3 flex flex-col gap-[11px] font-mono fs-11.5 text-ink-100">
        {rows.map((row) => (
          <div key={row.label} className="flex items-center gap-3">
            <span className="w-[132px] shrink-0 text-ink-900/75">{row.label}</span>
            <span
              className="block h-[5px] flex-1 rounded-[3px]"
              style={{ background: TRACK_COLOR }}
            >
              <span
                className="block h-[5px] rounded-[3px]"
                style={{
                  width: `${cost.total > 0 ? (cost[row.field] / cost.total) * 100 : 0}%`,
                  background: row.color,
                }}
              />
            </span>
            <span className="w-[58px] shrink-0 text-right">${formatCostAmount(cost[row.field])}</span>
          </div>
        ))}
        <div className="mt-[3px] flex items-baseline border-t border-line/10 pt-2.5">
          <span className="text-ink-900/75">total</span>
          <span className="flex-1" />
          <span className="fs-17">${formatCostAmount(cost.total)}</span>
        </div>
      </div>
    </section>
  )
}
