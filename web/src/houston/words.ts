/**
 * What Houston says about steps, in the canvas's words (`Feature - Houston`
 * 88d–88g). Radio chatter (Settings → Houston) changes only its own lines:
 * what failed, why, and what a click is about to do stay plain beside them.
 */
import type { HoustonStep, HoustonTarget } from '@orbital/shared/houston'
import type { HoustonProblem } from './api'
import { clockTime } from '../lib/appUpdate'
import { homePath } from '../lib/format'

/** A run of a line; `strong` is a name in it. */
export type Piece = string | { strong: string }

export type Names = {
  tag(id: number): string
  model(value: string): string
  /** The session's title as it is now; null when it is not in the list. */
  title(id: string): string | null
  /** The folder of the session a step of this command starts. */
  startedIn(stepId: string): string | null
  /** The name of the tag a step of this command creates. */
  tagMade(stepId: string): string | null
}

/** The tag a step puts on: a listed one, or the one an earlier step makes. */
export function tagName(step: HoustonStep, names: Names): string | null {
  if (step.tagFrom !== undefined) return names.tagMade(step.tagFrom)
  return (step.op === 'tag_session' || step.op === 'start_session') && step.tagId !== null ? names.tag(step.tagId) : null
}

const strong = (text: string): Piece => ({ strong: text })
export const folderName = (cwd: string) => cwd.replace(/\/+$/, '').split('/').pop() || homePath(cwd)

export const plainText = (pieces: readonly Piece[]) => pieces.map((p) => (typeof p === 'string' ? p : p.strong)).join('')

export function sessionName(target: HoustonTarget, names: Names): string {
  if ('startedBy' in target) {
    const folder = names.startedIn(target.startedBy)
    return folder ? `the new session in ${folder}` : 'the new session'
  }
  return names.title(target.id) || target.title || `the session in ${folderName(target.cwd)}`
}

/** A step as a row of a list says it (88e). */
export function stepLine(step: HoustonStep, names: Names): Piece[] {
  const session = 'session' in step ? strong(sessionName(step.session, names)) : ''
  switch (step.op) {
    case 'start_session':
      return ['Start a session in ', strong(folderName(step.cwd)), ...(step.machine ? [` on ${step.machine.name}`] : [])]
    case 'open_session':
      return ['Open ', session]
    case 'open_view':
      return [`Open ${VIEWS[step.view]}`]
    case 'send_message':
      return ['Tell ', session]
    case 'rename_session':
      return ['Rename ', session, ' to ', strong(step.title)]
    case 'pin_session':
      return [step.pinned ? 'Pin ' : 'Unpin ', session]
    case 'set_model':
      return ['Switch ', session, ` to ${names.model(step.model)}`]
    case 'tag_session':
      return tagName(step, names) === null ? ['Take the tag off ', session] : ['Tag ', session, ` ${tagName(step, names)}`]
    case 'attach_harness':
      return ['Put ', session, ' on the harness ', strong(step.harness.name)]
    case 'interrupt_session':
      return ['Stop what ', session, ' is doing']
    case 'end_session':
      return ['End ', session]
    case 'create_tag':
      return ['Create the tag ', strong(step.name)]
    case 'delete_tag':
      return ['Delete the tag ', strong(step.name)]
  }
}

const VIEWS = { map: 'the map', stats: 'Stats', limits: 'Limits', settings: 'Settings', errors: 'the error log' } as const

/** The quiet line under a row: what the step says or sends. */
export function stepNote(step: HoustonStep, names: Names): string | null {
  if (step.op === 'send_message') return `“${step.text}”`
  if (step.op !== 'start_session') return null
  const parts = [
    step.model ? names.model(step.model) : null,
    tagName(step, names),
    step.harness?.name ?? null,
    step.prompt ? `“${step.prompt}”` : null,
  ].filter((part) => part !== null)
  return parts.length > 0 ? parts.join(' · ') : null
}

/** What was done, for a command of one step (88d). */
export function doneLine(step: HoustonStep, names: Names, radio = false): Piece[] {
  const plain = donePlain(step, names)
  return radio ? [RADIO_DONE[step.op] ?? 'Roger. ', ...plain] : plain
}

