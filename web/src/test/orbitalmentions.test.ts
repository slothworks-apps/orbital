import { describe, it, expect } from 'vitest'
import {
  findOrbitalMentions,
  MENTION_NAME_READ_MAX,
  orbitalCompletion,
  orbitalMentionText,
  resolvesOrbital,
  THIS_DEVICE,
  type KnownOrbital,
} from '../lib/orbitalMentions'

const SID = '3f2a9c1e-4b5d-4e6f-8a7b-0c1d2e3f4a5b'
const DID = 'A'.repeat(43)

const found = (text: string) => findOrbitalMentions(text).map(({ start: _start, ...rest }) => rest)

describe('findOrbitalMentions', () => {
  it('reads a session with a title of several words, to its id', () => {
    const text = `read #session:Fix the login (${SID}) first`
    expect(found(text)).toEqual([{ kind: 'session', text: `#session:Fix the login (${SID})`, name: 'Fix the login', id: SID }])
  })

  it('reads the device a session on another device lives on', () => {
    expect(found(`#session:Fix (${SID} on ${DID})`)).toEqual([
      { kind: 'session', text: `#session:Fix (${SID} on ${DID})`, name: 'Fix', id: SID, machine: DID },
    ])
  })

  it('reads a hand-typed title up to MENTION_NAME_READ_MAX and no longer', () => {
    const at = 'x'.repeat(MENTION_NAME_READ_MAX)
    expect(found(`#session:${at} (${SID})`)[0].name).toBe(at)
    expect(found(`#session:${at}y (${SID})`)).toEqual([])
    expect(found(`#device:${at}y (${DID})`)).toEqual([])
    // A long run that is no mention does not hide one after it.
    expect(found(`#session:${at}y #session:Fix (${SID})`)[0].name).toBe('Fix')
  })

  it('keeps parentheses inside a title and closes at the id', () => {
    expect(found(`#session:Fix (again) the login (${SID})`)[0].name).toBe('Fix (again) the login')
  })

  it('does not take a title across a line break', () => {
    expect(found(`#session:Fix\nthe login (${SID})`)).toEqual([])
  })

  it('reads a device by id and the local one by its words', () => {
    expect(found(`#device:Mac Studio (${DID}) and #device:MacBook Pro (${THIS_DEVICE})`).map((m) => [m.name, m.id])).toEqual([
      ['Mac Studio', DID],
      ['MacBook Pro', THIS_DEVICE],
    ])
  })

  it('reads bare and quoted names', () => {
    expect(found('with #tag:Work and #tag:"Client A" under #profile:Personal on #model:opus')).toEqual([
      { kind: 'tag', text: '#tag:Work', name: 'Work' },
      { kind: 'tag', text: '#tag:"Client A"', name: 'Client A' },
      { kind: 'profile', text: '#profile:Personal', name: 'Personal' },
      { kind: 'model', text: '#model:opus', name: 'opus' },
    ])
  })

  it('leaves the end of a sentence out of a bare name, and a model its bracket', () => {
    expect(found('use #tag:Work, then #model:sonnet[1m].')).toEqual([
      { kind: 'tag', text: '#tag:Work', name: 'Work' },
      { kind: 'model', text: '#model:sonnet[1m]', name: 'sonnet[1m]' },
    ])
  })

  it('ignores a # inside a word, a heading and a number', () => {
    expect(found('issue#tag:Work\n# Heading\n#123 and #tags')).toEqual([])
  })

  it('reports where each mention starts, so the run can be painted', () => {
    const text = `a #tag:Work b #session:T (${SID})`
    for (const m of findOrbitalMentions(text)) expect(text.slice(m.start, m.start + m.text.length)).toBe(m.text)
  })

  it('lets a session title keep what reads as another mention', () => {
    expect(found(`#session:About #tag:Work (${SID})`).map((m) => m.kind)).toEqual(['session'])
  })
})

describe('orbitalMentionText', () => {
  it('writes what findOrbitalMentions reads back', () => {
    const cases = [
      { kind: 'session' as const, name: 'Fix the login', id: SID },
      { kind: 'session' as const, name: 'Fix the login', id: SID, machine: DID },
      { kind: 'device' as const, name: 'Mac Studio', id: DID },
      { kind: 'device' as const, name: 'MacBook Pro', id: THIS_DEVICE },
      { kind: 'tag' as const, name: 'Work' },
      { kind: 'tag' as const, name: 'Client A' },
      { kind: 'tag' as const, name: 'v2.' },
      { kind: 'profile' as const, name: 'Personal' },
      { kind: 'model' as const, name: 'sonnet[1m]' },
    ]
    for (const c of cases) {
      const text = orbitalMentionText(c)
      expect(found(`see ${text} now`)).toEqual([{ ...c, text }])
    }
  })

  it('keeps a title on one line and from closing early', () => {
    const text = orbitalMentionText({ kind: 'session', name: 'Fix\nthe (old) login', id: SID })
    expect(found(text)).toEqual([{ kind: 'session', text, name: 'Fix the old) login', id: SID }])
  })

  it('cuts a title that runs to a paragraph, and still reads back', () => {
    const text = orbitalMentionText({ kind: 'session', name: 'word '.repeat(40), id: SID })
    expect(text.length).toBeLessThan(120)
    expect(found(text)[0].id).toBe(SID)
  })

  it('names a session that has no title', () => {
    expect(orbitalMentionText({ kind: 'session', name: '  ', id: SID })).toBe(`#session:Untitled (${SID})`)
  })
})

describe('resolvesOrbital', () => {
  const known: KnownOrbital = {
    sessions: new Set([SID]),
    devices: new Set([DID]),
    tags: new Set(['Work']),
    profiles: new Set(['Personal']),
    models: new Set(['opus']),
  }
  it('tells a mention of something that exists from text that looks like one', () => {
    const text = `#session:T (${SID}) #device:M (${THIS_DEVICE}) #tag:Work #tag:Nope #profile:Other #model:opus`
    expect(findOrbitalMentions(text).map((m) => resolvesOrbital(m, known))).toEqual([true, true, true, false, false, true])
  })
})

describe('orbitalCompletion', () => {
  it('opens on a # that starts a word', () => {
    expect(orbitalCompletion('#', 1)).toEqual({ start: 0, kind: null, prefix: '' })
    expect(orbitalCompletion('see #fix', 8)).toEqual({ start: 4, kind: null, prefix: 'fix' })
  })

  it('narrows to a kind once it is named', () => {
    expect(orbitalCompletion('#tag:', 5)).toEqual({ start: 0, kind: 'tag', prefix: '' })
    expect(orbitalCompletion('#tag:"Cl', 8)).toEqual({ start: 0, kind: 'tag', prefix: 'Cl' })
    expect(orbitalCompletion('#session:fi', 11)).toEqual({ start: 0, kind: 'session', prefix: 'fi' })
  })

  it('treats an unknown kind as part of the filter', () => {
    expect(orbitalCompletion('#foo:bar', 8)).toEqual({ start: 0, kind: null, prefix: 'foo:bar' })
  })

  it('stays closed inside a word, after a heading mark and once the caret left the run', () => {
    expect(orbitalCompletion('issue#12', 8)).toBeNull()
    expect(orbitalCompletion('## Title', 2)).toBeNull()
    expect(orbitalCompletion('#tag:Work then', 14)).toBeNull()
  })
})
