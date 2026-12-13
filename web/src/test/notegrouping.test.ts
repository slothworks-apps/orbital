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

  it('leaves a running, refused or unreadable call, and every call while notes are off, an ordinary tool row', () => {
    expect(kinds([call('a', NOTES_ADD_TOOL, { title: 'x', body: '' }), result('a', 'A note needs a body.', true)])).toEqual(['tools'])
    // Never answered (a turn cut short), or answered in a way that does not read: never stuck as a note row.
    expect(kinds([call('a', NOTES_ADD_TOOL, { title: 'x', body: 'b', asked: true })])).toEqual(['tools'])
    expect(kinds([call('a', NOTES_ADD_TOOL, { title: 'x', body: 'b' }), result('a', 'Something else entirely')])).toEqual(['tools'])
    expect(kinds([call('a', NOTES_ADD_TOOL, { title: 'x', body: 'b' }), result('a', noteResultText('saved', { id: 'n1', title: 'x' }))], false))
      .toEqual(['tools'])
  })

  it('reads the title from the result, the only place a removal has it, and asked only off a save', () => {
    const removed = noteRowReading(call('c', NOTES_REMOVE_TOOL, { id: 'n1' }), result('c', noteResultText('removed', { id: 'n1', title: 'Old: steps' })))
    expect(removed).toEqual({ change: 'removed', noteId: 'n1', title: 'Old: steps', asked: null })
    const updated = noteRowReading(call('b', NOTES_UPDATE_TOOL, { id: 'n1', body: 'c' }), result('b', noteResultText('updated', { id: 'n1', title: 'Steps' })))
    expect(updated).toEqual({ change: 'updated', noteId: 'n1', title: 'Steps', asked: null })
    const saved = noteRowReading(call('a', NOTES_ADD_TOOL, { title: 'Deploy', body: 'b', asked: false }), result('a', noteResultText('saved', { id: 'n2', title: 'Deploy' })))
    expect(saved).toEqual({ change: 'saved', noteId: 'n2', title: 'Deploy', asked: false })
    // A call from before `asked` existed says neither.
    expect(noteRowReading(call('a', NOTES_ADD_TOOL, { title: 'Deploy', body: 'b' }), result('a', noteResultText('saved', { id: 'n2', title: 'Deploy' })))?.asked)
      .toBeNull()
  })
})
