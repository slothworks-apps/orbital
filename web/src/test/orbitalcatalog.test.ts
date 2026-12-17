import { describe, expect, it } from 'vitest'
import {
  EMPTY_CATALOG,
  ROWS_PER_KIND,
  catalogDevices,
  catalogModels,
  catalogProfiles,
  catalogSessions,
  catalogTags,
  knownOrbitalOf,
  mentionList,
  wordPrefixAt,
  type CatalogDevice,
  type OrbitalCatalog,
} from '../lib/orbitalCatalog'
import { THIS_DEVICE } from '../lib/orbitalMentions'
import type { ApiSession, MachineRef, OrbitalModel, Tag } from '../lib/types'

const SID = (n: number) => `0000000${n}-4b5d-4e6f-8a7b-0c1d2e3f4a5b`
const STUDIO = 'S'.repeat(43)
const MINI = 'M'.repeat(43)
const SELF = 'B'.repeat(43)

function session(n: number, title: string, lastAt: number, patch: Partial<ApiSession> = {}): ApiSession {
  return {
    id: SID(n), cwd: '/w', title, firstAt: lastAt, lastAt, messageCount: 1, source: 'web', permissionMode: null,
    model: null, resolvedModel: null, tagIds: [], status: 'idle', subagents: [], ...patch,
  }
}

const studio: MachineRef = { id: STUDIO, name: 'Mac Studio', kind: 'desktop', os: 'darwin', online: true, asOf: null }

function tag(id: number, name: string): Tag {
  return { id, name, hue: id * 40, is_default: 0, anchor_x: null, anchor_y: null }
}

function model(value: string, resolvedModel: string): OrbitalModel {
  return { value, resolvedModel, family: value, version: '5', shortVersion: '5', variant: null, blurb: `${value} blurb`, contextWindow: null }
}

const SELF_REF = { id: SELF, name: 'MacBook Pro' }

const SESSIONS = [
  session(1, 'Fix the login', 50, { status: 'working' }),
  session(2, 'Client A invoice export', 40),
  session(3, 'Clean up the client fixtures', 30, { machine: studio }),
  session(4, 'auth-service token rotation', 60, { status: 'ended' }),
]

const DEVICES: CatalogDevice[] = [
  { id: STUDIO, name: 'Mac Studio', here: false, online: true, seenAt: null },
  { id: SELF, name: 'MacBook Pro', here: true, online: true, seenAt: null },
  { id: MINI, name: 'Mac mini', here: false, online: false, seenAt: 1 },
]

function catalog(): OrbitalCatalog {
  return {
    ...EMPTY_CATALOG,
    sessions: catalogSessions({ sessions: SESSIONS, exclude: SID(1), home: null, self: SELF_REF }),
    tags: catalogTags([tag(1, 'Work'), tag(2, 'Client A'), tag(3, 'Oncall')], [
      { tagIds: [3] },
      { tagIds: [3, 2] },
      { tagIds: [3] },
    ]),
    devices: catalogDevices(DEVICES),
    profiles: catalogProfiles(
      [{ id: 1, name: 'Work' }, { id: 2, name: 'Personal' }, { id: 3, name: 'Client work' }],
      2,
    ),
    models: catalogModels([model('opus', 'claude-opus-5'), model('sonnet', 'claude-sonnet-5'), model('haiku', 'claude-haiku-5')], 'claude-sonnet-5'),
  }
}

/** Each section as `kind: label, label`, the way the list reads top to bottom. */
const read = (c: OrbitalCatalog, kind: Parameters<typeof mentionList>[1]['kind'], prefix: string) =>
  mentionList(c, { kind, prefix }).sections.map((s) => `${s.kind}: ${s.entries.map((e) => e.label).join(', ')}`)

describe('the builders order each kind, most likely first', () => {
  it('sessions by last activity, without the composer’s own', () => {
    expect(catalog().sessions.map((s) => s.title)).toEqual([
      'auth-service token rotation', 'Client A invoice export', 'Clean up the client fixtures',
    ])
  })

  it('names the device of a session that lives elsewhere, and only then', () => {
    const [ended, here, there] = catalog().sessions
    expect(here.elsewhere).toBeNull()
    expect(ended.word).toBe('ENDED')
    expect(there.elsewhere).toEqual({ id: STUDIO, name: 'Mac Studio' })
  })

  it('from another member’s composer, a session of this device is the one elsewhere', () => {
    const rows = catalogSessions({ sessions: SESSIONS, exclude: null, home: STUDIO, self: SELF_REF })
    expect(rows.find((s) => s.id === SID(3))?.elsewhere).toBeNull()
    expect(rows.find((s) => s.id === SID(2))?.elsewhere).toEqual(SELF_REF)
  })

  it('tags by how many sessions carry them, a tie in the tags’ own order', () => {
    expect(catalog().tags.map((t) => [t.name, t.sessions])).toEqual([['Oncall', 3], ['Client A', 1], ['Work', 0]])
  })

  it('the device the message runs on first, the default profile first, the current model first', () => {
    const c = catalog()
    expect(c.devices.map((d) => d.name)).toEqual(['MacBook Pro', 'Mac Studio', 'Mac mini'])
    expect(c.profiles.map((p) => p.name)).toEqual(['Personal', 'Work', 'Client work'])
    expect(c.models.map((m) => m.value)).toEqual(['sonnet', 'opus', 'haiku'])
  })
})

