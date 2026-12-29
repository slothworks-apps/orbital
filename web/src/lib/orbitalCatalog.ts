/**
 * What the composer's `#` list offers, and what a mention can resolve
 * against (spec 2026-12-16-orbital-mentions-in-the-composer-design § The
 * list; canvas `Feature - Mention list` 79b, 79c).
 *
 * Pure. `useOrbitalCatalog` gathers the stores' data on the desktop or the
 * phone and hands it to the builders here; the list's ordering, its cut to
 * a few rows with nothing typed, the narrowing to one kind and the
 * word-prefix filter are all decided in `mentionList`, which the popup only
 * draws.
 */

import {
  ORBITAL_KINDS,
  THIS_DEVICE,
  orbitalMentionText,
  type KnownOrbital,
  type OrbitalKind,
} from './orbitalMentions'
import { modelByAnyId } from './models'
import { sessionProviderName } from './providers'
import { stateWord } from './stateStyle'
import { sessionStateKey, statePill, type ApiSession, type ClaudeDirName, type OrbitalModel, type SessionStateKey, type Tag } from './types'

/** A session as a row shows it: its title, its state as the map has it, and where it lives. */
export interface CatalogSession {
  id: string
  title: string
  lastAt: number | null
  state: SessionStateKey
  /** The state word the map shows (`NEEDS INPUT`, `WORKING`, `WAITING FOR AGENT` …). */
  word: string
  /**
   * The device it runs on when that is not where the message will run —
   * named in the row and written into the mention (`… (<id> on <device id>)`).
   * Null for a session that lives there: no device is named. `id` is null
   * when the device's id is not known (this device before its roster came).
   */
  elsewhere: { id: string | null; name: string } | null
  /** Its provider's name, while names show (`providersShown`). */
  provider?: string | null
}

export interface CatalogTag {
  name: string
  hue: number
  /** How many sessions carry it — the row's right-hand count and the order with nothing typed. */
  sessions: number
}

export interface CatalogDevice {
  /** The member's id; null for this device while its id is not known. */
  id: string | null
  name: string
  /** Where the message will run: written `(this device)`, and listed first. */
  here: boolean
  online: boolean
  /** When an offline device was last seen, for `OFFLINE · 3 D`; null when not known. */
  seenAt: number | null
}

export interface CatalogProfile {
  name: string
  isDefault: boolean
}

export interface CatalogModel {
  value: string
  blurb: string
}

/** The five lists, each already in its order with nothing typed: the most likely first. */
export interface OrbitalCatalog {
  sessions: CatalogSession[]
  tags: CatalogTag[]
  devices: CatalogDevice[]
  profiles: CatalogProfile[]
  models: CatalogModel[]
}

export const EMPTY_CATALOG: OrbitalCatalog = {
  sessions: [],
  tags: [],
  devices: [],
  profiles: [],
  models: [],
}

// ---------------------------------------------------------------------------
// The builders: the stores' data in, each list in its order out.

export interface SessionsInput {
  sessions: Iterable<ApiSession>
  /** The session the composer belongs to: never offered. */
  exclude: string | null
  /** The device the message will run on: a member's id, or null for this device. */
  home: string | null
  /** This device's id and name, for a session of it seen from another member's composer. */
  self: { id: string | null; name: string }
  /** Whether each session names its provider. */
  providers?: boolean
}

/** The state word the map shows for `session` — a row's and a sent mention's hover alike. */
export function sessionStateWord(session: ApiSession): string {
  return statePill(session)?.label ?? stateWord(sessionStateKey(session), 0)
}

/** Sessions by last activity, newest first; the composer's own is left out. */
export function catalogSessions({ sessions, exclude, home, self, providers = false }: SessionsInput): CatalogSession[] {
  const out: CatalogSession[] = []
  for (const s of sessions) {
    if (s.id === exclude) continue
    const lives = s.machine?.id ?? null
    const key = sessionStateKey(s)
    out.push({
      id: s.id,
      title: s.title,
      lastAt: s.lastAt,
      state: key,
      word: sessionStateWord(s),
      elsewhere:
        lives === home
          ? null
          : s.machine
            ? { id: s.machine.id, name: s.machine.name }
            : { id: self.id, name: self.name },
      provider: providers ? sessionProviderName(s) : null,
    })
  }
  return out.sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0))
}

