/** What the app says about standing agents (spec 2027-01-02-standing-agents-design § Where the user sees it). */

import { STANDING_DEFAULTS, STANDING_ENABLED_KEY, type StandingAgent, type StandingDraft, type Wake } from '@orbital/shared/standing'
import { shortenPath } from './format'

export const standingEnabled = (settings: Record<string, string>): boolean => settings[STANDING_ENABLED_KEY] === 'true'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
export const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

const clock = (at: number): string => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
const count = (n: number, one: string, more: string): string => `${n} ${n === 1 ? one : more}`
const listed = (parts: readonly string[]): string => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`)

function ordinal(n: number): string {
  const tens = n % 100
  const end = tens > 10 && tens < 14 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th')
  return `${n}${end}`
}

/** When something comes, nearer in finer words: `40 min`, `04:00`, `Monday`, `Jan 15`. */
function whenWords(at: number, now: number): string {
  const wait = at - now
  if (wait < HOUR) return `${Math.max(1, Math.round(wait / MINUTE))} min`
  if (wait < DAY) return clock(at)
  // A week away is the same day by name as today.
  return wait < 6.5 * DAY
    ? new Date(at).toLocaleDateString('en-US', { weekday: 'long' })
    : new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

export interface StateWords { mark: 'asleep' | 'working' | 'held' | 'paused'; words: string }

/** What an agent does now, in a few words. */
export function stateWords(agent: StandingAgent, now: number): StateWords {
  const { state } = agent
  if (state.kind === 'working') return { mark: 'working', words: `working · ${ordinal(Math.max(1, agent.today))} today` }
  if (state.kind === 'paused') return { mark: 'paused', words: 'paused' }
  if (state.kind === 'held' && state.why === 'folder') return { mark: 'held', words: 'its folder is not there' }
  if (state.kind === 'held' && state.why === 'profile') return { mark: 'held', words: 'its profile is gone' }
  if (state.kind === 'held' && state.why === 'limit') return { mark: 'held', words: `waits for the limit${state.until === null ? '' : `, ${clock(state.until)}`}` }
  const mark = state.kind === 'held' ? 'held' : 'asleep'
  if (agent.waiting > 0) return { mark, words: count(agent.waiting, 'waits for you', 'wait for you') }
  if (state.kind === 'held' || state.nextAt === null) return { mark, words: 'asleep' }
  return { mark, words: state.nextAt <= now ? 'about to start' : `asleep, ${whenWords(state.nextAt, now)}` }
}

/** What is new since the user last opened it. */
export function sinceWords({ since }: Pick<StandingAgent, 'since'>): string {
  if (since.rounds === 0 && since.results === 0) return 'nothing new'
  return `${count(since.rounds, 'round', 'rounds')} · ${since.results === 0 ? 'nothing new' : count(since.results, 'result', 'results')}`
}

function minutesWords(minutes: number): string {
  if (minutes < 60) return `${minutes} minutes`
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60]
  if (rest > 0) return `${hours} h ${rest} min`
  return hours === 1 ? 'hour' : `${hours} hours`
}

function daysWords(days: readonly number[]): string {
  const sorted = [...new Set(days)].sort()
  const key = sorted.join('')
  if (key === '1234567') return 'every day'
  if (key === '12345') return 'weekdays'
  if (key === '67') return 'weekends'
  return listed(sorted.map((day) => DAYS[day - 1]))
}

function wakeWords(wake: Wake): string {
  switch (wake.kind) {
    case 'every': return `every ${minutesWords(wake.minutes)}`
    case 'at': return `${daysWords(wake.days)} at ${listed([...wake.times].sort())}`
    case 'always': return 'all the time, one round after another'
    case 'manual': return 'only when you run it'
  }
}

export const wakesWords = (wakes: readonly Wake[]): string => wakes.map(wakeWords).join('; ')

export interface DraftNames { model: (id: string) => string; profile: (id: number) => string }
export interface DraftRow {
  key: keyof StandingDraft
  label: string
  value: string
  /** Not at its default, or what nobody should have to unfold: when it works, and where. */
  shown: boolean
}

const PARTS: { key: keyof StandingDraft; label: string; says: (draft: StandingDraft, names: DraftNames) => string; always?: true }[] = [
  { key: 'wakes', label: 'Wakes', says: (d) => wakesWords(d.wakes), always: true },
  { key: 'hours', label: 'Only between', says: (d) => (d.hours ? `${d.hours.from}–${d.hours.to}` : 'always') },
  { key: 'cwd', label: 'Works in', says: (d) => shortenPath(d.cwd), always: true },
  { key: 'may', label: 'May use', says: (d) => (d.may.length === 0 ? 'no connected service' : d.may.map(toolWords).join(', ')) },
  { key: 'reserve', label: 'Leaves you', says: (d) => `${d.reserve} % of the limit` },
  { key: 'mostWaiting', label: 'Stops at', says: (d) => `${count(d.mostWaiting, 'result', 'results')} waiting for you` },
  { key: 'roundMinutes', label: 'A round takes', says: (d) => `at most ${d.roundMinutes === 60 ? 'an hour' : minutesWords(d.roundMinutes)}` },
  { key: 'notify', label: 'Tells you', says: (d) => (d.notify ? 'about each result' : 'nothing, you look yourself') },
  { key: 'model', label: 'Model', says: (d, names) => (d.model === null ? 'the default one' : names.model(d.model)) },
  { key: 'claudeDirId', label: 'Profile', says: (d, names) => names.profile(d.claudeDirId) },
]

/** `mcp__feedback__list_items` as a person reads it. */
function toolWords(name: string): string {
  const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(name) ?? []
  return server ? `${server}: ${tool.replaceAll('_', ' ')}` : name
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** Everything of a draft but its name and mission, which the card writes out. */
export function draftRows(draft: StandingDraft, names: DraftNames): DraftRow[] {
  const defaults: Partial<StandingDraft> = STANDING_DEFAULTS
  return PARTS.map(({ key, label, says, always }) => ({
    key, label, value: says(draft, names), shown: always === true || (key in defaults && !same(draft[key], defaults[key])),
  }))
}

export interface ChangedRow { key: keyof StandingDraft; label: string; was: string; value: string }

/** What a change would change, as it was and as it would be. */
export function changedRows(was: StandingDraft, draft: StandingDraft, names: DraftNames): ChangedRow[] {
  const texts: typeof PARTS = [{ key: 'name', label: 'Name', says: (d) => d.name }, { key: 'mission', label: 'Mission', says: (d) => d.mission }]
  return [...texts, ...PARTS]
    .filter(({ key }) => !same(was[key], draft[key]))
    .map(({ key, label, says }) => ({ key, label, was: says(was, names), value: says(draft, names) }))
}
