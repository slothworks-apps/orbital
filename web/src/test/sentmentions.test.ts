import { describe, expect, it } from 'vitest'
import { findOrbitalMentions, type KnownOrbital } from '../lib/orbitalMentions'
import { OPEN_ACTION, sentMentionView, type MentionedSession } from '../lib/sentMentions'

/**
 * What a `#` mention in a sent user turn shows and does (spec
 * 2026-12-16-orbital-mentions-in-the-composer-design § Colouring and
 * pressing; canvas `Feature - Mention list` 79d).
 */

const SID = '3f2a9c1e-4b5d-4e6f-8a7b-0c1d2e3f4a5b'
const DEV = 'k7Qe2mV9xR4tLp8sW1nZ6cY3bH5fJ0aD2gU7iO9e-Xw'

const KNOWN: KnownOrbital = {
  sessions: new Set([SID]),
  devices: new Set([DEV]),
  tags: new Set(['Work']),
  profiles: new Set(['Personal']),
  models: new Set(['opus']),
}

const HERE: MentionedSession = { state: 'needs_input', word: 'NEEDS INPUT', device: null }
const AWAY: MentionedSession = { ...HERE, device: 'Mac Studio' }

const one = (text: string) => {
  const [mention] = findOrbitalMentions(text)
  if (!mention) throw new Error(`no mention in ${text}`)
  return mention
}

describe('sentMentionView', () => {
  it.each([
    // text, known, session in the store, tinted, pressable
    [`#session:Fix the login (${SID})`, KNOWN, HERE, true, true],
    // Known to the sets but gone from the store: plain and inert.
    [`#session:Fix the login (${SID})`, KNOWN, null, false, false],
    [`#session:Old fix (9c0de4f1-77a2-4d1e-b3c5-1a2b3c4d5e6f)`, KNOWN, null, false, false],
    [`#device:Mac Studio (${DEV})`, KNOWN, null, true, false],
    ['#device:MacBook Pro (this device)', KNOWN, null, true, false],
    ['#tag:Work', KNOWN, null, true, false],
    ['#tag:Clients', KNOWN, null, false, false],
    ['#profile:Personal', KNOWN, null, true, false],
    ['#model:opus', KNOWN, null, true, false],
    // Outside a transcript nothing is known: plain, and never pressable.
    [`#session:Fix the login (${SID})`, null, HERE, false, false],
  ] as const)('%s → tinted %#', (text, known, session, tinted, pressable) => {
    const view = sentMentionView(one(text), known, session)
    expect(view.tinted).toBe(tinted)
    expect(view.pressable).toBe(pressable)
    expect(view.opens).toBe(pressable ? SID : null)
  })

  it('cuts a session id to its first characters and keeps the rest', () => {
    const view = sentMentionView(one(`#session:Fix the login (${SID})`), KNOWN, HERE)
    expect(view.head).toBe('#session:Fix the login ')
    expect(view.id?.whole).toBe(SID)
    expect(view.id?.parts).toEqual([{ text: '(' }, { shown: '3f2a9c1e', cut: SID.slice(8) }, { text: ')' }])
  })

  it('cuts both ids of a session on another device', () => {
    const view = sentMentionView(one(`#session:Fix the login (${SID} on ${DEV})`), KNOWN, AWAY)
    expect(view.id?.whole).toBe(`${SID} on ${DEV}`)
    expect(view.id?.parts).toEqual([
      { text: '(' },
      { shown: '3f2a9c1e', cut: SID.slice(8) },
      { text: ' on ' },
      { shown: DEV.slice(0, 8), cut: DEV.slice(8) },
      { text: ')' },
    ])
  })

  it('never cuts (this device)', () => {
    const view = sentMentionView(one('#device:MacBook Pro (this device)'), KNOWN, null)
    expect(view.id?.parts).toEqual([{ text: '(this device)' }])
  })

  it('keeps the id as written, not lower-cased', () => {
    const upper = SID.toUpperCase()
    const view = sentMentionView(one(`#session:Fix (${upper})`), KNOWN, HERE)
    expect(view.tinted).toBe(true)
    expect(view.id?.whole).toBe(upper)
  })

  it('shows a tag, a profile and a model whole, with no id', () => {
    for (const text of ['#tag:Work', '#profile:Personal', '#model:opus']) {
      const view = sentMentionView(one(text), KNOWN, null)
      expect(view.head).toBe(text)
      expect(view.id).toBeNull()
    }
  })

  it('the parts and the head re-join to the mention as written', () => {
    for (const text of [`#session:A (${SID} on ${DEV})`, `#device:Mac Studio (${DEV})`, '#device:X (this device)', '#tag:"Client A"']) {
      const view = sentMentionView(one(text), KNOWN, null)
      const id = (view.id?.parts ?? []).map((p) => ('text' in p ? p.text : p.shown + p.cut)).join('')
      expect(view.head + id).toBe(text)
    }
  })

  it('says the state, the device when elsewhere, and what a press does', () => {
    expect(sentMentionView(one(`#session:A (${SID})`), KNOWN, AWAY).tip).toEqual({
      state: 'needs_input',
      word: 'NEEDS INPUT',
      device: 'Mac Studio',
      action: OPEN_ACTION,
    })
    expect(sentMentionView(one(`#session:A (${SID})`), KNOWN, HERE).tip?.device).toBeNull()
    expect(sentMentionView(one('#tag:Work'), KNOWN, null).tip).toBeNull()
  })
})
