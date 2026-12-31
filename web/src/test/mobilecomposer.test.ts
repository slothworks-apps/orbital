import { describe, expect, it } from 'vitest'
import { composerPlaceholderFor } from '../lib/decisionCard'
import type { PendingDecision, QuestionSpec } from '../lib/types'
import {
  UNNAMED_MAC, composerPlaceholder, desktopCommandLine, footerMode, humanizeError, isDesktopCommand, phoneError, viewWaitingHint,
} from '../mobile/composer'

describe('footerMode', () => {
  it('is the asleep line while the Mac is offline, whatever the session', () => {
    expect(footerMode({ offline: true, macName: 'Studio', readOnly: false })).toEqual({ kind: 'asleep', macName: 'Studio' })
    expect(footerMode({ offline: true, macName: 'Studio', readOnly: true })).toEqual({ kind: 'asleep', macName: 'Studio' })
  })

  it("names the Mac 'Your Mac' when its name is unknown", () => {
    expect(footerMode({ offline: true, macName: null, readOnly: false })).toEqual({ kind: 'asleep', macName: 'Your Mac' })
  })

  it('is the terminal line for a terminal session on a live Mac', () => {
    expect(footerMode({ offline: false, macName: 'Studio', readOnly: true })).toEqual({ kind: 'terminal' })
  })

  it('is the composer for an Orbital session on a live Mac', () => {
    expect(footerMode({ offline: false, macName: null, readOnly: false })).toEqual({ kind: 'composer' })
  })
})

const option = (label: string) => ({ label, description: '' })
const q = (header: string): QuestionSpec => ({
  question: `Which ${header}?`,
  header,
  options: [option('A'), option('B')],
  multiSelect: false,
})
const question = (...questions: QuestionSpec[]): PendingDecision => ({
  id: 'd1',
  kind: 'question',
  input: { questions },
  createdAt: 0,
})
const verdict = (kind: 'permission' | 'plan'): PendingDecision => ({ id: 'd2', kind, input: {}, createdAt: 0 })

const waitingView = (title: string): PendingDecision => ({
  id: 'v1',
  kind: 'view',
  input: { viewId: 'v1', title },
  createdAt: 0,
  toolName: 'mcp__orbital__show_view',
  title,
})

describe('a waiting view (69e)', () => {
  it('takes words as its answer', () => {
    expect(composerPlaceholder({ pending: waitingView('Release latency'), target: null, ended: false }).answering).toBe(true)
  })

  it('names the view beside Send, and nothing else does', () => {
    expect(viewWaitingHint(waitingView('Release latency'))).toContain('Release latency')
    expect(viewWaitingHint(waitingView('  '))).not.toBeNull()
    expect(viewWaitingHint(verdict('permission'))).toBeNull()
    expect(viewWaitingHint(undefined)).toBeNull()
  })
})

describe('composerPlaceholder', () => {
  it('names the open question and answers it', () => {
    const pending = question(q('Scope'), q('Tests'))
    expect(
      composerPlaceholder({ pending, target: { kind: 'question', question: q('Tests'), changing: false }, ended: false }),
    ).toEqual({ text: 'Answer Tests, or pick an option above…', answering: true })
  })

  it('says a reopened question is being changed (canvas 9i B)', () => {
    const pending = question(q('Scope'), q('Tests'))
    expect(
      composerPlaceholder({ pending, target: { kind: 'question', question: q('Scope'), changing: true }, ended: false }),
    ).toEqual({ text: 'Change Scope in your own words…', answering: true })
  })

  it('waits for Send while the review shows (canvas 9i C)', () => {
    expect(composerPlaceholder({ pending: question(q('Scope'), q('Tests')), target: { kind: 'review' }, ended: false })).toEqual({
      text: 'Message after sending the answers…',
      answering: false,
    })
    expect(composerPlaceholder({ pending: question(q('Scope')), target: { kind: 'review' }, ended: false }).text).toBe(
      'Message after sending the answer…',
    )
  })

  it('falls through to the plain reply once the card is sent', () => {
    const pending = question(q('Scope'))
    expect(composerPlaceholder({ pending, target: null, ended: false })).toEqual({
      text: 'Reply to Claude…',
      answering: false,
    })
  })

  it('says how to refuse a permission or a plan in words', () => {
    expect(composerPlaceholder({ pending: verdict('permission'), target: null, ended: false })).toEqual({
      text: composerPlaceholderFor('permission'),
      answering: true,
    })
    expect(composerPlaceholder({ pending: verdict('plan'), target: null, ended: false })).toEqual({
      text: composerPlaceholderFor('plan'),
      answering: true,
    })
  })

  it('continues an ended session and replies to a live one', () => {
    expect(composerPlaceholder({ pending: undefined, target: null, ended: true })).toEqual({
      text: 'Continue conversation…',
      answering: false,
    })
    expect(composerPlaceholder({ pending: undefined, target: null, ended: false })).toEqual({
      text: 'Reply to Claude…',
      answering: false,
    })
  })

  // Local time, so the reset reads 14:05 whatever the machine's zone.
  const NOW = new Date(2026, 9, 5, 13, 41).getTime()
  const wait = { resetsAt: new Date(2026, 9, 5, 14, 5).toISOString() }

  it('asks what should change in a reopened step', () => {
    expect(composerPlaceholder({ pending: undefined, target: null, ended: false, reopenStep: 4 })).toEqual({
      text: 'What should change in step 4?',
      answering: false,
    })
  })

  it('queues for the reset while the session waits for a limit', () => {
    expect(
      composerPlaceholder({ pending: undefined, target: null, ended: false, limitWait: wait, now: NOW }),
    ).toEqual({ text: 'Queue a message for 14:05…', answering: false })
  })

  it('lets a parked decision speak first, then the reopened step, then the wait', () => {
    expect(
      composerPlaceholder({ pending: verdict('plan'), target: null, ended: false, reopenStep: 4, limitWait: wait, now: NOW }).text,
    ).toBe(composerPlaceholderFor('plan'))
    expect(
      composerPlaceholder({ pending: undefined, target: null, ended: false, reopenStep: 4, limitWait: wait, now: NOW }).text,
    ).toBe('What should change in step 4?')
  })
})

