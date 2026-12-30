/**
 * Dictation in the composer's editor (artboard 83c-2): where the text will
 * land, the accent mark that stands there while listening, the dictated
 * range under its tint, and putting text in and taking it out again.
 *
 * The positions live in a ProseMirror plugin, so every transaction maps them
 * along: typing before the landing place moves it with its words, typing
 * after it leaves it; text deleted around it takes it to the end of the
 * draft. The spacing rules are `lib/dictation/insert`'s, applied to the text
 * block the landing place is in.
 */
import { Extension, type Editor } from '@tiptap/core'
import type { Node as PmNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { insertDictated, landingPlace, removeDictated, type DictatedRange } from './insert'

type FieldState = {
  /** Where the next dictation lands; null after the draft. */
  landing: number | null
  /** The accent mark at the landing place: while listening and transcribing. */
  showLanding: boolean
  /** The last dictation, in document positions, while Record again can take it out. */
  last: DictatedRange | null
  /** The dictated words wear the inserted tint (83h). */
  tint: boolean
}

/** The inserted tint holds this long, then fades over `TINT_FADE_MS` (83h); `.orbital-dictated` in theme.css runs it. */
export const TINT_HOLD_MS = 1200
export const TINT_FADE_MS = 900

const EMPTY: FieldState = { landing: null, showLanding: false, last: null, tint: false }

const fieldKey = new PluginKey<FieldState>('orbitalDictation')

/** Every leaf (a hard break, an image) counted as one character, so offsets into the block's text are positions. */
function blockText(block: PmNode): string {
  return block.textBetween(0, block.content.size, '\n', '\n')
}

function mapState(prev: FieldState, tr: Transaction): FieldState {
  if (!tr.docChanged) return prev
  let landing = prev.landing
  if (landing !== null) {
    // Typed exactly at the landing place, the text goes before the mark's words, not after them.
    const mapped = tr.mapping.mapResult(landing, -1)
    landing = mapped.deleted ? null : mapped.pos
  }
  let last = prev.last
  if (last) {
    const from = tr.mapping.map(last.from, 1)
    const to = tr.mapping.map(last.to, -1)
    last = { ...last, from, to, words: { from: tr.mapping.map(last.words.from, 1), to: tr.mapping.map(last.words.to, -1) } }
  }
  return { ...prev, landing, last }
}

function decorations(state: EditorState): DecorationSet {
  const field = fieldKey.getState(state)
  if (!field) return DecorationSet.empty
  const { doc } = state
  const decos: Decoration[] = []
  // The mark only where it says something: at the end of the draft, the caret's own place, it is not drawn (83c-2).
  if (field.showLanding && field.landing !== null && field.landing < Selection.atEnd(doc).from) {
    decos.push(
      Decoration.widget(field.landing, () => {
        const mark = document.createElement('span')
        mark.className = 'orbital-dictation-landing'
        mark.setAttribute('aria-hidden', 'true')
        return mark
      }, { side: -1, key: 'landing' }),
    )
  }
  if (field.tint && field.last && field.last.words.to > field.last.words.from) {
    decos.push(Decoration.inline(field.last.words.from, field.last.words.to, {
      class: 'orbital-dictated',
      style: `animation-delay: ${TINT_HOLD_MS}ms; animation-duration: ${TINT_FADE_MS}ms`,
    }))
  }
  return DecorationSet.create(doc, decos)
}

/** The plugin, as the composer's editor takes its extensions. */
export function dictationFieldExtension() {
  return Extension.create({
    name: 'orbitalDictation',
    addProseMirrorPlugins: () => [
      new Plugin<FieldState>({
        key: fieldKey,
        state: {
          init: () => EMPTY,
          apply: (tr, prev) => {
            const next = mapState(prev, tr)
            const patch = tr.getMeta(fieldKey) as Partial<FieldState> | undefined
            return patch ? { ...next, ...patch } : next
          },
        },
        props: { decorations },
      }),
    ],
  })
}

function patch(editor: Editor, change: Partial<FieldState>, tr: Transaction = editor.state.tr): void {
  editor.view.dispatch(tr.setMeta(fieldKey, change))
}

/** A position in a text block of `doc`: `pos` when it is one, else the end of the draft. */
function textPosition(doc: PmNode, pos: number | null): number {
  if (pos !== null && pos >= 0 && pos <= doc.content.size && doc.resolve(pos).parent.isTextblock) return pos
  return Selection.atEnd(doc).from
}

/**
 * The mic was pressed: the text will land at the caret as it is now. A field
 * never put elsewhere has its caret at the end of the draft (the composer
 * keeps it there), so that is where it lands then.
 */
export function captureLanding(editor: Editor): void {
  // Snapped now as the insertion will snap it, so the mark stands where the text lands.
  const { doc, selection } = editor.state
  const $pos = doc.resolve(selection.to)
  const landing = $pos.parent.isTextblock
    ? $pos.start() + landingPlace(blockText($pos.parent), selection.to - $pos.start())
    : selection.to
  patch(editor, { landing, showLanding: true, last: null, tint: false })
}

/** Dictation lets go of the field: no mark, no range for Record again, no tint. */
export function clearField(editor: Editor): void {
  if (editor.isDestroyed) return
  const field = fieldKey.getState(editor.state)
  if (field && (field.landing !== null || field.showLanding || field.last || field.tint)) patch(editor, EMPTY)
}

/** Listening or transcribing: whether the landing mark is drawn. */
export function showLanding(editor: Editor, shown: boolean): void {
  if (fieldKey.getState(editor.state)?.showLanding !== shown) patch(editor, { showLanding: shown })
}

/**
 * `words` in at the landing place, spaced as `insertDictated` says, under the
 * tint, with the caret after them. The next dictation lands after this one.
 */
export function insertAtLanding(editor: Editor, words: string): void {
  const { state } = editor
  const pos = textPosition(state.doc, fieldKey.getState(state)?.landing ?? null)
  const $pos = state.doc.resolve(pos)
  const start = $pos.start()
  const { range } = insertDictated(blockText($pos.parent), pos - start, words)
  const tr = state.tr.insertText(range.inserted, start + range.from)
  const last: DictatedRange = {
    from: start + range.from,
    to: start + range.to,
    inserted: range.inserted,
    words: { from: start + range.words.from, to: start + range.words.to },
  }
  tr.setSelection(TextSelection.create(tr.doc, last.words.to)).scrollIntoView()
  patch(editor, { landing: null, showLanding: false, last, tint: true }, tr)
}

/** The tint has faded: its decoration goes. */
export function clearTint(editor: Editor): void {
  if (fieldKey.getState(editor.state)?.tint) patch(editor, { tint: false })
}

/**
 * Record again after insertion: the last dictation out, with the spaces it
 * brought, and the landing place back where it was. False when its text was
 * changed since — then nothing is taken out.
 */
export function removeLast(editor: Editor): boolean {
  const { state } = editor
  const last = fieldKey.getState(state)?.last
  if (!last || last.to > state.doc.content.size) return false
  const $from = state.doc.resolve(last.from)
  if (!$from.parent.isTextblock || last.to > $from.end()) return false
  const start = $from.start()
  const local: DictatedRange = { ...last, from: last.from - start, to: last.to - start }
  if (removeDictated(blockText($from.parent), local) === null) return false
  const tr = state.tr.delete(last.from, last.to)
  tr.setSelection(TextSelection.create(tr.doc, last.from))
  patch(editor, { last: null, tint: false, landing: last.from }, tr)
  return true
}

/** Calls `onEdit` for every change to the text that dictation did not make. */
export function onForeignEdit(editor: Editor, onEdit: () => void): () => void {
  const listener = ({ transaction }: { transaction: Transaction }) => {
    if (transaction.docChanged && transaction.getMeta(fieldKey) === undefined) onEdit()
  }
  editor.on('transaction', listener)
  return () => {
    editor.off('transaction', listener)
  }
}