describe('wordPrefixAt', () => {
  it.each([
    ['Client A invoice export', 'cli', 0],
    ['Clean up the client fixtures', 'cli', 13],
    ['auth-service token rotation', 'serv', 5],
    ['auth-service token rotation', 'token r', 13],
    ['Fix the login', 'ogin', -1],
    ['Fix the login', '', 0],
  ])('%s, %s → %i', (name, prefix, at) => {
    expect(wordPrefixAt(name, prefix)).toBe(at)
  })
})

describe('mentionList', () => {
  it('with nothing typed: every kind in order, cut to its first rows, with how many it holds', () => {
    const list = mentionList(catalog(), { kind: null, prefix: '' })
    expect(list.mode).toBe('browse')
    expect(read(catalog(), null, '')).toEqual([
      'session: auth-service token rotation, Client A invoice export',
      'tag: Oncall, Client A',
      'device: MacBook Pro, Mac Studio',
      'profile: Personal, Work',
      'model: sonnet, opus',
    ])
    expect(list.sections.every((s) => s.entries.length <= ROWS_PER_KIND)).toBe(true)
    expect(list.sections.map((s) => s.total)).toEqual([3, 3, 3, 3, 3])
  })

  it('a kind typed: that kind alone, in full', () => {
    const list = mentionList(catalog(), { kind: 'tag', prefix: '' })
    expect(list.mode).toBe('kind')
    expect(read(catalog(), 'tag', '')).toEqual(['tag: Oncall, Client A, Work'])
  })

  it('a kind typed and a name after it: filtered inside the kind', () => {
    expect(read(catalog(), 'session', 'cl')).toEqual(['session: Client A invoice export, Clean up the client fixtures'])
  })

  it('a name typed: word-prefix across every kind, uncut, the empty kinds absent and named', () => {
    const list = mentionList(catalog(), { kind: null, prefix: 'CLI' })
    expect(list.mode).toBe('filter')
    expect(read(catalog(), null, 'CLI')).toEqual([
      'session: Client A invoice export, Clean up the client fixtures',
      'tag: Client A',
      'profile: Client work',
    ])
    expect(list.matches).toBe(4)
    expect(list.absent).toEqual(['device', 'model'])
    expect(list.sections[0].entries.map((e) => e.match)).toEqual([0, 13])
  })

  it('nothing matches: no sections, so the list stays shut', () => {
    expect(mentionList(catalog(), { kind: null, prefix: '123' }).sections).toEqual([])
  })

  it('writes each row as its mention: this device as such, a session elsewhere with its device', () => {
    const inserts = mentionList(catalog(), { kind: null, prefix: '' }).sections.flatMap((s) => s.entries.map((e) => e.insert))
    expect(inserts).toEqual([
      `#session:auth-service token rotation (${SID(4)})`,
      `#session:Client A invoice export (${SID(2)})`,
      '#tag:Oncall',
      '#tag:"Client A"',
      `#device:MacBook Pro (${THIS_DEVICE})`,
      `#device:Mac Studio (${STUDIO})`,
      '#profile:Personal',
      '#profile:Work',
      '#model:sonnet',
      '#model:opus',
    ])
    expect(mentionList(catalog(), { kind: 'session', prefix: 'clean' }).sections[0].entries[0].insert).toBe(
      `#session:Clean up the client fixtures (${SID(3)} on ${STUDIO})`,
    )
  })
})

describe('knownOrbitalOf', () => {
  it('resolves every session held, the composer’s own included, and the members by id', () => {
    const c = catalog()
    const known = knownOrbitalOf({
      sessionIds: SESSIONS.map((s) => s.id.toUpperCase()),
      deviceIds: c.devices.map((d) => d.id).concat(null),
      tagNames: c.tags.map((t) => t.name),
      profileNames: c.profiles.map((p) => p.name),
      modelValues: c.models.map((m) => m.value),
    })
    // Ids resolve however they were cased; a device whose id is not known yet adds nothing.
    expect(known.sessions.has(SID(1))).toBe(true)
    expect([...known.devices]).toEqual([SELF, STUDIO, MINI])
    expect(known.tags.has('Client A')).toBe(true)
    expect(known.models.has('haiku')).toBe(true)
  })
})
