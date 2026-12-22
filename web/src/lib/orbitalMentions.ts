/**
 * The `#` mentions of what Orbital knows — a session, a device, a tag, a
 * profile, a model (spec 2026-12-16-orbital-mentions-in-the-composer-design
 * § Mentions).
 *
 * A mention is plain text in the message, so the agent reads exactly what
 * the composer shows. Pure: this finds them, writes them and says what the
 * popup would be completing; the composer and the transcript paint and press
 * what it finds.
 *
 *   #session:Fix the login (<session id>)
 *   #session:Fix the login (<session id> on <device id>)
 *   #device:Mac Studio (<device id>)      or (this device)
 *   #tag:Work    #tag:"Client A"
 *   #profile:Personal
 *   #model:opus
 */

export type OrbitalKind = 'session' | 'device' | 'tag' | 'profile' | 'model'

/** The kinds in the order the list shows its sections. */
export const ORBITAL_KINDS: readonly OrbitalKind[] = ['session', 'tag', 'device', 'profile', 'model']

/** What a device mention says in place of an id for the device the message is written on. */
export const THIS_DEVICE = 'this device'

/**
 * An id as it is shown where it is only a label — a sent mention, the
 * phone's Copy session ID row (canvas `Feature - Mention list` 79d, 79f):
 * its first characters and an ellipsis. What is copied is always the whole id.
 */
const SHORT_ID_LENGTH = 8
export function shortSessionId(id: string): string {
  const { shown, cut } = cutId(id)
  return cut ? `${shown}…` : id
}

/**
 * Any id — a session's or a device's — split where `shortSessionId` cuts
 * it: what is shown, and what the ellipsis stands for (empty when the id is
 * short enough to show whole). A sent mention keeps both in the page, so a
 * copy gives the whole id (`SentMention`).
 */
export function cutId(id: string): { shown: string; cut: string } {
  return { shown: id.slice(0, SHORT_ID_LENGTH), cut: id.slice(SHORT_ID_LENGTH) }
}

export interface OrbitalMention {
  kind: OrbitalKind
  /** Offset of the `#` in the text. */
  start: number
  /** The whole run, verbatim. */
  text: string
  /** A session's title, a device's, tag's or profile's name, a model's value — unquoted. */
  name: string
  /** A session's id, or a device's (`THIS_DEVICE` for the local one). */
  id?: string
  /** The device a session on another device lives on. */
  machine?: string
}

const SESSION_ID = String.raw`[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}`
/** A device id as `deviceId` writes one: a public key in base64url. */
const DEVICE_ID = String.raw`[A-Za-z0-9_-]{43}`

/**
 * The longest session title or device name a mention is read with. Well
 * above `MENTION_NAME_MAX`, what the composer writes, because a hand-typed
 * mention may carry a whole title; bounded, so that a long line with many
 * `#session:` in it is read in linear time rather than each one scanning to
 * the end of the line.
 */
export const MENTION_NAME_READ_MAX = 240

/**
 * A session's title and a device's name end at the parenthesised id, so
 * they may hold spaces and need no quotes; neither may hold a line break,
 * nor run past `MENTION_NAME_READ_MAX`. The title is matched lazily, so the
 * first id that follows closes it.
 */
const NAME = String.raw`[^\n]{1,${MENTION_NAME_READ_MAX}}?`
const SESSION = new RegExp(String.raw`#session:(${NAME}) \((${SESSION_ID})(?: on (${DEVICE_ID}))?\)`, 'g')
const DEVICE = new RegExp(String.raw`#device:(${NAME}) \((${DEVICE_ID}|${THIS_DEVICE})\)`, 'g')
/** A name with whitespace is quoted; a bare one runs to the next whitespace. */
const NAMED = /#(tag|profile|model):(?:"([^"\n]+)"|([^\s"]+))/g

/** What a sentence leaves glued to a bare name: `…with #tag:Work.` */
const TRAILING = /[.,;:!?)\]]+$/

const isSpace = (ch: string | undefined) => ch !== undefined && /\s/.test(ch)

/**
 * Whether `text` may hold a mention: a kind and its colon after `#` at the
 * start of a word. Cheap, for deciding whether what mentions resolve against
 * is wanted at all; `findOrbitalMentions` says what is really there.
 */
const MENTION_SHAPE = /(?:^|\s)#(?:session|device|tag|profile|model):/
export function mayHoldOrbitalMention(text: string): boolean {
  return MENTION_SHAPE.test(text)
}

