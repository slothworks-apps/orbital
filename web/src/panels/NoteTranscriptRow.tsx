import { createContext, useContext } from 'react'
import {
  NOTES_ADD_TOOL, NOTES_REMOVE_TOOL, NOTES_UPDATE_TOOL, readNoteResult, type NoteChange,
} from '@orbital/shared/notes'
import type { ChatMessage } from '../lib/types'
import { useSessionNotes } from '../lib/useSessionNotes'
import { useOrbital } from '../store/store'
import { NoteGlyph } from '../ui/UtilityButton'

/** The note tools that get a row of their own; `notes_list` stays an ordinary tool row. */
export const NOTE_ROW_TOOLS: readonly string[] = [NOTES_ADD_TOOL, NOTES_UPDATE_TOOL, NOTES_REMOVE_TOOL]

/**
 * The phone's note rows (canvas `Feature - Session notes` 77e): one size up,
 * the whole row a tap target that opens the notes sheet at the note, and ✕
 * its own 44 px target. Its value opens the sheet; absent, the row is the
 * desktop's, with Open › into the side panel.
 */
export const NoteRowPhoneContext = createContext<((sessionId: string, noteId: string) => void) | null>(null)

/** What a note row reads off its call: the change, the note, and for a save whether the user asked. */
export interface NoteRowReading {
  change: NoteChange
  noteId: string
  title: string
  /** `notes_add`'s `asked`; null for an update or a removal, and for a call made before the parameter existed. */
  asked: boolean | null
}

/**
 * What the row says for a call, from its result — the only place
 * `notes_remove`'s title is. Null for a call still running, refused, or
 * answered in a way that does not read: those stay ordinary tool rows, which
 * show a running call and a refusal as any tool's.
 */
export function noteRowReading(toolUse: ChatMessage, toolResult: ChatMessage | undefined): NoteRowReading | null {
  if (!toolResult || toolResult.isError || !toolResult.text) return null
  const read = readNoteResult(toolResult.text)
  if (!read) return null
  const asked = (toolUse.toolInput as { asked?: unknown } | null)?.asked
  return {
    change: read.change,
    noteId: read.id,
    title: read.title,
    asked: read.change === 'saved' && typeof asked === 'boolean' ? asked : null,
  }
}

const VERB: Record<NoteChange, string> = { saved: 'Saved to notes', updated: 'Updated note', removed: 'Removed note' }

/** The ✕ in a row (77b: an 8 px cross). */
function SmallCross() {
  const bar = 'absolute top-0 left-1/2 -ml-[.7px] block h-full w-[1.4px] rounded-[1px] bg-current'
  return (
    <span aria-hidden className="relative block size-2">
      <span className={bar} style={{ transform: 'rotate(45deg)' }} />
      <span className={bar} style={{ transform: 'rotate(-45deg)' }} />
    </span>
  )
}

/**
 * A `notes_add`, `notes_update` or `notes_remove` call in the transcript
 * (canvas `Feature - Session notes` 77b, the phone's 77e): one quiet row —
 * the note glyph, the verb in mono, the title, and for a save "you asked" or
 * "on its own". Open › and ✕ show on hover; a note the user deleted says so
 * and keeps Undo for good; a removal is struck through, with nothing to act
 * on.
 */
export function NoteTranscriptRow({
  sessionId, reading, readOnly,
}: { sessionId: string; reading: NoteRowReading; readOnly: boolean }) {
  const phoneOpen = useContext(NoteRowPhoneContext)
  const phone = phoneOpen !== null
  const { notes, loaded, remove, restore } = useSessionNotes(sessionId)
  const note = reading.change === 'removed' ? undefined : notes.find((n) => n.id === reading.noteId)
  // Before the first read the row shows as it was written, with nothing to act on yet.
  const state =
    reading.change === 'removed' ? 'removed'
      : !loaded ? 'pending'
        : !note ? 'gone'
          : note.deletedAt !== null ? 'deleted'
            : 'live'
  const live = state === 'live' || state === 'pending'
  const verb = state === 'deleted' ? 'Deleted from notes' : VERB[reading.change]
  const why = reading.asked === null || !live || phone ? null : reading.asked ? 'you asked' : 'on its own'
  const open = () => {
    if (phoneOpen) phoneOpen(sessionId, reading.noteId)
    else useOrbital.getState().showNote(sessionId, reading.noteId)
  }
  const tapOpens = phone && state === 'live'

  return (
    <div
      data-note-row
      role={tapOpens ? 'button' : undefined}
      tabIndex={tapOpens ? 0 : undefined}
      onClick={tapOpens ? open : undefined}
      // 77b: 36 px, r9, the resting fill and the hover's; 77e: 48 px.
      className={[
        'group/note flex flex-none items-center gap-[9px] overflow-hidden rounded-[9px] border border-line/10 bg-space/35 pr-1 pl-[11px] whitespace-nowrap hover:bg-line/5',
        phone ? 'min-h-12' : 'min-h-9',
      ].join(' ')}
    >
      <span className="flex text-ink-500/70">
        <NoteGlyph />
      </span>
      <span className={['flex-none font-mono text-ink-900/60', phone ? 'fs-11' : 'fs-10.5'].join(' ')}>{verb}</span>
      <span
        title={reading.title}
        className={[
          'min-w-0 shrink truncate font-semibold',
          phone ? 'fs-13.5' : 'fs-12.5',
          live ? 'text-ink-100' : 'text-ink-900/55',
          state === 'removed' ? 'line-through' : '',
        ].join(' ')}
      >
        {reading.title}
      </span>
      {why && <span className="flex-none font-mono fs-10 text-ink-900/45">{why}</span>}
      <span aria-hidden className="flex-1" />
      {state === 'live' && (
        <span
          className={[
            'flex flex-none items-center gap-0.5',
            // 77b: the actions wait for hover or focus; the phone has no hover (77e).
            phone ? '' : 'opacity-0 transition-opacity duration-[120ms] ease-[ease] group-hover/note:opacity-100 focus-within:opacity-100',
          ].join(' ')}
        >
          {!phone && (
            <button type="button" onClick={open} className="h-[26px] rounded-[6px] px-2 fs-12 font-semibold text-ink-500/85 hover:bg-line/8">
              Open ›
            </button>
          )}
          {!readOnly && (
            <button
              type="button"
              aria-label={`Delete the note ${reading.title}`}
              title="Delete note"
              onClick={(e) => {
                e.stopPropagation()
                remove(reading.noteId)
              }}
              className={['grid place-items-center rounded-[6px] text-ink-500/70 hover:bg-line/8', phone ? 'size-11' : 'size-[26px]'].join(' ')}
            >
              <SmallCross />
            </button>
          )}
        </span>
      )}
      {state === 'deleted' && !readOnly && (
        <button
          type="button"
          onClick={() => restore(reading.noteId)}
          className={['flex-none rounded-[6px] px-2.5 fs-12 font-semibold text-accent hover:bg-line/8', phone ? 'h-11' : 'h-[26px]'].join(' ')}
        >
          Undo
        </button>
      )}
      {/* Removed by the agent after this row, or a row a fork carried over from its original: nothing to open. */}
      {state === 'gone' && <span className="flex-none pr-2 font-mono fs-10 text-ink-900/45">not in notes</span>}
    </div>
  )
}
