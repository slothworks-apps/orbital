import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { composerMarkdown, composerSchemaExtensions } from '../lib/composerMarkdown'
import { captureLanding, clearField, dictationFieldExtension, insertAtLanding, onForeignEdit, removeLast } from '../lib/dictation/field'

/**
 * Dictation's positions in the composer's editor (artboard 83c-2): the
 * landing place held through edits, and Record again taking out exactly what
 * was put in. Document positions, not string offsets: paragraphs open and
 * close around the text.
 */

let editor: Editor | null = null
afterEach(() => {
  editor?.destroy()
  editor = null
})

function field(markdown: string): Editor {
  editor = new Editor({
    extensions: [...composerSchemaExtensions(), dictationFieldExtension()],
    content: markdown,
    contentType: 'markdown',
  })
  return editor
}

/** The caret after the `n`th character of the first paragraph. */
function caretAt(e: Editor, n: number) {
  e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, 1 + n)))
}

describe('dictation in the editor', () => {
  it('lands at the caret as it was when the mic was pressed, spaced', () => {
    const e = field('Fallback je dobře. Pak pusť sadu.')
    caretAt(e, 18)
    captureLanding(e)
    // The caret moves on while listening; the text still lands where it was.
    caretAt(e, 0)
    insertAtLanding(e, 'Přidej test.')
    expect(composerMarkdown(e)).toBe('Fallback je dobře. Přidej test. Pak pusť sadu.')
  })

  it('lands after the draft when the caret was never moved from its end', () => {
    const e = field('Tohle je v pořádku.')
    e.view.dispatch(e.state.tr.setSelection(TextSelection.atEnd(e.state.doc)))
    captureLanding(e)
    insertAtLanding(e, 'Ano.')
    expect(composerMarkdown(e)).toBe('Tohle je v pořádku. Ano.')
  })

  it('moves the landing place along with text typed before it, not after it', () => {
    const e = field('ab cd')
    caretAt(e, 2)
    captureLanding(e)
    e.view.dispatch(e.state.tr.insertText('XX', 1))
    e.view.dispatch(e.state.tr.insertText('!', e.state.doc.content.size - 1))
    insertAtLanding(e, 'Y')
    expect(composerMarkdown(e)).toBe('XXab Y cd!')
  })

  it('lands in the emptied composer when the draft around it was sent', () => {
    const e = field('Typed and sent.')
    caretAt(e, 5)
    captureLanding(e)
    e.commands.setContent('', { emitUpdate: false })
    insertAtLanding(e, 'Dictated.')
    expect(composerMarkdown(e)).toBe('Dictated.')
  })

  it('Record again takes out exactly the last dictation, and nothing once it was edited', () => {
    const e = field('One. Two.')
    caretAt(e, 4)
    captureLanding(e)
    insertAtLanding(e, 'Mid.')
    expect(composerMarkdown(e)).toBe('One. Mid. Two.')
    expect(removeLast(e)).toBe(true)
    expect(composerMarkdown(e)).toBe('One. Two.')

    captureLanding(e)
    insertAtLanding(e, 'Mid.')
    e.view.dispatch(e.state.tr.insertText('z', 7))
    expect(removeLast(e)).toBe(false)
  })

  it('snaps the landing place to the word end at the press, so the mark stands where the text lands', () => {
    const e = field('Fallback pryč')
    caretAt(e, 4)
    captureLanding(e)
    expect(e.view.dom.querySelector('.orbital-dictation-landing')?.nextSibling?.textContent).toBe(' pryč')
    insertAtLanding(e, 'X')
    expect(composerMarkdown(e)).toBe('Fallback X pryč')
  })

  it('leaves no mark, range or tint behind once dictation lets go of the field', () => {
    const e = field('ab cd')
    caretAt(e, 2)
    captureLanding(e)
    expect(e.view.dom.querySelector('.orbital-dictation-landing')).not.toBeNull()
    clearField(e)
    expect(e.view.dom.querySelector('.orbital-dictation-landing')).toBeNull()
    captureLanding(e)
    insertAtLanding(e, 'X')
    clearField(e)
    expect(e.view.dom.querySelector('.orbital-dictated')).toBeNull()
    expect(removeLast(e)).toBe(false)
  })

  it('tells an edit by the user from its own insertion', () => {
    const e = field('a')
    let edits = 0
    const off = onForeignEdit(e, () => edits++)
    captureLanding(e)
    insertAtLanding(e, 'b')
    expect(edits).toBe(0)
    e.view.dispatch(e.state.tr.insertText('c', 1))
    expect(edits).toBe(1)
    off()
  })
})