/** Every mention in `text`, in reading order. A `#` inside a word is not one. */
export function findOrbitalMentions(text: string): OrbitalMention[] {
  const found: OrbitalMention[] = []
  const startsWord = (at: number) => at === 0 || isSpace(text[at - 1])

  for (const m of text.matchAll(SESSION)) {
    if (!startsWord(m.index)) continue
    found.push({ kind: 'session', start: m.index, text: m[0], name: m[1], id: m[2].toLowerCase(), ...(m[3] ? { machine: m[3] } : {}) })
  }
  for (const m of text.matchAll(DEVICE)) {
    if (!startsWord(m.index)) continue
    found.push({ kind: 'device', start: m.index, text: m[0], name: m[1], id: m[2] })
  }
  for (const m of text.matchAll(NAMED)) {
    if (!startsWord(m.index)) continue
    const kind = m[1] as OrbitalKind
    if (m[2] !== undefined) {
      found.push({ kind, start: m.index, text: m[0], name: m[2] })
      continue
    }
    // A model's value may end in a bracket (`sonnet[1m]`): only what cannot
    // close one is trimmed from it.
    const name = kind === 'model' ? m[3].replace(/[.,;:!?)]+$/, '') : m[3].replace(TRAILING, '')
    if (!name) continue
    found.push({ kind, start: m.index, text: `#${kind}:${name}`, name })
  }

  found.sort((a, b) => a.start - b.start)
  // A title is free text, so a session mention can contain what reads as
  // another mention; the earlier, outer one keeps it.
  const out: OrbitalMention[] = []
  let cursor = 0
  for (const mention of found) {
    if (mention.start < cursor) continue
    out.push(mention)
    cursor = mention.start + mention.text.length
  }
  return out
}

/** The most of a session's title or a device's name a mention carries (below `MENTION_NAME_READ_MAX`, so it reads back). */
const MENTION_NAME_MAX = 60

/** A name as a mention carries it: one line, and nothing that would end it early. */
function oneLine(name: string): string {
  return name.replace(/\s+/g, ' ').trim()
}

/**
 * The text of a mention, as the composer inserts it. A title or a device's
 * name loses what would close it before its id; a quoted name loses its
 * quotes. What is written always reads back through `findOrbitalMentions`.
 */
export function orbitalMentionText(mention: Pick<OrbitalMention, 'kind' | 'name' | 'id' | 'machine'>): string {
  const { kind } = mention
  if (kind === 'session' || kind === 'device') {
    // ` (` is where the name ends, so a name may not hold one.
    const whole = oneLine(mention.name).replace(/ \(/g, ' ') || (kind === 'session' ? 'Untitled' : 'Device')
    // A session without a title of its own is named by its first prompt,
    // which can run to a paragraph: the mention carries a label, and the id
    // beside it is what identifies the session.
    const name = whole.length > MENTION_NAME_MAX ? `${whole.slice(0, MENTION_NAME_MAX).trimEnd()}…` : whole
    const id = mention.id ?? ''
    return kind === 'session' && mention.machine ? `#session:${name} (${id} on ${mention.machine})` : `#${kind}:${name} (${id})`
  }
  if (kind === 'model') return `#model:${mention.name.trim()}`
  const name = oneLine(mention.name).replace(/"/g, '')
  return /\s/.test(name) || TRAILING.test(name) ? `#${kind}:"${name}"` : `#${kind}:${name}`
}

/** What is known here, for telling a mention that resolves from text that only looks like one. */
export interface KnownOrbital {
  sessions: ReadonlySet<string>
  /** Member ids; `THIS_DEVICE` always resolves. */
  devices: ReadonlySet<string>
  tags: ReadonlySet<string>
  profiles: ReadonlySet<string>
  models: ReadonlySet<string>
}

/** Whether `mention` names something that exists: only such a one is tinted or pressable. */
export function resolvesOrbital(mention: OrbitalMention, known: KnownOrbital): boolean {
  switch (mention.kind) {
    case 'session':
      return mention.id !== undefined && known.sessions.has(mention.id)
    case 'device':
      return mention.id === THIS_DEVICE || (mention.id !== undefined && known.devices.has(mention.id))
    case 'tag':
      return known.tags.has(mention.name)
    case 'profile':
      return known.profiles.has(mention.name)
    case 'model':
      return known.models.has(mention.name)
  }
}

export interface OrbitalCompletion {
  /** Offset of the `#`. */
  start: number
  /** The one kind the list is narrowed to (`#tag:`), or null for every section. */
  kind: OrbitalKind | null
  /** What to filter names by. */
  prefix: string
}

/**
 * What the list would be completing with the caret where it is: a `#`
 * starting a word, up to the caret. Null once the caret leaves the run, and
 * for a finished mention the caret sits behind.
 */
export function orbitalCompletion(text: string, caret: number): OrbitalCompletion | null {
  const pos = Math.max(0, Math.min(caret, text.length))
  let start = pos
  while (start > 0 && !isSpace(text[start - 1])) start -= 1
  const run = text.slice(start, pos)
  if (!run.startsWith('#')) return null
  const body = run.slice(1)
  // `##` is a markdown heading on its way, never a name.
  if (body.startsWith('#')) return null
  const colon = body.indexOf(':')
  const head = colon === -1 ? null : body.slice(0, colon)
  const kind = ORBITAL_KINDS.find((k) => k === head) ?? null
  if (kind === null) return { start, kind: null, prefix: body }
  // An opening quote is part of how the name is written, not of the name.
  return { start, kind, prefix: body.slice(colon + 1).replace(/^"/, '') }
}
