import { CROSS_TAG_EXTRA, NEIGHBOUR_AIR_PX, OUTLINE_ZOOM, type Extent } from '../map/simulation'

/**
 * How close two bodies' centres may come when `b` lies in direction
 * (`ux`, `uy`) from `a`: where that ray leaves `a`'s box grown by `b`'s and
 * the air the layout keeps between them.
 */
export function minDistance(a: Extent, b: Extent, ux: number, uy: number, sameTag: boolean): number {
  const gap = NEIGHBOUR_AIR_PX / OUTLINE_ZOOM + (sameTag ? 0 : CROSS_TAG_EXTRA)
  const x = ux > 0 ? (a.right - b.left + gap) / ux : ux < 0 ? (a.left - b.right - gap) / ux : Infinity
  const y = uy > 0 ? (a.top - b.bottom + gap) / uy : uy < 0 ? (a.bottom - b.top - gap) / uy : Infinity
  return Math.min(x, y)
}
