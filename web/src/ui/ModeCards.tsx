import type { PermissionModeInfo } from '@orbital/shared/providers'
import { permissionMode } from '../lib/permissionModes'
import { BUILT_IN_MODES, modeSentence, modeShapeOf } from '../lib/providers'
import { ModeMark } from './ModeMark'

export interface ModeCardsProps {
  value: string
  onChange: (mode: string) => void
  /** The modes of the provider the session runs on, in its order; Claude's when left out. */
  modes?: readonly PermissionModeInfo[]
  disabled?: boolean
  /** Settings variant (canvas 2f): short copy, `bypass` short label, tighter card, no selection pip. */
  compact?: boolean
  /** Phone variant (canvas 9d): the compact copy on a taller 12px-radius card a thumb can hit. */
  touch?: boolean
}

/**
 * Selectable permission-mode cards, shared between `NewSessionDialog` and
 * `Settings` (artboards 2d and 2f show the same four cards) rather than
 * duplicated.
 *
 * The grid is 2×2 in both variants. Four cards in one row would give the
 * settings column 80px per card; two rows of two is what the canvas draws.
 *
 * Copy and order are the provider's own data (`providerModes`), the short copy
 * and the dot colours `lib/permissionModes.ts`'s. A provider whose sandbox
 * decides gets `SandboxModeCards` instead: another family, so that the two are
 * not taken for each other.
 */
export function ModeCards({
  value,
  onChange,
  modes = BUILT_IN_MODES.list,
  disabled = false,
  compact: compactProp = false,
  touch = false,
}: ModeCardsProps) {
  const compact = compactProp || touch
  if (modeShapeOf(modes) === 'square') {
    return <SandboxModeCards value={value} onChange={onChange} modes={modes} disabled={disabled} touch={touch} />
  }
  return (
    <div role="radiogroup" aria-label="Permission mode" className="grid w-full grid-cols-2 gap-2">
      {modes.map((mode) => {
        const active = value === mode.id
        const short = compact ? permissionMode(mode.id) : undefined
        // 9d spells `bypassPermissions` out: the phone card is wide enough.
        const label = (!touch && short?.shortLabel) || mode.name
        return (
          <button
            key={mode.id}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={label}
            data-active={active}
            data-mode={mode.id}
            disabled={disabled}
            onClick={() => onChange(mode.id)}
            className={[
              'relative min-w-0 text-left transition-colors',
              'disabled:cursor-not-allowed disabled:opacity-40',
              // 2f: 10px/12px on a 9px radius. 2d: 12px/14px on a 10px radius.
              // 9d: 10px/12px on a 12px radius, 60px tall.
              touch
                ? 'min-h-15 rounded-[12px] border px-3 py-2.5'
                : compact
                  ? 'rounded-[9px] border px-3 py-2.5'
                  : 'rounded-[10px] border px-3.5 py-3',
              active
                ? compact
                  ? 'border-accent/70 bg-accent/8'
                  : 'border-accent/70 bg-accent/8 shadow-[0_0_20px_color-mix(in_oklab,_var(--color-accent)_15%,_transparent)]'
                : 'border-line/14 bg-space/40 hover:bg-ink-50/5',
            ].join(' ')}
          >
            {active && !compact && (
              // 7px accent pip with a glow, 10px inset from the corner (2d).
              // Selection is border + fill + pip: three channels, none of them
              // the mode dot, so the choice survives colour blindness.
              <span
                aria-hidden
                className="absolute right-2.5 top-2.5 h-[7px] w-[7px] rounded-full bg-accent shadow-[0_0_8px_var(--color-accent)]"
              />
            )}
            <span
              className={[
                'flex items-center font-mono text-ink-100',
                touch ? 'gap-[7px] fs-12' : compact ? 'gap-[7px] fs-11.5' : 'gap-2 fs-12 leading-(--text-xs--line-height)',
              ].join(' ')}
            >
              <ModeMark mode={mode} modes={modes} size="card" />
              {label}
            </span>
            <span
              className={[
                'block leading-[1.4] [text-wrap:pretty]',
                touch ? 'mt-1 fs-11.5 leading-[1.35]' : compact ? 'mt-1 fs-11' : 'mt-[5px] fs-11.5',
                active && !compact ? 'text-ink-500/85' : touch ? 'text-ink-900/65' : 'text-ink-900/70',
              ].join(' ')}
            >
              {short?.shortDescription ?? modeSentence(mode)}
            </span>
          </button>
        )
      })}
    </div>
  )
}

/** canvas 84c: three cards in a row; a list that would leave one alone on its row goes by two. */
function sandboxColumns(count: number): number {
  return count % 3 === 1 ? 2 : 3
}

/**
 * The modes of a provider whose sandbox decides (canvas 84c): names in words,
 * the square mark, and in each what happens without asking before what it
 * asks for.
 */
function SandboxModeCards({
  value,
  onChange,
  modes,
  disabled,
  touch,
}: Required<Pick<ModeCardsProps, 'value' | 'onChange' | 'modes' | 'disabled' | 'touch'>>) {
  return (
    <div
      role="radiogroup"
      aria-label="Permissions"
      className="grid w-full gap-2"
      style={{ gridTemplateColumns: `repeat(${touch ? 1 : sandboxColumns(modes.length)}, minmax(0, 1fr))` }}
    >
      {modes.map((mode) => {
        const active = value === mode.id
        return (
          <button
            key={mode.id}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={mode.name}
            data-active={active}
            data-mode={mode.id}
            disabled={disabled}
            onClick={() => onChange(mode.id)}
            className={[
              'relative flex min-w-0 border text-left transition-colors',
              'disabled:cursor-not-allowed disabled:opacity-40',
              // 84g: a row a thumb can hit, its mark beside both lines.
              touch ? 'min-h-[54px] items-center gap-[13px] rounded-[12px] px-[13px] py-1.5' : 'flex-col rounded-[10px] px-3 py-2.5',
              active
                ? touch
                  ? 'border-accent/70 bg-accent/8'
                  : 'border-accent/70 bg-accent/8 shadow-[0_0_20px_color-mix(in_oklab,_var(--color-accent)_15%,_transparent)]'
                : 'border-line/14 bg-space/40 hover:bg-ink-50/5',
            ].join(' ')}
          >
            {active && !touch && (
              <span
                aria-hidden
                className="absolute right-[9px] top-[9px] block size-[7px] rounded-full bg-accent shadow-[0_0_8px_var(--color-accent)]"
              />
            )}
            {touch ? (
              <>
                <ModeMark mode={mode} modes={modes} size="header" />
                <span className="min-w-0">
                  <span className="block truncate fs-14 font-semibold text-ink-100">{mode.name}</span>
                  <span className="mt-0.5 block fs-12 leading-[1.35] text-ink-900/85 [text-wrap:pretty]">{modeSentence(mode)}</span>
                </span>
              </>
            ) : (
              <>
                <span className="flex items-center gap-2.5 pr-2 fs-13 font-semibold text-ink-100">
                  <ModeMark mode={mode} modes={modes} size="card" />
                  <span className="min-w-0 truncate">{mode.name}</span>
                </span>
                <span className="mt-[5px] block fs-11.5 leading-[1.4] text-ink-900/80 [text-wrap:pretty]">
                  {modeSentence(mode)}
                </span>
              </>
            )}
          </button>
        )
      })}
    </div>
  )
}
