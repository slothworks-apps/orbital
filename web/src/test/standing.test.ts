import { describe, expect, it } from 'vitest'
import { readStandingProposed, standingProposedText, withDefaults, type StandingAgent, type StandingDraft, type StandingState, type Wake } from '@orbital/shared/standing'
import { changedRows, draftRows, sinceWords, stateWords, wakesWords } from '../lib/standing'

// A Friday, 03:20 in the device's own time.
const NOW = new Date(2027, 0, 8, 3, 20).getTime()
const MINUTE = 60_000
const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7]

const draft = (over: Partial<StandingDraft> = {}) => withDefaults({ name: 'Feedback', mission: 'Read it.', cwd: '/r/app', claudeDirId: 1, ...over })
const agent = (state: StandingState, over: Partial<StandingAgent> = {}): StandingAgent => ({
  ...draft(), id: 'a', createdAt: 0, updatedAt: 0, openedAt: 0, notes: '', state, waiting: 0, since: { rounds: 0, results: 0 }, today: 0, ...over,
})
const asleep = (inMs: number | null): StandingState => ({ kind: 'asleep', nextAt: inMs === null ? null : NOW + inMs })
const words = (state: StandingState, over?: Partial<StandingAgent>) => stateWords(agent(state, over), NOW).words

describe('what an agent does now', () => {
  it('says how long it still sleeps, nearer in finer words', () => {
    expect(words(asleep(40 * MINUTE))).toBe('asleep, 40 min')
    expect(words(asleep(10_000))).toBe('asleep, 1 min')
    expect(words(asleep(5 * 60 * MINUTE))).toBe('asleep, 08:20')
    expect(words(asleep(3 * 24 * 60 * MINUTE))).toBe('asleep, Monday')
    expect(words(asleep(7 * 24 * 60 * MINUTE))).toBe('asleep, Jan 15')
    expect(words(asleep(null))).toBe('asleep')
    expect(words(asleep(-MINUTE))).toBe('about to start')
  })

  it('counts the round it is at today', () => {
    expect(words({ kind: 'working', roundId: 'r', since: NOW }, { today: 4 })).toBe('working · 4th today')
    expect(words({ kind: 'working', roundId: 'r', since: NOW }, { today: 1 })).toBe('working · 1st today')
    expect(words({ kind: 'working', roundId: 'r', since: NOW }, { today: 12 })).toBe('working · 12th today')
    expect(words({ kind: 'working', roundId: 'r', since: NOW }, { today: 22 })).toBe('working · 22nd today')
  })

  it('says what holds it', () => {
    expect(words({ kind: 'held', why: 'limit', until: new Date(2027, 0, 8, 4, 0).getTime() })).toBe('waits for the limit, 04:00')
    expect(words({ kind: 'held', why: 'limit', until: null })).toBe('waits for the limit')
    expect(words({ kind: 'held', why: 'folder', until: null })).toBe('its folder is not there')
    expect(words({ kind: 'held', why: 'profile', until: null })).toBe('its profile is gone')
    expect(words({ kind: 'paused' }, { waiting: 2 })).toBe('paused')
  })

  it('puts what waits for the user before its sleep, not before its work', () => {
    expect(words(asleep(40 * MINUTE), { waiting: 3 })).toBe('3 wait for you')
    expect(words({ kind: 'held', why: 'waiting', until: null }, { waiting: 1 })).toBe('1 waits for you')
    expect(words({ kind: 'working', roundId: 'r', since: NOW }, { waiting: 3, today: 2 })).toBe('working · 2nd today')
  })
})

describe('since the user looked', () => {
  const since = (rounds: number, results: number) => sinceWords(agent(asleep(null), { since: { rounds, results } }))
  it('counts rounds and results', () => {
    expect(since(12, 3)).toBe('12 rounds · 3 results')
    expect(since(1, 1)).toBe('1 round · 1 result')
    expect(since(5, 0)).toBe('5 rounds · nothing new')
    expect(since(0, 0)).toBe('nothing new')
  })
})

describe('when it wakes', () => {
  const at = (days: number[], ...times: string[]): Wake => ({ kind: 'at', days, times })
  it('reads as a person says it', () => {
    expect(wakesWords([{ kind: 'every', minutes: 15 }])).toBe('every 15 minutes')
    expect(wakesWords([{ kind: 'every', minutes: 60 }])).toBe('every hour')
    expect(wakesWords([{ kind: 'every', minutes: 90 }])).toBe('every 1 h 30 min')
    expect(wakesWords([{ kind: 'every', minutes: 180 }])).toBe('every 3 hours')
    expect(wakesWords([at(EVERY_DAY, '08:00')])).toBe('every day at 08:00')
    expect(wakesWords([at([1, 2, 3, 4, 5], '08:00', '14:00')])).toBe('weekdays at 08:00 and 14:00')
    expect(wakesWords([at([1, 4], '08:00')])).toBe('Monday and Thursday at 08:00')
    expect(wakesWords([{ kind: 'always' }])).toBe('all the time, one round after another')
    expect(wakesWords([{ kind: 'manual' }])).toBe('only when you run it')
    expect(wakesWords([{ kind: 'every', minutes: 60 }, at([7], '20:00')])).toBe('every hour; Sunday at 20:00')
  })
})

describe('what the card shows', () => {
  const names = { model: (id: string) => id.toUpperCase(), profile: () => 'Work' }
  it('unfolds what is not at its default, and always when and where', () => {
    const rows = draftRows(draft({ reserve: 40 }), names)
    expect(rows.filter((r) => r.shown).map((r) => r.key)).toEqual(['wakes', 'cwd', 'reserve'])
    expect(rows.find((r) => r.key === 'reserve')?.value).toBe('40 % of the limit')
    expect(rows.filter((r) => !r.shown).length).toBeGreaterThan(0)
  })

  it('of a change says only what changes, and what it was', () => {
    const was = draft({ hours: { from: '22:00', to: '07:00' } })
    const rows = changedRows(was, { ...was, hours: null, mission: 'Something else.' }, names)
    expect(rows.map((r) => [r.key, r.was, r.value])).toEqual([['mission', 'Read it.', 'Something else.'], ['hours', '22:00–07:00', 'always']])
  })
})

describe('the proposal a call made', () => {
  it('is read back from its result', () => {
    expect(readStandingProposed(standingProposedText('ab-1'))).toBe('ab-1')
    expect(readStandingProposed('It needs a folder to work in.')).toBeNull()
  })
})
