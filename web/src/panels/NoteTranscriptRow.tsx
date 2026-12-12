import {
  NOTES_ADD_TOOL, NOTES_REMOVE_TOOL, NOTES_UPDATE_TOOL, readNoteResult,
} from '@orbital/shared/notes'
import { stampTime } from '../lib/format'
import type { ChatMessage } from '../lib/types'
import { useSessionNotes } from '../lib/useSessionNotes'
import { useOrbital } from '../store/store'
import { PageGlyph } from '../ui/UtilityButton'

/** The note tools that get a row of their own; `notes_list` stays an ordinary tool row. */
export const NOTE_ROW_TOOLS: readonly string[] = [NOTES_ADD_TOOL, NOTES_UPDATE_TOOL, NOTES_REMOVE_TOOL]

const VERB = { saved: 'Note saved', updated: 'Note updated', removed: 'Note removed' } as const

/** The input's title, when the call sent one. */
function inputTitle(input: unknown): string | undefined {
  const title = (input as { title?: unknown } | null)?.title
  return typeof title === 'string' && title.trim() !== '' ? title.trim() : undefined
}

/**
 * What the row says for a call: from its result once it has one — the only
 * place `notes_remove`'s title is — else from the call itself; null for a
 * refused call, which is drawn as an ordinary tool row instead.
 */
export function noteRowReading(toolUse: ChatMessage, toolResult: ChatMessage | undefined): { text: string; noteId: string | null } | null {
  if (toolResult?.isError) return null
  const read = toolResult?.text ? readNoteResult(toolResult.text) : null
  if (read) return { text: `${VERB[read.change]}: ${read.title}`, noteId: read.change === 'removed' ? null : read.id }
  const title = inputTitle(toolUse.toolInput)
  const pending = toolUse.toolName === NOTES_ADD_TOOL ? 'Saving a note' : toolUse.toolName === NOTES_UPDATE_TOOL ? 'Updating a note' : 'Removing a note'
  return { text: title ? `${pending}: ${title}` : pending, noteId: null }
}

/** A mono link in the sky ink, as the progress list's rows have. */
function RowLink({ children, onClick, label }: { children: string; onClick: () => void; label?: string }) {
  return (
    <button type="button" aria-label={label} onClick={onClick} className="font-mono fs-10 text-sky hover:text-sky-soft">
      {children}
    </button>
  )
}

/**
 * A `notes_add`, `notes_update` or `notes_remove` call in the transcript
 * (spec 2026-12-12-session-notes-design § Showing it): the progress list's
 * quiet dashed row, "Note saved: <title>", with a way to open the notes and
 * to delete that note while it still exists. Provisional until the design
 * for it lands.
 */
export function NoteTranscriptRow({
  sessionId, toolUse, toolResult, readOnly,
}: { sessionId: string; toolUse: ChatMessage; toolResult?: ChatMessage; readOnly: boolean }) {
  const { notes, remove } = useSessionNotes(sessionId)
  const reading = noteRowReading(toolUse, toolResult)
  if (!reading) return null
  const exists = reading.noteId !== null && notes.some((n) => n.id === reading.noteId)
  const at = toolUse.timestamp ? Date.parse(toolUse.timestamp) : Number.NaN
  const openNotes = () => {
    if (useOrbital.getState().notesPanel?.sessionId !== sessionId) useOrbital.getState().openNotes(sessionId)
  }
  return (
    <div data-note-row className="flex flex-col gap-1.5 rounded-[7px] border border-dashed border-line/18 px-2.5 pt-[7px] pb-2">
      <div className="flex items-center gap-2 whitespace-nowrap font-mono fs-10.5 text-ink-900/75">
        <span className="flex">
          <PageGlyph />
        </span>
        <span className="min-w-0 truncate" title={reading.text}>{reading.text}</span>
        <span className="flex-1" />
        {!Number.isNaN(at) && <span className="text-ink-900/50">{stampTime(at)}</span>}
      </div>
      {exists && (
        <div className="flex gap-3.5 pl-[17px]">
          <RowLink onClick={openNotes}>open notes ›</RowLink>
          {!readOnly && <RowLink label="Delete this note" onClick={() => remove(reading.noteId!)}>delete</RowLink>}
        </div>
      )}
    </div>
  )
}
