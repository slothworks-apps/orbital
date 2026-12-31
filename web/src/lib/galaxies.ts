/**
 * What the groups of sessions are, read off the sessions themselves (spec
 * 2026-12-29-galaxy-design). Pure: every surface that shows a group — the
 * map's body, the Desk's stack, the sidebar's row, the bar inside — asks
 * here, so none can disagree on who is in it or what it says.
 *
 * A group is what its sessions that have not ended make of it. An ended one
 * still names it (an Undo puts it back) and is not in it.
 */

import { GALAXIES_ENABLED_KEY, GALAXY_MIN_SESSIONS, GROUP_SPAWNED_KEY } from '@orbital/shared/galaxies'
import { leadsCrew } from './crew'
import { sessionStateKey } from './types'
import type { ApiSession, SessionStateKey } from './types'

export { GALAXIES_ENABLED_KEY, GROUP_SPAWNED_KEY }

export interface SessionGroup {
  id: string
  name: string
  /** Its sessions that have not ended, by id: an order no message changes. */
  sessions: ApiSession[]
}

export const galaxiesEnabled = (settings: Record<string, string>): boolean => settings[GALAXIES_ENABLED_KEY] === 'true'

/** On unless turned off. */
export const groupsSpawned = (settings: Record<string, string>): boolean => settings[GROUP_SPAWNED_KEY] !== 'false'

/** A session that can be put in a group: this device's own, not over. Groups do not span devices. */
export const canGroup = (session: ApiSession): boolean => !session.machine && session.status !== 'ended'

/** The groups shown, by id. Empty while the feature is off. */
export function groupsOf(
  sessions: Record<string, ApiSession>,
  settings: Record<string, string>,
): Map<string, SessionGroup> {
  const groups = new Map<string, SessionGroup>()
  if (!galaxiesEnabled(settings)) return groups
  for (const session of Object.values(sessions)) {
    if (!session.galaxy || !canGroup(session)) continue
    const group = groups.get(session.galaxy.id)
    if (group) group.sessions.push(session)
    else groups.set(session.galaxy.id, { ...session.galaxy, sessions: [session] })
  }
  for (const [id, group] of groups) {
    if (group.sessions.length < GALAXY_MIN_SESSIONS) groups.delete(id)
    else group.sessions.sort((a, b) => (a.id < b.id ? -1 : 1))
  }
  return groups
}

/** The four things a group's session can be, of the many words a session has. */
export type GroupWord = 'needs_input' | 'working' | 'done' | 'idle'

const WORD_OF: Record<SessionStateKey, GroupWord> = {
  needs_input: 'needs_input',
  // A launch that failed waits for the user as a question does.
  not_started: 'needs_input',
  working: 'working',
  waiting: 'working',
  setting_up: 'working',
  done: 'done',
  // A turn cut short is over, with something to read.
  interrupted: 'done',
  idle: 'idle',
  ended: 'idle',
}

/** Most urgent first: the order the summary is read in and the state is picked by. */
const WORDS: readonly GroupWord[] = ['needs_input', 'working', 'done', 'idle']

export interface GroupState {
  counts: Record<GroupWord, number>
  /** The one word for the whole group, where there is room for one: the Desk's pill, the sidebar's row. */
  word: GroupWord
  /** Something in it runs: the ring of ticks around its body (85b). */
  running: boolean
  /** What the body's pill says, beside the ring: one waits, or else there is a new result. Null for neither. */
  pill: 'needs_input' | 'done' | null
}

export function groupState(sessions: readonly ApiSession[]): GroupState {
  const counts: Record<GroupWord, number> = { needs_input: 0, working: 0, done: 0, idle: 0 }
  for (const session of sessions) counts[WORD_OF[sessionStateKey(session)]] += 1
  return {
    counts,
    word: WORDS.find((word) => counts[word] > 0) ?? 'idle',
    running: counts.working > 0,
    pill: counts.needs_input > 0 ? 'needs_input' : counts.done > 0 ? 'done' : null,
  }
}

const SAID: Record<GroupWord, (n: number) => string> = {
  needs_input: (n) => (n === 1 ? '1 needs input' : `${n} need input`),
  working: (n) => `${n} working`,
  done: (n) => `${n} done`,
  idle: (n) => `${n} idle`,
}

/** `1 needs input`, `2 working`, `1 done`: what the sessions do, most urgent first (the bar inside, 85a). */
export function groupParts(state: GroupState): Array<{ word: GroupWord; text: string }> {
  return WORDS.filter((word) => state.counts[word] > 0).map((word) => ({ word, text: SAID[word](state.counts[word]) }))
}

/**
 * What hovering a group says (85a, 85b): how many sessions and the two
 * things worth knowing, `5 sessions · 1 needs input · 2 working`. With
 * neither, the state they share: `2 sessions · done`. `waitsSaid`: a pill beside
 * it already says that one waits (the Desk's stack, 85g).
 */