describe('desktopCommandLine', () => {
  it('sends to the desktop only for what the session has there', () => {
    const has = { rewind: true, mcp: false }
    expect(desktopCommandLine('/rewind', has)).toBe('Needs the desktop app.')
    expect(desktopCommandLine('/mcp', has)).toMatch(/not available in this session/)
    expect(desktopCommandLine(' /rewind ', { rewind: false, mcp: true })).toMatch(/not available in this session/)
  })
})

describe('isDesktopCommand', () => {
  it("is Orbital's own /rewind and /mcp, sent alone, and /autocompact with or without a size", () => {
    expect(isDesktopCommand('/rewind')).toBe(true)
    expect(isDesktopCommand('  /mcp ')).toBe(true)
    expect(isDesktopCommand('/autocompact 500k', { compactWindow: null })).toBe(true)
  })

  it('is not /compact, an unknown command, or a command inside a message', () => {
    expect(isDesktopCommand('/compact')).toBe(false)
    expect(isDesktopCommand('/rewind please')).toBe(false)
    expect(isDesktopCommand('use /mcp to check')).toBe(false)
  })

  it('is not /autocompact on a Mac from before the setting, which takes the command', () => {
    expect(isDesktopCommand('/autocompact 500k', {})).toBe(false)
  })
})

describe('humanizeError', () => {
  it('words the codes the phone can meet', () => {
    expect(humanizeError('{"error":"local_command"}', 'studio')).toBe('That command needs the desktop app.')
    expect(humanizeError('{"error":"terminal_session"}', 'studio')).toBe('This session is live in a terminal.')
  })

  it('reads any other code with its underscores as spaces', () => {
    expect(humanizeError('{"error":"session_not_running","message":"x"}', 'studio')).toBe('session not running')
  })

  it('says what the server says of an operation the session\'s provider lacks', () => {
    const body = JSON.stringify({ error: 'unsupported_by_provider', message: 'Forking the session is not available.' })
    expect(humanizeError(body, 'studio')).toBe('Forking the session is not available.')
  })

  it('names the Mac when the tunnel is down', () => {
    expect(humanizeError('tunnel lost', 'studio')).toBe('studio is unreachable — try again.')
    expect(humanizeError('tunnel offline', null)).toBe(`${UNNAMED_MAC} is unreachable — try again.`)
    expect(humanizeError('tunnel timeout', 'studio')).toBe('studio is unreachable — try again.')
  })

  it('keeps a message that is not a JSON error as it is', () => {
    expect(humanizeError('Session is live in a terminal', 'studio')).toBe('Session is live in a terminal')
    expect(humanizeError('{"message":"no code"}', 'studio')).toBe('{"message":"no code"}')
    expect(humanizeError('42', 'studio')).toBe('42')
  })
})

describe('phoneError', () => {
  it('is the message of an error a request of this client raised', () => {
    expect(phoneError({ kind: 'error', message: 'tunnel lost' })).toBe('tunnel lost')
  })

  it("leaves the errors topic's records, other kinds and no toast alone", () => {
    expect(phoneError({ kind: 'error', message: 'spawn claude ENOENT', source: 'log' })).toBeNull()
    expect(phoneError({ kind: 'info', message: 'saved' })).toBeNull()
    expect(phoneError({ kind: 'rewind_refused', message: 'no' })).toBeNull()
    expect(phoneError(null)).toBeNull()
  })
})
