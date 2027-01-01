import type { PlacedBody } from '../map/ownPlaces'

/** The least empty room between what two bodies draw (`bodyParts`), world units; negative where they overlap. */
export function roomBetween(a: PlacedBody, b: PlacedBody): number {
  let room = Infinity
  for (const p of a.parts) {
    for (const q of b.parts) {
      room = Math.min(
        room,
        Math.max(
          b.x + q.left - (a.x + p.right),
          a.x + p.left - (b.x + q.right),
          b.y + q.bottom - (a.y + p.top),
          a.y + p.bottom - (b.y + q.top),
        ),
      )
    }
  }
  return room
}
