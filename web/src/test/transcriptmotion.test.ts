import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  approach,
  compensatePrepend,
  createScroller,
  USER_SCROLL_SETTLE_MS,
  enteringKeys,
  LET_GO_BELOW_PX,
  nextBottomIndicator,
  STICK_BELOW_PX,
  stuckAfterScroll,
} from '../panels/transcriptMotion'

describe('stuckAfterScroll', () => {
  /** A container with `below` pixels of content hidden under the viewport. */
  const hiding = (below: number) => ({ scrollTop: 900 - below, scrollHeight: 1000, clientHeight: 100 })
  const between = Math.round((LET_GO_BELOW_PX + STICK_BELOW_PX) / 2)

  it('stays stuck at the bottom', () => {
    expect(stuckAfterScroll(true, hiding(0))).toBe(true)
  })

  it('lets go once more than the upper threshold is hidden', () => {
    expect(stuckAfterScroll(true, hiding(LET_GO_BELOW_PX + 1))).toBe(false)
  })

  it('sticks again only under the lower threshold', () => {
    expect(stuckAfterScroll(false, hiding(STICK_BELOW_PX - 1))).toBe(true)
  })

  it('keeps whatever it was between the two, so the indicator cannot flicker', () => {
    expect(stuckAfterScroll(true, hiding(between))).toBe(true)
    expect(stuckAfterScroll(false, hiding(between))).toBe(false)
  })
})

describe('compensatePrepend', () => {
  it('grows scrollTop by exactly what was added above', () => {
    expect(compensatePrepend(1000, 1300, 400)).toBe(700)
  })

  it('leaves scrollTop alone when nothing grew', () => {
    expect(compensatePrepend(1000, 1000, 400)).toBe(400)
  })
})

describe('approach', () => {
  const HALF_LIFE = 100

  it('covers exactly half the remaining distance in one half-life', () => {
    expect(approach(0, 100, HALF_LIFE, HALF_LIFE)).toBeCloseTo(50, 6)
  })

  it('lands in the same place whatever the frame rate', () => {
    // The whole point of the exponential form: two 8ms steps (a 120fps
    // display) must leave the scroller exactly where one 16ms step (60fps)
    // does, or the animation runs at a speed that depends on the monitor.
    const fast = approach(approach(0, 500, 8, HALF_LIFE), 500, 8, HALF_LIFE)
    const slow = approach(0, 500, 16, HALF_LIFE)
    expect(fast).toBeCloseTo(slow, 6)

    // And across a longer stretch, where a naive per-frame lerp would have
    // drifted far apart by now.
    let stepped = 0
    for (let i = 0; i < 24; i += 1) stepped = approach(stepped, 500, 4, HALF_LIFE)
    expect(stepped).toBeCloseTo(approach(0, 500, 96, HALF_LIFE), 6)
  })

  it('snaps to the target once the remainder is below half a pixel', () => {
    // Exponential decay never actually arrives; without the snap the loop
    // would run forever, a rAF burning frames on sub-pixel deltas.
    expect(approach(99.8, 100, 1, HALF_LIFE)).toBe(100)
    expect(approach(100, 100, 16, HALF_LIFE)).toBe(100)
  })

  it('works the same way scrolling up as down', () => {
    expect(approach(100, 0, HALF_LIFE, HALF_LIFE)).toBeCloseTo(50, 6)
  })
})

describe('enteringKeys', () => {
  it('returns the run of keys appended at the end', () => {
    expect(enteringKeys(['a', 'b'], ['a', 'b', 'c', 'd'])).toEqual(['c', 'd'])
  })

  it('returns nothing for the first render of a session', () => {
    // `null` is "we have never rendered this session", distinct from "this
    // session rendered empty" — otherwise selecting a session would light up
    // its entire backlog at once.
    expect(enteringKeys(null, ['a', 'b', 'c'])).toEqual([])
  })

  it('animates the first message of a session that really was empty', () => {
    expect(enteringKeys([], ['a'])).toEqual(['a'])
  })

  it('ignores keys prepended by "load older"', () => {
    expect(enteringKeys(['c', 'd'], ['a', 'b', 'c', 'd'])).toEqual([])
  })

  it('animates only the appended end when a prepend and an append land together', () => {
    expect(enteringKeys(['c'], ['a', 'b', 'c', 'd'])).toEqual(['d'])
  })

  it('still animates the append that evicted the window\'s oldest item', () => {
    // At the window cap a new message at the bottom pushes the oldest one
    // out of the top. The appended key is new; the vanished one is not a
    // reason to skip it.
    expect(enteringKeys(['a', 'b', 'c'], ['b', 'c', 'd'])).toEqual(['d'])
  })

  it('returns nothing when the list did not change', () => {
    expect(enteringKeys(['a', 'b'], ['a', 'b'])).toEqual([])
  })

  it('returns nothing when the last key is unchanged but earlier ones are new', () => {
    // A re-keyed row in the middle is not an arrival at the bottom; only a
    // trailing run counts.
    expect(enteringKeys(['a', 'b'], ['a', 'x', 'b'])).toEqual([])
  })
})

