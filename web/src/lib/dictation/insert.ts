/**
 * Where dictated text lands in the composer, and how it comes out again
 * (artboard 83c-2; spec 2026-12-29-voice-dictation-design → Design).
 *
 * Pure functions on a run of text and offsets into it. The composer's
 * editor applies them to the text block the landing place is in
 * (`lib/dictation/field`), so a document of several paragraphs is handled
 * one block at a time.
 */

/** What one dictation put into the text. */
export type DictatedRange = {
  /** Where the insertion starts, its added leading space included. */
  from: number
  /** Where it ends, its added trailing space included. */
  to: number
  /** Exactly what was inserted from `from` to `to`, spaces included. */
  inserted: string
  /** The dictated words alone, without the added spaces: what the tint covers. */
  words: { from: number; to: number }
}

const WORD_CHAR = /[\p{L}\p{N}]/u
/** A character the dictation never puts a space before. */
const NO_SPACE_BEFORE = /^[\s.,;:!?)\]}»”’…]/u

/**
 * The offset the text lands at: `at`, moved to the end of the word when it
 * is inside one; the end of the text when there is no caret. Typed text is
 * never split or replaced.
 */
export function landingPlace(text: string, at: number | null): number {
  if (at === null) return text.length
  let i = Math.max(0, Math.min(at, text.length))
  if (i > 0 && i < text.length && WORD_CHAR.test(text[i - 1])) {
    while (i < text.length && WORD_CHAR.test(text[i])) i++
  }
  return i
}

/**
 * `words` inserted into `doc` at `at` (`landingPlace`), separated from the
 * text around it by one space on each side, added only where none is there
 * and never before punctuation or at either end of the text. The words keep
 * their capitals and their punctuation.
 */
export function insertDictated(doc: string, at: number | null, words: string): { doc: string; range: DictatedRange } {
  const said = words.trim()
  const from = landingPlace(doc, at)
  const pre = doc.slice(0, from)
  const post = doc.slice(from)
  const lead = said && pre && !/\s$/.test(pre) ? ' ' : ''
  const trail = said && post && !NO_SPACE_BEFORE.test(post) ? ' ' : ''
  const inserted = lead + said + trail
  return {
    doc: pre + inserted + post,
    range: {
      from,
      to: from + inserted.length,
      inserted,
      words: { from: from + lead.length, to: from + lead.length + said.length },
    },
  }
}

/**
 * `doc` with the dictation in `range` taken out, spaces and all; null when
 * the text there is no longer what was inserted — it was edited, and is the
 * user's now.
 */
export function removeDictated(doc: string, range: DictatedRange): string | null {
  if (doc.slice(range.from, range.to) !== range.inserted) return null
  return doc.slice(0, range.from) + doc.slice(range.to)
}
