import { crewTree, type CrewMember, type CrewView } from '@orbital/shared/crew'
import { BODY_RADIUS } from './visuals'

/**
 * Where a crew's sessions stand while the map shows its inside (canvas
 * `Feature - Crew` 86a): the lead in the middle, its members round it, and
 * whoever a member started further out on the same side. Pure. The springs
 * move the sessions apart where their labels need more room.
 */

export interface CrewSpot {
  x: number
  y: number
  scale: number
}

/** 86a draws an ordinary planet at work 50px across: a canvas pixel in the map's units. */
const PX = (2 * BODY_RADIUS) / 50
const scaleOf = (radiusPx: number) => (radiusPx * PX) / BODY_RADIUS

/** The three sizes: the lead, its members, and those the members started. With many members the first two are smaller. */
const LEAD_PX = { few: 37, many: 33 }
const MEMBER_PX = { few: 22, many: 19 }
const DEEPER_PX = 15
const MANY = 8

/** From one level to the next: 86a's lines are about this long. */
const RING_PX = 240
/** Names are wide and flat, so a crew is wider than it is tall. */
const STRETCH_X = 1.25

/** The first member stands on top and the rest follow clockwise; a crew of two stands side by side. */
const FIRST_ANGLE = Math.PI / 2
const PAIR_ANGLE = Math.PI

type Tree<S> = Pick<CrewView<S>, 'leadId'> & { members: ReadonlyArray<Pick<CrewMember<S>, 'parentId' | 'session'>> }

/** The spots by session id, the lead's included. */
export function crewLayout<S extends { id: string }>(crew: Tree<S>): Map<string, CrewSpot> {
  const size = crew.members.length > MANY ? 'many' : 'few'
  const spots = new Map<string, CrewSpot>([[crew.leadId, { x: 0, y: 0, scale: scaleOf(LEAD_PX[size]) }]])
  const tree = crewTree(crew.members, crew.leadId)
  const known = new Set([crew.leadId, ...crew.members.map((m) => m.session.id)])
  const under = (id: string) => tree.filter((m) => (known.has(m.parentId) ? m.parentId : crew.leadId) === id)
  /** How many share the outer edge of its side: the room it gets. */
  const leaves = (id: string): number => under(id).reduce((n, m) => n + leaves(m.session.id), 0) || 1

  const place = (id: string, depth: number, from: number, width: number) => {
    const mine = under(id)
    const all = mine.reduce((n, m) => n + leaves(m.session.id), 0)
    let at = from
    for (const m of mine) {
      const share = (width * leaves(m.session.id)) / all
      const angle = at - share / 2
      spots.set(m.session.id, {
        x: Math.cos(angle) * depth * RING_PX * PX * STRETCH_X,
        y: Math.sin(angle) * depth * RING_PX * PX,
        scale: scaleOf(depth === 1 ? MEMBER_PX[size] : DEEPER_PX),
      })
      place(m.session.id, depth + 1, at, share)
      at -= share
    }
  }
  const first = under(crew.leadId)
  const half = first.length === 0 ? 0 : (Math.PI * leaves(first[0].session.id)) / leaves(crew.leadId)
  place(crew.leadId, 1, (first.length === 2 ? PAIR_ANGLE : FIRST_ANGLE) + half, 2 * Math.PI)
  return spots
}
