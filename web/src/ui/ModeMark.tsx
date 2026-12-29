import type { PermissionModeInfo } from '@orbital/shared/providers'
import { permissionMode } from '../lib/permissionModes'
import { swatch } from '../lib/palette'
import { modeShapeOf } from '../lib/providers'
import { ModeDot } from './ModeDot'

/** The one meaning every provider's modes share: red never asks (canvas 84c). */
const NEVER_ASKS_INK = permissionMode('bypassPermissions')!.dot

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
  size: 'card' | 'header'
}) {
  if (modeShapeOf(modes) === 'dot') {
    return (
      <ModeDot
        mode={mode.id}
        size={size === 'header' ? 8 : 7}
        fallback={mode.neverAsks ? NEVER_ASKS_INK : swatch('ink-500', 0.9)}
      />
    )
  }
  return <SandboxSquare mode={mode} size={size} />
}

/**
 * The square: what it holds is the sandbox. Without one its edge breaks and
 * turns red; with a reviewer in the user's place it has a satellite. A plan
 * mode, which changes nothing, is the edge alone; the canvas does not draw it.
 */
function SandboxSquare({ mode, size }: { mode: PermissionModeInfo; size: 'card' | 'header' }) {
  const header = size === 'header'
  return (
    <span
      aria-hidden
      data-mode={mode.id}
      className={[
        'relative box-border block flex-none rounded-[3px] border-current',
        header ? 'size-[13px] border-[1.5px]' : 'size-3 border-[1.4px]',
        mode.neverAsks ? 'border-dashed' : 'border-solid text-ink-500/90',
      ].join(' ')}
      style={mode.neverAsks ? { color: NEVER_ASKS_INK } : undefined}
    >
      {mode.family !== 'plan' && (
        <span className={`absolute block rounded-[1px] bg-current ${header ? 'inset-[3px]' : 'inset-[2.8px]'}`} />
      )}
      {mode.reviewed && (
        <span
          className={`absolute block rounded-full bg-current shadow-[0_0_0_1.5px_var(--color-space)] ${
            header ? '-right-[3.6px] -top-[3.6px] size-[5px]' : '-right-[3.3px] -top-[3.3px] size-[4.6px]'
          }`}
        />
      )}
    </span>
  )
}
