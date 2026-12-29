import { formatContextWindow } from '../lib/format'
import type { OrbitalModel } from '../lib/types'

export interface ModelCardsProps {
  models: OrbitalModel[]
  /** SDK `value` of the selected model, or null when nothing is chosen yet. */
  value: string | null
  onChange: (value: string) => void
  /** SDK `value` of the Settings default — marked `DEFAULT` when it is not the selection. */
  defaultValue?: string | null
  disabled?: boolean
  /** Settings variant (canvas 4c): short version + context line, no blurb. */
  compact?: boolean
  /**
   * Appends an `Other` card for a model id the catalog does not list. While
   * it is active no catalog card is, whatever `value` says.
   */
  other?: { active: boolean; onSelect: () => void }
}

const OTHER_BLURB = 'Any model id Claude Code accepts'

/** A model's context window as the cards and New session's dropdown spell it (`200K CTX`), or null when unknown. */
export function contextLabel(model: OrbitalModel): string | null {
  return model.contextWindow !== null ? `${formatContextWindow(model.contextWindow).toUpperCase()} CTX` : null
}

/**
 * A recent-model card's context line (canvas 72c, 72d): `DEFAULT · 1M` on
 * the default — `DEFAULT` leads, so it is never the part an ellipsis cuts —
 * `1M CTX` on any other, empty when the window is unknown.
 */
export function cardMetaLabel(model: OrbitalModel, defaultValue: string | null): string {
  if (model.value !== defaultValue) return contextLabel(model) ?? ''
  return model.contextWindow !== null ? `DEFAULT · ${formatContextWindow(model.contextWindow).toUpperCase()}` : 'DEFAULT'
}

function cardClassName(active: boolean, compact: boolean): string {
  return [
    'relative min-w-0 text-left transition-colors',
    'disabled:cursor-not-allowed disabled:opacity-40',
    // canvas 4c: padding 10px 12px on a 9px radius. canvas 4b: padding 12px 14px on a 10px radius.
    compact ? 'rounded-[9px] border px-3 py-2.5' : 'rounded-[10px] border px-3.5 py-3',
    active
      ? compact
        ? // canvas 4c selected: border .7 / bg .08, no glow, no dot.
          'border-accent/70 bg-accent/8'
        : // canvas 4b selected: border .7 / bg .08, plus a 20px .15-alpha glow.
          'border-accent/70 bg-accent/8 shadow-[0_0_20px_color-mix(in_oklab,_var(--color-accent)_15%,_transparent)]'
      : 'border-line/14 bg-space/40 hover:bg-ink-50/5',
  ].join(' ')
}

/** canvas 4b: 7px accent dot with a glow, 10px inset from the corner. */
function ActiveDot() {
  return (
    <span
      aria-hidden
      className="absolute right-2.5 top-2.5 h-[7px] w-[7px] rounded-full bg-accent shadow-[0_0_8px_var(--color-accent)]"
    />
  )
}

function cardTitleClassName(compact: boolean): string {
  return ['block truncate font-mono text-ink-100', compact ? 'fs-11.5' : 'fs-12 leading-(--text-xs--line-height)'].join(' ')
}

function blurbClassName(active: boolean): string {
  // canvas 4b body: 5px top margin.
  return [
    'mt-[5px] block fs-11.5 leading-[1.4] [text-wrap:pretty]',
    active ? 'text-ink-500/85' : 'text-ink-900/70',
  ].join(' ')
}

/** What stands in for the cards while `from`, Claude Code or another provider, gave no model list. */
export function ModelsUnread({ from = 'Claude Code' }: { from?: string }) {
  return (
    <p className="rounded-[10px] border border-line/14 bg-space/40 px-3.5 py-3 fs-11.5 leading-[1.4] text-ink-900/70">
      The model list could not be read from {from}. Sessions still launch — they use whatever
      model {from} is configured with.
    </p>
  )
}

/**
 * Selectable model cards, shared between `NewSessionDialog` (canvas 4b) and
 * `Settings` (4c) — the same "build it once" arrangement `ui/ModeCards.tsx`
 * uses for permission modes.
 *
 * The grid is `auto-fit`, not the canvas's fixed four columns: the list comes
 * from the SDK, so a fifth model must wrap rather than overflow.
 *
 * 4b's `SLOWEST · $$$$` line is replaced by the context window. `ModelInfo`
 * carries no price or speed, and a hand-maintained table of either would be
 * wrong within weeks — see `docs/decisions/models-come-from-the-sdk.md`.
 *
 * 4c lays its compact row out as `display:flex;gap:8px` with each card
 * `flex:1`, which assumes exactly four cards. Ours stays the same
 * `auto-fit`/`minmax` grid as the full variant instead of switching to flex:
 * with a dynamic model list, `flex:1` would squeeze every card narrower to
 * fit the 320px settings column rather than wrapping — the same overflow
 * the 4b grid departure above already exists to avoid.
 */
export function ModelCards({
  models,
  value,
  onChange,
  defaultValue = null,
  disabled = false,
  compact = false,
  other,
}: ModelCardsProps) {
  if (models.length === 0) return <ModelsUnread />

  return (
    <div
      role="radiogroup"
      aria-label="Model"
      className="grid w-full gap-2"
      style={{ gridTemplateColumns: `repeat(auto-fit, minmax(${compact ? 120 : 150}px, 1fr))` }}
    >
      {models.map((model) => {
        const active = !other?.active && value === model.value
        const isDefault = !active && defaultValue === model.value
        return (
          <button
            key={model.value}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={model.shortVersion}
            data-active={active}
            data-model={model.value}
            disabled={disabled}
            onClick={() => onChange(model.value)}
            className={cardClassName(active, compact)}
          >
            {active && !compact && <ActiveDot />}
            <span className={cardTitleClassName(compact)}>{model.shortVersion}</span>
            {compact
              ? model.contextWindow !== null && (
                  <span className="mt-1 block fs-11 leading-[1.4] text-ink-900/70">
                    {formatContextWindow(model.contextWindow)} ctx
                  </span>
                )
              : <span className={blurbClassName(active)}>{model.blurb}</span>}
            {!compact && (model.contextWindow !== null || isDefault) && (
              // canvas 4b meta line: 8px top margin, 9.5px mono, .1em tracking.
              <span
                className={[
                  'mt-2 flex items-center gap-2 font-mono fs-9.5 tracking-[0.1em]',
                  active ? 'text-accent' : 'text-ink-900/50',
                ].join(' ')}
              >
                {isDefault && <span>DEFAULT</span>}
                {model.contextWindow !== null && <span>{contextLabel(model)}</span>}
              </span>
            )}
            {compact && isDefault && (
              <span className="mt-1 block font-mono fs-9.5 tracking-[0.1em] text-ink-900/50">
                DEFAULT
              </span>
            )}
          </button>
        )
      })}
      {other && (
        <button
          type="button"
          role="radio"
          aria-checked={other.active}
          aria-label="Other"
          data-active={other.active}
          disabled={disabled}
          onClick={other.onSelect}
          className={cardClassName(other.active, compact)}
        >
          {other.active && !compact && <ActiveDot />}
          <span className={cardTitleClassName(compact)}>Other</span>
          {!compact && <span className={blurbClassName(other.active)}>{OTHER_BLURB}</span>}
        </button>
      )}
    </div>
  )
}