export function groupHoverLine(sessions: readonly ApiSession[], waitsSaid = false): string {
  const state = groupState(sessions)
  const said = groupParts(state).filter(({ word }) => word === 'needs_input' || word === 'working').map((p) => p.text)
  if (waitsSaid && state.counts.needs_input > 0) said.shift()
  else if (said.length === 0) said.push(state.counts.idle > 0 && state.counts.done > 0 ? SAID.done(state.counts.done) : state.word)
  return [heads(sessions), ...said].join(' · ')
}

/** `5 sessions`, `2 sessions and a crew`: a crew is one of a group, and is named as one (`Feature - Crew` 86e). */
function heads(sessions: readonly ApiSession[]): string {
  const crews = sessions.filter(leadsCrew).length
  const plain = sessions.length - crews
  return [
    plain > 0 || crews === 0 ? `${plain} ${plain === 1 ? 'session' : 'sessions'}` : null,
    crews > 0 ? (crews === 1 ? 'a crew' : `${crews} crews`) : null,
  ].filter(Boolean).join(' and ')
}

/** The tag most of the sessions wear first; on a tie the one met first. Null when none has a tag. */
export function majorityTag(sessions: readonly ApiSession[], tagOf: (session: ApiSession) => number | null): number | null {
  const votes = new Map<number, number>()
  for (const session of sessions) {
    const tag = tagOf(session)
    if (tag !== null) votes.set(tag, (votes.get(tag) ?? 0) + 1)
  }
  let best: number | null = null
  for (const [tag, n] of votes) if (best === null || n > votes.get(best)!) best = tag
  return best
}

const NUMBERS = ['none', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']
/** A count as a sentence says it. */
export const numberWord = (n: number): string => NUMBERS[n] ?? String(n)
export const capital = (text: string): string => text[0].toUpperCase() + text.slice(1)

/**
 * What End group asks (85j): what is under way, and what Undo gives back.
 * Sessions held in a terminal are not Orbital's to end, and it says so.
 */
export function endGroupQuestion(sessions: readonly ApiSession[]): string {
  const terminal = sessions.filter((s) => s.source === 'terminal').length
  const ending = sessions.filter((s) => s.source !== 'terminal')
  if (ending.length === 0) return 'All of its sessions run in a terminal, and Orbital leaves those alone.'
  const { working, needs_input: waiting } = groupState(ending).counts
  const all = ending.length === 1 ? 'it' : ending.length === 2 ? 'both' : `all ${numberWord(ending.length)}`
  const its = `its ${numberWord(ending.length)} session${ending.length === 1 ? '' : 's'}`
  const works = (n: number) => `${n === 1 ? 'is' : 'are'} working`
  const waits = (n: number) => `${n === 1 ? 'waits' : 'wait'} for you`
  const whole = ending.length === 2 ? 'Both of its sessions' : `All ${numberWord(ending.length)} of its sessions`
  const now =
    ending.length === 1
      ? `Its one session ${working > 0 ? works(1) : waiting > 0 ? waits(1) : 'is not working'}.`
    : working === ending.length
      ? `${whole} are working.`
    : waiting === ending.length
      ? `${whole} wait for you.`
    : working > 0
      ? `${capital(numberWord(working))} of ${its} ${works(working)}${waiting > 0 ? ` and ${numberWord(waiting)} ${waits(waiting)}` : ''}.`
      : waiting > 0
        ? `${capital(numberWord(waiting))} of ${its} ${waits(waiting)}.`
        : `None of ${its} is working.`
  const undo = `Undo brings ${all} back${working > 0 ? ', but not the step that was cut off' : ''}.`
  const kept =
    terminal === 0
      ? ''
      : ` ${terminal === 1 ? 'One more runs' : `${capital(numberWord(terminal))} more run`} in a terminal and ${terminal === 1 ? 'is' : 'are'} left alone.`
  return `${now} ${undo}${kept}`
}

/** A list row of the sidebar: a session, or a group with those of its sessions the list holds. */
export type GroupedRow = { kind: 'session'; session: ApiSession } | { kind: 'group'; group: SessionGroup; sessions: ApiSession[] }

/** Folds a list into rows: a group stands where the first of its sessions stood (85f). */
export function groupedRows(list: readonly ApiSession[], groups: ReadonlyMap<string, SessionGroup>): GroupedRow[] {
  const rows: GroupedRow[] = []
  const at = new Map<string, Extract<GroupedRow, { kind: 'group' }>>()
  for (const session of list) {
    const group = session.galaxy && canGroup(session) ? groups.get(session.galaxy.id) : undefined
    if (!group) {
      rows.push({ kind: 'session', session })
      continue
    }
    const row = at.get(group.id)
    if (row) row.sessions.push(session)
    else {
      const made = { kind: 'group' as const, group, sessions: [session] }
      at.set(group.id, made)
      rows.push(made)
    }
  }
  return rows
}