const RADIO_DONE: Partial<Record<HoustonStep['op'], string>> = {
  start_session: 'Roger, session is go. ',
  send_message: 'Copy, relayed. ',
  end_session: 'Splashdown. ',
  interrupt_session: 'Holding. ',
}

function donePlain(step: HoustonStep, names: Names): Piece[] {
  const session = 'session' in step ? strong(sessionName(step.session, names)) : ''
  switch (step.op) {
    case 'start_session':
      return [
        'Session started in ', strong(folderName(step.cwd)),
        ...(step.machine ? [` on ${step.machine.name}`] : []),
        ...(tagName(step, names) !== null ? [`, tagged ${tagName(step, names)}`] : []),
        '.',
      ]
    case 'open_session':
      return [session, ' is open.']
    case 'open_view':
      return [`${capital(VIEWS[step.view])} is open.`]
    case 'send_message':
      return ['Message sent to ', session, '.']
    case 'rename_session':
      return ['Renamed to ', strong(step.title), '.']
    case 'pin_session':
      return [session, step.pinned ? ' pinned.' : ' unpinned.']
    case 'set_model':
      return [session, ` runs on ${names.model(step.model)}.`]
    case 'tag_session':
      return tagName(step, names) === null ? [session, ' has no tag now.'] : [session, ` tagged ${tagName(step, names)}.`]
    case 'attach_harness':
      return [session, ' is on the harness ', strong(step.harness.name), '.']
    case 'interrupt_session':
      return [session, ' stopped.']
    case 'end_session':
      return [session, ' ended.']
    case 'create_tag':
      return ['Tag ', strong(step.name), ' created.']
    case 'delete_tag':
      return ['Tag ', strong(step.name), ' deleted.']
  }
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** A single failed step's title (88f); in a list the step is named by its number. */
export function failedTitle(step: HoustonStep, number: number | null): string {
  if (number !== null) return `Step ${number} didn’t work`
  switch (step.op) {
    case 'start_session':
      return 'The session didn’t start'
    case 'send_message':
      return 'The message wasn’t sent'
    case 'end_session':
      return 'The session didn’t end'
    case 'delete_tag':
      return 'The tag wasn’t deleted'
    case 'create_tag':
      return 'The tag wasn’t created'
    default:
      return 'That didn’t work'
  }
}

export const RADIO_FAILED = 'Orbital, we have a problem.'

/** `Steps 1 and 2 stay done`, `Steps 1, 2 and 4 follow`. */
export function stepsWord(numbers: readonly number[], one: string, many: string): string {
  const last = numbers.at(-1)
  if (last === undefined) return ''
  if (numbers.length === 1) return `Step ${last} ${one}`
  return `Steps ${numbers.slice(0, -1).join(', ')} and ${last} ${many}`
}

/** Why there is no proposal (88f 11). `radio` adds a line, never replaces one. */
export function problemWords(problem: HoustonProblem, host: string, radio = false): { title: string; text: string } {
  const kept = 'Nothing was done, and your text stays here.'
  const words = (() => {
    switch (problem.error) {
      case 'limit':
        return {
          title: problem.until ? `Claude’s limit is used up until ${clock(problem.until)}` : 'Claude’s limit is used up',
          text: `Houston needs Claude to understand a command. ${kept}`,
        }
      case 'signed_out':
        return { title: 'Nobody is signed in to Claude', text: `Houston needs Claude to understand a command. Log in under Settings → Profiles. ${kept}` }
      case 'unreachable':
        return { title: `${host} can’t be reached`, text: `It may be asleep or offline. ${kept}` }
      case 'timeout':
        return { title: 'No answer in time', text: kept }
      case 'too_long':
        return { title: 'That is too long for one command', text: 'Say it in parts. Your text stays here.' }
      case 'off':
        return { title: 'Houston is switched off', text: `Turn it on in Settings → Labs. ${kept}` }
      case 'failed':
        return { title: 'Houston couldn’t make sense of it', text: `Try again, or say it another way. ${kept}` }
    }
  })()
  return radio ? { ...words, text: `Comms are down. ${words.text}` } : words
}

function clock(at: number): string {
  const time = clockTime(at)
  const day = new Date(at)
  return day.toDateString() === new Date().toDateString() ? time : `${day.toLocaleDateString('en-GB', { weekday: 'long' })} ${time}`
}