/** Tags by how many sessions carry them, most first; a tie keeps the tags' own order. */
export function catalogTags(tags: readonly Tag[], sessions: Iterable<Pick<ApiSession, 'tagIds'>>): CatalogTag[] {
  const count = new Map<number, number>()
  for (const s of sessions) for (const id of s.tagIds) count.set(id, (count.get(id) ?? 0) + 1)
  return tags
    .map((t) => ({ name: t.name, hue: t.hue, sessions: count.get(t.id) ?? 0 }))
    .sort((a, b) => b.sessions - a.sessions)
}

/** The device the message runs on first, then the others in the roster's order. */
export function catalogDevices(devices: readonly CatalogDevice[]): CatalogDevice[] {
  return [...devices.filter((d) => d.here), ...devices.filter((d) => !d.here)]
}

/** The default profile first, then the others in their own order. */
export function catalogProfiles(dirs: readonly ClaudeDirName[], defaultId: number | null): CatalogProfile[] {
  const rows = dirs.map((d) => ({ name: d.name, isDefault: d.id === defaultId }))
  return [...rows.filter((r) => r.isDefault), ...rows.filter((r) => !r.isDefault)]
}

/** The catalog with the session's current model first; `current` may be any of a model's ids. */
export function catalogModels(models: readonly OrbitalModel[], current: string | null): CatalogModel[] {
  const first = modelByAnyId(current, [...models])
  const rows = models.map((m) => ({ value: m.value, blurb: m.blurb }))
  if (!first) return rows
  return [...rows.filter((m) => m.value === first.value), ...rows.filter((m) => m.value !== first.value)]
}

/**
 * The names and ids a mention resolves against. `sessionIds` is every
 * session the stores hold, the composer's own included — more than the list
 * offers; `deviceIds` the roster's members, this device among them.
 */
export interface KnownParts {
  sessionIds: readonly string[]
  deviceIds: readonly (string | null)[]
  tagNames: readonly string[]
  profileNames: readonly string[]
  modelValues: readonly string[]
}

/** What a mention resolves against, as sets. */
export function knownOrbitalOf(parts: KnownParts): KnownOrbital {
  return {
    sessions: new Set(parts.sessionIds.map((id) => id.toLowerCase())),
    devices: new Set(parts.deviceIds.flatMap((id) => (id ? [id] : []))),
    tags: new Set(parts.tagNames),
    profiles: new Set(parts.profileNames),
    models: new Set(parts.modelValues),
  }
}

// ---------------------------------------------------------------------------
// The list.

/** Rows each section shows with nothing typed (canvas 79b: "two rows each"). */
export const ROWS_PER_KIND = 2

export type MentionEntry = {
  /** What the row's name is and what the filter reads: a title, a name, a model's value. */
  label: string
  /** Where the typed prefix starts in `label`, emphasised in the row; null with nothing typed. */
  match: number | null
  /** The mention's text, as accepting the row writes it. */
  insert: string
} & (
  | { kind: 'session'; item: CatalogSession }
  | { kind: 'tag'; item: CatalogTag }
  | { kind: 'device'; item: CatalogDevice }
  | { kind: 'profile'; item: CatalogProfile }
  | { kind: 'model'; item: CatalogModel }
)

export interface MentionSection {
  kind: OrbitalKind
  entries: MentionEntry[]
  /** How many the kind holds in all, whatever is shown: `2 of 14`. */
  total: number
}

