import { providerNameOf } from '@orbital/shared/providers'
import type { ProviderStats } from '@orbital/shared/stats'
import type { OrbitalModel } from '../lib/types'
import { modelChipLabel } from '../lib/models'
import { Select } from '../ui/Select'
import { Segmented } from '../ui/Segmented'
import { STATS_WINDOWS, type StatsFilters } from './filters'
import { projectOptions } from './projects'
import { WaitSwitch } from './WaitParts'

/**
 * The dashboard's filter bar (canvas 10a): window toggle, project and model,
 * and the range the numbers on screen actually cover. Every filter applies to
 * every panel, so they are one control group over one state.
 *
 * The two dropdowns are `ui/Select` — the app never uses a native `<select>`
 * (see web/CLAUDE.md). Their `short` label is what puts `project:` inside the
 * trigger the way the canvas draws it, while the menu lists bare values.
 */
export function StatsFilterBar({
  filters,
  projects,
  models,
  byProvider,
  summary,
  onChange,
  showWaits,
  onShowWaits,
}: {
  filters: StatsFilters
  projects: ReadonlyArray<{ cwd: string }>
  models: OrbitalModel[]
  /** The providers with sessions in range; one or none gives nothing to choose from. */
  byProvider: readonly ProviderStats[]
  /** What the window turned out to cover; null until the first response lands. */
  summary: { sessionCount: number; windowStart: number | null; windowEnd: number } | null
  onChange: (next: StatsFilters) => void
  /** "Show time spent waiting on you" — a preference, so it sits apart from the filters and never enters the URL. */
  showWaits: boolean
  onShowWaits: (next: boolean) => void
}) {
  const projectChoices = projectOptions(projects).map((option) => ({
    ...option,
    short: `project: ${option.label}`,
  }))

  const providers = byProvider.map((p) => ({ value: p.provider, label: p.name }))
  // Of one that has nothing in this range the filter must stay in sight, to be taken off.
  if (filters.provider && !providers.some((p) => p.value === filters.provider)) {
    providers.push({ value: filters.provider, label: providerNameOf(filters.provider) })
  }
  const providerChoices = [
    { value: '', label: 'all', short: 'provider: all' },
    ...providers.map((p) => ({ ...p, short: `provider: ${p.label}` })),
  ]

  const seenModels = new Set<string>()
  const modelChoices = [
    { value: '', label: 'all', short: 'model: all' },
    ...models
      // Two catalog entries can resolve to one model id (a variant and its
      // base), and the filter is on the resolved id — so the second is not an
      // option, it is the same option twice.
      .filter((model) => {
        if (seenModels.has(model.resolvedModel)) return false
        seenModels.add(model.resolvedModel)
        return true
      })
      .map((model) => ({
        value: model.resolvedModel,
        label: modelChipLabel(model),
        short: `model: ${modelChipLabel(model)}`,
      })),
  ]

  return (
    <div className="flex items-center gap-2.5">
      <Segmented
        label="window"
        size="filter"
        options={STATS_WINDOWS.map((value) => ({ value, label: value }))}
        value={filters.window}
        onChange={(window) => onChange({ ...filters, window })}
      />

      <Select
        aria-label="project"
        options={projectChoices}
        value={filters.project ?? ''}
        onChange={(value) => onChange({ ...filters, project: value === '' ? null : value })}
      />
      <Select
        aria-label="model"
        options={modelChoices}
        value={filters.model ?? ''}
        onChange={(value) => onChange({ ...filters, model: value === '' ? null : value })}
      />
      {(providers.length > 1 || filters.provider !== null) && (
        <Select
          aria-label="provider"
          options={providerChoices}
          value={filters.provider ?? ''}
          // A model is one provider's, so the one chosen before would leave nothing.
          onChange={(value) => onChange({ ...filters, provider: value === '' ? null : value, model: null })}
        />
      )}

      <span className="flex-1" />
      {summary !== null && (
        <div className="font-mono fs-10.5 text-ink-900/50">
          {rangeLabel(summary.windowStart, summary.windowEnd)} · {summary.sessionCount} sessions ·
          local data only
        </div>
      )}
      {/* 10i: a hairline divider, then the switch at the row's right end. */}
      <span aria-hidden className="block h-5 w-px bg-line/14" />
      <WaitSwitch on={showWaits} onChange={onShowWaits} />
    </div>
  )
}

/** "14 Sep – 20 Sep 2026", or "all time" for the window that has no start. */
function rangeLabel(windowStart: number | null, windowEnd: number): string {
  const end = new Date(windowEnd).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
  if (windowStart === null) return `all time · to ${end}`
  const start = new Date(windowStart).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
  })
  return `${start} – ${end}`
}
