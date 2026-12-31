import { describe, expect, it } from 'vitest'
import { crewLayout } from '../map/crewLayout'

const member = (id: string, parentId = 'lead') => ({ parentId, session: { id } })
const crew = (...members: Array<ReturnType<typeof member>>) => crewLayout({ leadId: 'lead', members })
const angleOf = (s: { x: number; y: number }) => Math.atan2(s.y, s.x)

describe('crewLayout', () => {
  it('stands the lead in the middle, alone or not', () => {
    expect(crew().get('lead')).toMatchObject({ x: 0, y: 0 })
    expect(crew(member('a'), member('b')).get('lead')).toMatchObject({ x: 0, y: 0 })
  })

  it('stands two members side by side', () => {
    const spots = crew(member('a'), member('b'))
    expect(spots.get('a')!.x).toBeCloseTo(-spots.get('b')!.x)
    expect(spots.get('a')!.y).toBeCloseTo(0)
  })

  it('stands whoever a member started further out, on its side', () => {
    const spots = crew(member('a'), member('b'), member('c'), member('a1', 'a'), member('b1', 'b'), member('b2', 'b'))
    const far = (id: string) => Math.hypot(spots.get(id)!.x, spots.get(id)!.y)
    expect(far('b1')).toBeGreaterThan(far('b'))
    const between = [angleOf(spots.get('b1')!), angleOf(spots.get('b2')!)].sort((a, b) => a - b)
    expect(angleOf(spots.get('b')!)).toBeGreaterThan(between[0])
    expect(angleOf(spots.get('b')!)).toBeLessThan(between[1])
  })

  it('gives every member of a large crew a spot of its own', () => {
    const spots = [...crew(...Array.from({ length: 12 }, (_, i) => member(`m${i}`))).values()]
    expect(new Set(spots.map((s) => `${s.x.toFixed(3)}:${s.y.toFixed(3)}`)).size).toBe(13)
  })

  it('hangs a member whose parent is gone on the lead', () => {
    expect(crew(member('a', 'gone')).has('a')).toBe(true)
  })
})