export interface MentionList {
  /**
   * `browse`: `#` alone, every kind cut to `ROWS_PER_KIND`. `kind`: one kind
   * typed (`#tag:`), in full and filtered by what follows the colon.
   * `filter`: a name typed after `#`, matched across every kind.
   */
  mode: 'browse' | 'kind' | 'filter'
  /** The kind typed, in `kind` mode. */
  kind: OrbitalKind | null
  prefix: string
  /** Only the kinds with something to show, in `ORBITAL_KINDS` order. */
  sections: MentionSection[]
  /** Every row shown, across the sections. */
  matches: number
  /** The kinds a filter found nothing in, in order (`NO DEVICES, NO MODELS`). */
  absent: OrbitalKind[]
}

const isWordChar = (ch: string | undefined) => ch !== undefined && /[\p{L}\p{N}]/u.test(ch)

/**
 * Where `prefix` starts a word of `name`, case-insensitively, or -1. A word
 * starts the name or follows anything that is not a letter or a digit, so
 * `cli` finds `Client A` and `Clean up the client fixtures`, and `serv`
 * finds `auth-service`. An empty prefix matches at 0.
 */
export function wordPrefixAt(name: string, prefix: string): number {
  if (prefix === '') return 0
  const hay = name.toLowerCase()
  const needle = prefix.toLowerCase()
  for (let i = 0; i <= hay.length - needle.length; i++) {
    if (i > 0 && isWordChar(name[i - 1])) continue
    if (hay.startsWith(needle, i)) return i
  }
  return -1
}

function entriesOf(catalog: OrbitalCatalog, kind: OrbitalKind): Omit<MentionEntry, 'match'>[] {
  switch (kind) {
    case 'session':
      return catalog.sessions.map((item) => ({
        kind,
        item,
        label: item.title,
        insert: orbitalMentionText({
          kind,
          name: item.title,
          id: item.id,
          ...(item.elsewhere?.id ? { machine: item.elsewhere.id } : {}),
        }),
      }))
    case 'tag':
      return catalog.tags.map((item) => ({ kind, item, label: item.name, insert: orbitalMentionText({ kind, name: item.name }) }))
    case 'device':
      return catalog.devices.flatMap((item) => {
        const id = item.here ? THIS_DEVICE : item.id
        // A device elsewhere whose id is not known cannot be written so that it resolves.
        if (id === null) return []
        return [{ kind, item, label: item.name, insert: orbitalMentionText({ kind, name: item.name, id }) }]
      })
    case 'profile':
      return catalog.profiles.map((item) => ({ kind, item, label: item.name, insert: orbitalMentionText({ kind, name: item.name }) }))
    case 'model':
      return catalog.models.map((item) => ({ kind, item, label: item.value, insert: orbitalMentionText({ kind, name: item.value }) }))
  }
}

/**
 * The list for what is typed after `#`: `kind` is the kind narrowed to
 * (`#tag:`), `prefix` what follows (`orbitalCompletion`). No section has
 * anything to show: no sections, and the popup stays shut.
 */
export function mentionList(
  catalog: OrbitalCatalog,
  completion: { kind: OrbitalKind | null; prefix: string },
): MentionList {
  const { kind, prefix } = completion
  const mode = kind !== null ? 'kind' : prefix === '' ? 'browse' : 'filter'
  const sections: MentionSection[] = []
  const absent: OrbitalKind[] = []
  for (const k of kind ? [kind] : ORBITAL_KINDS) {
    const all = entriesOf(catalog, k)
    let entries: MentionEntry[] = []
    for (const e of all) {
      const at = wordPrefixAt(e.label, prefix)
      if (at === -1) continue
      entries.push({ ...e, match: prefix === '' ? null : at } as MentionEntry)
    }
    if (mode === 'browse') entries = entries.slice(0, ROWS_PER_KIND)
    if (entries.length === 0) {
      absent.push(k)
      continue
    }
    sections.push({ kind: k, entries, total: all.length })
  }
  return {
    mode,
    kind,
    prefix,
    sections,
    matches: sections.reduce((n, s) => n + s.entries.length, 0),
    absent: mode === 'filter' ? absent : [],
  }
}
