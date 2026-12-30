/**
 * What a `#` mention in a sent user turn shows and does (spec
 * 2026-12-16-orbital-mentions-in-the-composer-design § Colouring and
 * pressing; canvas `Feature - Mention list` 79d, right column, and 79e SENT).
 *
 * Pure: `SentMention` draws what this decides.
 *
 * - Tinted when it resolves against what is known here (`resolvesOrbital`);
 *   plain ink otherwise, or when nothing is known (a turn drawn outside a
 *   transcript).
 * - Only a session mention whose session is in the store is pressable; the
 *   other kinds are tinted and inert.
 * - A session's or a device's id is cut to its first characters (`cutId`),
 *   `(this device)` never. The cut part is kept, not dropped: it stays in
 *   the page for a copy, and the whole id is the id's tooltip.
 */

import { THIS_DEVICE, cutId, resolvesOrbital, type KnownOrbital, type OrbitalMention } from './orbitalMentions'
import type { SessionStateKey } from './types'

/** A run of the bracketed id: text shown as it is, or an id shown cut with its rest kept. */
export type IdPart = { text: string } | { shown: string; cut: string }

/** The facts of the mentioned session the hover needs, read from the store. */
export interface MentionedSession {
  state: SessionStateKey
  /** The state word the map shows (`NEEDS INPUT`). */
  word: string
  /** The device it runs on, by name, when that is not this one; null here. */
  device: string | null
  /** Its provider's name, while names show (`providerMarkOf`). */
  provider?: string | null
}

/** 79d HOVER: the state in its colour, the device when elsewhere, and what a press does. */
export interface SentMentionTip {
  state: SessionStateKey
  word: string
  device: string | null
  provider?: string | null
  action: string
}

export interface SentMentionView {
  tinted: boolean
  pressable: boolean
  /** The id of the session a press opens; null when not pressable. */
  opens: string | null
  /** Everything before the bracketed id (`#session:Fix the login `), or the whole mention when it has none. */
  head: string
  /** The bracketed id, brackets included, as runs to draw; null for a tag, a profile or a model. */
  id: { parts: IdPart[]; whole: string } | null
  tip: SentMentionTip | null
}

/** What 79d's hover says a press does. */
export const OPEN_ACTION = 'click to open'

function idRun(id: string): IdPart {
  const { shown, cut } = cutId(id)
  return cut ? { shown, cut } : { text: id }
}

/** `(<id>)`, `(<id> on <device id>)` or `(this device)`, as runs; adjacent text runs merged. */
function idParts(inner: string): IdPart[] {
  if (inner === THIS_DEVICE) return [{ text: `(${THIS_DEVICE})` }]
  const raw: IdPart[] = [{ text: '(' }]
  const [first, ...rest] = inner.split(' on ')
  raw.push(idRun(first))
  if (rest.length > 0) raw.push({ text: ' on ' }, idRun(rest.join(' on ')))
  raw.push({ text: ')' })
  const out: IdPart[] = []
  for (const part of raw) {
    const last = out[out.length - 1]
    if ('text' in part && last && 'text' in last) out[out.length - 1] = { text: last.text + part.text }
    else out.push(part)
  }
  return out
}

export function sentMentionView(
  mention: OrbitalMention,
  known: KnownOrbital | null,
  session: MentionedSession | null,
): SentMentionView {
  // A session the store no longer holds is gone, whatever the sets say.
  const tinted = known !== null && resolvesOrbital(mention, known) && (mention.kind !== 'session' || session !== null)
  const pressable = tinted && mention.kind === 'session'
  const hasId = mention.kind === 'session' || mention.kind === 'device'
  // A title or a name ends at ` (`; the id runs to the closing bracket. Read
  // from the text rather than `mention.id`, which is lower-cased.
  const idAt = hasId ? mention.text.lastIndexOf(' (') + 1 : 0
  const inner = idAt > 0 ? mention.text.slice(idAt + 1, -1) : null
  return {
    tinted,
    pressable,
    opens: pressable ? (mention.id ?? null) : null,
    head: inner === null ? mention.text : mention.text.slice(0, idAt),
    id: inner === null ? null : { parts: idParts(inner), whole: inner },
    tip:
      pressable && session
        ? { state: session.state, word: session.word, device: session.device, provider: session.provider, action: OPEN_ACTION }
        : null,
  }
}
