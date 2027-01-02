import { describe, expect, it } from 'vitest'
import { isFloorClick } from '../map/desk/floorClick'

describe('a click on the desk', () => {
  const floor = document.createElement('div')
  floor.setAttribute('data-desk-floor', '')
  const mat = document.createElement('div')
  const inside = document.createElement('span')
  mat.append(inside)
  floor.append(mat)

  it('closes what is open when it lands on the floor itself', () => {
    expect(isFloorClick(floor, floor)).toBe(true)
  })

  it('closes on a click on the floor layer, and not on a mat or a control on it', () => {
    const layer = document.createElement('div')
    layer.setAttribute('data-desk-floor', '')
    expect(isFloorClick(layer, floor)).toBe(true)
    expect(isFloorClick(inside, floor)).toBe(false)
    expect(isFloorClick(mat, floor)).toBe(false)
  })
})
