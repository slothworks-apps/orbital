import { describe, expect, it } from 'vitest'
import { NOTES_ADD_TOOL, NOTES_LIST_TOOL, NOTES_REMOVE_TOOL, NOTES_UPDATE_TOOL, noteResultText } from '@orbital/shared/notes'
import type { ChatMessage } from '../lib/types'
import { noteRowReading } from '../panels/NoteTranscriptRow'
import { groupToolRuns, pairMessages } from '../panels/TranscriptView'

const call = (toolUseId: string, toolName: string, input: Record<string, unknown>): ChatMessage =>
  ({ id: `m-${toolUseId}`, role: 'tool_use', toolName, toolUseId, toolInput: input })
const result = (toolUseId: string, text: string, isError = false): ChatMessage =>
  ({ id: `r-${toolUseId}`, role: 'tool_result', toolUseId, text, isError })

function kinds(messages: ChatMessage[], notesOn = true) {
  return groupToolRuns(pairMessages(messages), undefined, undefined, notesOn).map((g) => g.kind)
}

describe('note rows in the transcript', () => {
  it('draws a saved, updated or removed note as a row of its own, and notes_list as a tool row', () => {
    const out = kinds([
      call('a', NOTES_ADD_TOOL, { title: 'Deploy', body: 'b' }), result('a', noteResultText('saved', { id: 'n1', title: 'Deploy' })),
      call('b', NOTES_UPDATE_TOOL, { id: 'n1', body: 'c' }), result('b', noteResultText('updated', { id: 'n1', title: 'Deploy' })),
      call('c', NOTES_REMOVE_TOOL, { id: 'n1' }), result('c', noteResultText('removed', { id: 'n1', title: 'Deploy' })),
      call('d', NOTES_LIST_TOOL, {}), result('d', 'This session has no notes.'),
    ])
    expect(out).toEqual(['note', 'note', 'note', 'tools'])
  })

  it('leaves a refused call, and every call while notes are off, an ordinary tool row', () => {
    expect(kinds([call('a', NOTES_ADD_TOOL, { title: 'x', body: '' }), result('a', 'A note needs a body.', true)])).toEqual(['tools'])
    expect(kinds([call('a', NOTES_ADD_TOOL, { title: 'x', body: 'b' }), result('a', noteResultText('saved', { id: 'n1', title: 'x' }))], false))
      .toEqual(['tools'])
  })

  it('reads the title from the result, the only place a removal has it, and offers no note to act on after one', () => {
    const removed = noteRowReading(call('c', NOTES_REMOVE_TOOL, { id: 'n1' }), result('c', noteResultText('removed', { id: 'n1', title: 'Old: steps' })))
    expect(removed).toEqual({ text: 'Note removed: Old: steps', noteId: null })
    const updated = noteRowReading(call('b', NOTES_UPDATE_TOOL, { id: 'n1', body: 'c' }), result('b', noteResultText('updated', { id: 'n1', title: 'Steps' })))
    expect(updated).toEqual({ text: 'Note updated: Steps', noteId: 'n1' })
    // Still running: the call's own title.
    expect(noteRowReading(call('a', NOTES_ADD_TOOL, { title: 'Deploy', body: 'b' }), undefined)).toEqual({ text: 'Saving a note: Deploy', noteId: null })
  })
})