describe('nextBottomIndicator', () => {
  it('shows the way back once the reader scrolls away', () => {
    expect(nextBottomIndicator('hidden', 'away')).toBe('above')
  })

  it('marks rows arriving while the reader is away', () => {
    expect(nextBottomIndicator('above', 'arrived')).toBe('new')
    expect(nextBottomIndicator('new', 'arrived')).toBe('new')
  })

  it('keeps what arrived while the reader scrolls around above the bottom', () => {
    expect(nextBottomIndicator('new', 'away')).toBe('new')
  })

  it('clears on reaching the bottom, and scrolling up again starts over', () => {
    expect(nextBottomIndicator('new', 'bottom')).toBe('hidden')
    expect(nextBottomIndicator(nextBottomIndicator('new', 'bottom'), 'away')).toBe('above')
  })

  it('clears on a switch', () => {
    expect(nextBottomIndicator('new', 'reset')).toBe('hidden')
    expect(nextBottomIndicator('above', 'reset')).toBe('hidden')
  })
})

describe('createScroller under the reader\'s finger', () => {
  // jsdom lays nothing out, so the container's metrics are set by hand: a
  // transcript three screens tall, read one screen above its bottom.
  function container() {
    const el = document.createElement('div')
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: 3000 })
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: 800 })
    Object.defineProperty(el, 'scrollTop', { configurable: true, writable: true, value: 2000 })
    return el
  }
  let now = 0
  afterEach(() => vi.restoreAllMocks())
  function clock() {
    now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
  }

  it('does not follow new content while a finger is on the transcript', () => {
    clock()
    const el = container()
    const scroller = createScroller(el)
    el.dispatchEvent(new Event('touchstart'))
    scroller.toBottom()
    expect(scroller.isAnimating()).toBe(false)
    expect(el.scrollTop).toBe(2000)
    scroller.destroy()
  })

  it('does not jump to far content either while the finger is down', () => {
    clock()
    const el = container()
    el.scrollTop = 0
    const scroller = createScroller(el)
    el.dispatchEvent(new Event('touchstart'))
    scroller.toBottom()
    expect(el.scrollTop).toBe(0)
    scroller.destroy()
  })

  it('leaves a fling\'s momentum alone until its scrolling settles', () => {
    clock()
    const el = container()
    const scroller = createScroller(el)
    el.dispatchEvent(new Event('touchstart'))
    el.dispatchEvent(new Event('touchend'))
    now += USER_SCROLL_SETTLE_MS - 1
    el.dispatchEvent(new Event('scroll'))
    now += USER_SCROLL_SETTLE_MS - 1
    scroller.toBottom()
    expect(scroller.isAnimating()).toBe(false)

    now += 2
    scroller.toBottom()
    expect(scroller.isAnimating()).toBe(true)
    scroller.destroy()
  })

  it('follows again once the reader let go and nothing moved', () => {
    clock()
    const el = container()
    const scroller = createScroller(el)
    el.dispatchEvent(new Event('touchstart'))
    el.dispatchEvent(new Event('touchend'))
    now += USER_SCROLL_SETTLE_MS
    scroller.toBottom()
    expect(scroller.isAnimating()).toBe(true)
    scroller.destroy()
  })

  it('still lands a session\'s first paint at the bottom', () => {
    clock()
    const el = container()
    const scroller = createScroller(el)
    el.dispatchEvent(new Event('touchstart'))
    scroller.toBottom({ instant: true })
    expect(el.scrollTop).toBe(2200)
    scroller.destroy()
  })
})
