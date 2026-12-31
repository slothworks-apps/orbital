import type { PermissionModeInfo } from '@orbital/shared/providers'
import { permissionMode } from '../lib/permissionModes'
import { swatch } from '../lib/palette'
import { modeShapeOf } from '../lib/providers'
import { ModeDot } from './ModeDot'

/** The one meaning every provider's modes share: red never asks (canvas 84c). */
export const NEVER_ASKS_INK = permissionMode('bypassPermissions')!.dot

/**
 * A mode's mark in its provider's family (canvas 84c "Two families of
 * modes"): a round dot where each action is asked about, a square, the
 * sandbox, where that decides. Decorative like `ModeDot`: the mode's name is
 * always beside it or in its label.
 */
export function ModeMark({
  mode,
  modes,
  size,
}: {
  mode: PermissionModeInfo
  /** The provider's whole list, which decides the family. */
  modes: readonly PermissionModeInfo[]
  /** `touch`: the phone's cards (canvas 84g). */
  size: 'card' | 'header' | 'touch'
}) {
  if (modeShapeOf(modes) === 'dot') {
    return (
      <ModeDot
        mode={mode.id}
        size={size === 'card' ? 7 : 8}
        fallback={mode.neverAsks ? NEVER_ASKS_INK : swatch('ink-500', 0.9)}
      />
    )
  }
  return <SandboxSquare mode={mode} size={size} />
}

const SQUARE = {
  card: { edge: 'size-3 border-[1.4px]', fill: 'inset-[2.8px]', satellite: '-right-[3.3px] -top-[3.3px] size-[4.6px]' },
  header: { edge: 'size-[13px] border-[1.5px]', fill: 'inset-[3px]', satellite: '-right-[3.6px] -top-[3.6px] size-[5px]' },
  touch: { edge: 'size-3.5 border-[1.6px]', fill: 'inset-[3.2px]', satellite: '-right-[3.9px] -top-[3.9px] size-[5.4px]' },
} as const

/**
 * The square: what it holds is the sandbox. Without one its edge breaks and
 * turns red; with a reviewer in the user's place it has a satellite. A plan
 * mode, which changes nothing, is the edge alone; the canvas does not draw it.
 */
function SandboxSquare({ mode, size }: { mode: PermissionModeInfo; size: keyof typeof SQUARE }) {
  const look = SQUARE[size]
  return (
    <span
      aria-hidden
      data-mode={mode.id}
      className={[
        'relative box-border block flex-none rounded-[3px] border-current',
        look.edge,
        mode.neverAsks ? 'border-dashed' : 'border-solid text-ink-500/90',
      ].join(' ')}
      style={mode.neverAsks ? { color: NEVER_ASKS_INK } : undefined}
    >
      {mode.family !== 'plan' && (
        <span className={`absolute block rounded-[1px] bg-current ${look.fill}`} />
      )}
      {mode.reviewed && (
        <span
          className={`absolute block rounded-full bg-current shadow-[0_0_0_1.5px_var(--color-space)] ${look.satellite}`}
        />
      )}
    </span>
  )
}
