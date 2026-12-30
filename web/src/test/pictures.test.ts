import { describe, expect, it } from 'vitest'
import { madeTogether, pictureSpanMs, picturesOf, type PictureCall } from '../lib/pictures'

const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString()

function call(key: string, start: number, end?: number, result: object = { images: [{ ref: key, w: 30, h: 20, bytes: 1 }] }): PictureCall {
  return {
    key,
    toolUse: { id: key, role: 'tool_use', action: { kind: 'image', path: `/work/${key}.png` }, toolInput: { prompt: ' Hills ' }, timestamp: at(start) },
    ...(end === undefined ? {} : { toolResult: { id: `${key}:result`, role: 'tool_result', timestamp: at(end), ...result } }),
  }
}

describe('picturesOf', () => {
  it('is being made only while its session can still finish it', () => {
    expect(picturesOf(call('a', 0), true)[0]).toMatchObject({ state: 'making', name: 'a.png', prompt: 'Hills', size: null })
    expect(picturesOf(call('a', 0), false)[0].state).toBe('stopped')
  })

  it('is one picture for each image of the result', () => {
    const images = [{ ref: 'x', w: 30, h: 20, bytes: 1 }, { ref: 'y', w: null, h: null, bytes: 1 }]
    const made = picturesOf(call('a', 0, 5, { images }), true)
    expect(made.map(({ key, state, size }) => [key, state, size])).toEqual([['a', 'done', { w: 30, h: 20 }], ['a:1', 'done', null]])
  })

  it('failed, with the reason if there is one, when no image came', () => {
    expect(picturesOf(call('a', 0, 5, { text: 'Refused.', isError: true }), true)[0]).toMatchObject({ state: 'failed', reason: 'Refused.' })
    expect(picturesOf(call('a', 0, 5, { text: '' }), true)[0]).toMatchObject({ state: 'failed', reason: null })
  })
})

describe('a provider that tells of the picture only once it is over', () => {
  const bare = (result: object): PictureCall => ({
    key: 'a', toolUse: { id: 'a', role: 'tool_use', action: { kind: 'image' } }, toolResult: { id: 'r', role: 'tool_result', ...result },
  })

  it('names it from the result', () => {
    const images = [{ ref: 'x', w: 30, h: 20, bytes: 1 }]
    expect(picturesOf(bare({ images, picture: { path: '/work/out/hills.png', prompt: 'Hills' } }), true)[0]).toMatchObject({ name: 'hills.png', prompt: 'Hills' })
  })

  it('does not take a sentence of Orbital for the reason it gave', () => {
    const failed = { isError: true, saidBy: 'orbital', text: 'The image was not made.' }
    expect(picturesOf(bare(failed), true)[0]).toMatchObject({ state: 'failed', reason: null, limit: null })
    expect(picturesOf(bare({ ...failed, picture: { limit: { resetsAt: null } } }), true)[0]).toMatchObject({ reason: null, limit: { resetsAt: null } })
  })
})

describe('madeTogether', () => {
  it('joins a call that began while an earlier one was still going', () => {
    expect(madeTogether([call('a', 0)], call('b', 9))).toBe(true)
    expect(madeTogether([call('a', 0, 10)], call('b', 9))).toBe(true)
    expect(madeTogether([call('a', 0, 10), call('b', 9, 30)], call('c', 20))).toBe(true)
  })

  it('leaves one that began after them alone, so a picture on screen is not redrawn', () => {
    expect(madeTogether([call('a', 0, 10)], call('b', 10))).toBe(false)
  })
})

describe('pictureSpanMs', () => {
  const all = (...calls: PictureCall[]) => calls.flatMap((c) => picturesOf(c, true))
  const now = Date.parse(at(50))

  it('runs from the first start to the last end, or to now while one is being made', () => {
    expect(pictureSpanMs(all(call('a', 5, 20), call('b', 6, 30)), now)).toBe(25_000)
    expect(pictureSpanMs(all(call('a', 5, 20), call('b', 6)), now)).toBe(45_000)
  })

  it('is unknown without times', () => {
    const [picture] = picturesOf({ key: 'a', toolUse: { id: 'a', role: 'tool_use' } }, true)
    expect(pictureSpanMs([picture], now)).toBeNull()
  })
})
