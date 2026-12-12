import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { noteAsMarkdown, type SessionNote } from '@orbital/shared/notes'
import { copyToClipboard } from '../../lib/clipboard'
import type { ApiSession } from '../../lib/types'
import { useSessionNotes } from '../../lib/useSessionNotes'
import { COPIED_FEEDBACK_MS, MessageView } from '../../panels/MessageView'
import { useOrbital } from '../../store/store'
import { PageGlyph } from '../../ui/UtilityButton'
import { BottomSheet, SecondaryButton, SheetPresence } from '../ui'
import { sessionSupports } from '../version'

/**
 * Which session's notes sheet is open (spec 2026-12-12-session-notes-design §
 * Phone). The session menu's Notes row opens it; a transcript row's "open
 * notes" asks the store for the desktop's side slot (`openNotes`), and the
 * host below turns that into this sheet.
 */
const useNotesSheet = create<{ sessionId: string | null }>(() => ({ sessionId: null }))

export function openNotesSheet(sessionId: string): void {
  useNotesSheet.setState({ sessionId })
}

function closeNotesSheet(): void {
  useNotesSheet.setState({ sessionId: null })
}

/** Whether the phone offers this session's notes: a Mac that serves them, and notes to show. */
export function offersNotes(session: ApiSession): boolean {
  return sessionSupports('sessionNotes', session.id) && (session.noteCount ?? 0) > 0
}

/** The session screen's notes sheet, while it is open for this session. */
export function NotesSheetHost({ session }: { session: ApiSession }) {
  const open = useNotesSheet((s) => s.sessionId === session.id)
  const supported = sessionSupports('sessionNotes', session.id)
  // Leaving the session closes it: coming back opens the transcript, not the sheet.
  useEffect(() => closeNotesSheet, [session.id])
  // The phone has no side slot: a transcript row asking for it gets the sheet.
  const asked = useOrbital((s) => s.notesPanel?.sessionId === session.id)
  useEffect(() => {
    if (!asked) return
    openNotesSheet(session.id)
    useOrbital.getState().closeNotes()
  }, [asked, session.id])
  return <SheetPresence>{open && supported ? <NotesSheet session={session} /> : null}</SheetPresence>
}

function NoteItem({ note, onDelete }: { note: SessionNote; onDelete: () => void }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <div className="flex shrink-0 flex-col gap-1 border-b border-line/8 py-3 last:border-b-0">
      <div className="flex items-center gap-1">
        <span data-selectable className="min-w-0 flex-1 truncate fs-15 font-semibold text-ink-100">
          {note.title}
        </span>
        <SecondaryButton
          variant="text"
          aria-label={`Copy the note ${note.title}`}
          onClick={() => void copyToClipboard(noteAsMarkdown(note)).then((ok) => setCopied(ok))}
        >
          {copied ? 'Copied' : 'Copy'}
        </SecondaryButton>
        {/* One tap, no confirmation (spec § What the user does). */}
        <SecondaryButton variant="text" tone="loses" aria-label={`Delete the note ${note.title}`} onClick={onDelete}>
          Delete
        </SecondaryButton>
      </div>
      <div data-selectable className="min-w-0">
        <MessageView message={{ id: `note-${note.id}`, role: 'assistant', text: note.body }} />
      </div>
    </div>
  )
}

/**
 * The session's notes as a sheet (the progress list's sheet shell): every
 * note in the order it was saved, its body rendered as a transcript message
 * is, each with Copy and Delete. Closes by a swipe down or a tap outside.
 * Provisional until the design for it lands.
 */
function NotesSheet({ session }: { session: ApiSession }) {
  const { notes, loaded, remove } = useSessionNotes(session.id, { always: true })
  return (
    <BottomSheet label="Session notes" onDismiss={closeNotesSheet} swipeToDismiss>
      <div className="-mx-2.5 flex h-[calc(100dvh-194px)] flex-col">
        <div className="border-b border-line/8 px-5 pb-3.5 pt-1">
          <div className="flex items-center gap-2 font-mono fs-10 tracking-[0.2em] text-ink-900/60">
            <PageGlyph size="sheet" />
            NOTES
          </div>
        </div>
        <div data-sheet-scroll className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5">
          {notes.map((note) => (
            <NoteItem key={note.id} note={note} onDelete={() => remove(note.id)} />
          ))}
          {loaded && notes.length === 0 && <div className="pt-3 fs-13 text-ink-900/60">No notes in this session.</div>}
        </div>
        <div className="border-t border-line/8 px-5 py-3 font-mono fs-10 text-ink-900/55">
          the agent keeps these notes · ask it to change one
        </div>
      </div>
    </BottomSheet>
  )
}
