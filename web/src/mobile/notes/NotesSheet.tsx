import { useEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { sessionNotesShown } from '../../lib/experimental'
import type { ApiSession } from '../../lib/types'
import { useSessionNotes } from '../../lib/useSessionNotes'
import { DeletedNote, LabsMark, NoteCard, shownNotes } from '../../panels/NotesPanel'
import { useOrbital } from '../../store/store'
import { NoteGlyph } from '../../ui/UtilityButton'
import { BottomSheet, SheetPresence } from '../ui'
import { sessionSupports } from '../version'
import type { SlotProps } from '../session/slot'

/**
 * Which session's notes sheet is open, and the note it opened at (spec
 * 2026-12-12-session-notes-design § Phone; canvas `Feature - Session notes`
 * 77e). "3 notes ›" in the status row opens it; a save row in the transcript
 * opens it at that note (`NoteRowPhoneContext`).
 */
const useNotesSheet = create<{ sessionId: string | null; focus: string | null }>(() => ({ sessionId: null, focus: null }))

export function openNotesSheet(sessionId: string, focus: string | null = null): void {
  useNotesSheet.setState({ sessionId, focus })
}

function closeNotesSheet(): void {
  useNotesSheet.setState({ sessionId: null, focus: null })
}

/** Whether the phone offers this session's notes: a Mac that serves them, the switch on, and notes to show. */
function useOffersNotes(session: ApiSession): boolean {
  const shown = useOrbital((s) => sessionNotesShown(s.settings, session.noteCount))
  return sessionSupports('sessionNotes', session.id) && shown && (session.noteCount ?? 0) > 0
}

/**
 * The way in (77e): "3 notes ›" at the right end of the status row, a 44 px
 * target, only while the session has notes. The phone has no chip row.
 */
export function NotesReadout({ session }: SlotProps) {
  const offered = useOffersNotes(session)
  if (!offered) return null
  const count = session.noteCount ?? 0
  return (
    <button
      type="button"
      aria-label={`Session notes: ${count}`}
      onClick={() => openNotesSheet(session.id)}
      className="flex h-11 shrink-0 items-center"
    >
      {/* 77e: 36 px tall inside the row's 44, 12 px sides. */}
      <span className="mr-0.5 flex h-9 items-center gap-[7px] rounded-[10px] px-3 fs-13.5 font-semibold text-ink-200/90">
        <span className="flex text-ink-500/70">
          <NoteGlyph />
        </span>
        {count} {count === 1 ? 'note' : 'notes'} ›
      </span>
    </button>
  )
}

/** The session screen's notes sheet, while it is open for this session. */
export function NotesSheetHost({ session }: { session: ApiSession }) {
  const open = useNotesSheet((s) => s.sessionId === session.id)
  const supported = sessionSupports('sessionNotes', session.id)
  // Leaving the session closes it: coming back opens the transcript, not the sheet.
  useEffect(() => closeNotesSheet, [session.id])
  return <SheetPresence>{open && supported ? <NotesSheet session={session} /> : null}</SheetPresence>
}

/**
 * The session's notes as a sheet (77e): the Mobile next sheet at 92 %, so
 * the session shows above it; the desktop panel's notes one size up, with
 * 44 px Copy and ✕, fold, and a deleted note's Undo until the sheet closes.
 * No swipe to delete. Closes by a swipe down, a tap outside or ✕.
 */
function NotesSheet({ session }: { session: ApiSession }) {
  const focus = useNotesSheet((s) => s.focus)
  const { notes, remove, restore } = useSessionNotes(session.id)
  const seen = useRef(new Set<string>()).current
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set())
  const cards = useRef(new Map<string, HTMLLIElement>())
  const listed = shownNotes(notes, seen)
  const focusShown = focus !== null && listed.some((n) => n.id === focus && n.deletedAt === null)

  useEffect(() => {
    if (focus && focusShown) cards.current.get(focus)?.scrollIntoView?.({ block: 'start' })
  }, [focus, focusShown])

  const toggleFold = (id: string) =>
    setFolded((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      return next
    })

  return (
    <BottomSheet label="Session notes" onDismiss={closeNotesSheet} swipeToDismiss height="92%">
      <div className="-mx-2.5 flex h-[calc(100%-22px)] flex-col">
        {/* 77e's head: SESSION NOTES · LABS over the session's name, ✕ at 44 px. */}
        <div className="flex flex-none items-center gap-2 border-b border-line/10 pt-0.5 pr-2 pb-2.5 pl-[18px]">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="font-mono fs-10 tracking-[0.18em] text-ink-900/60">SESSION NOTES</span>
              <LabsMark />
            </div>
            <div className="mt-1 truncate fs-15 font-semibold">{session.title || 'Untitled session'}</div>
          </div>
          <button
            type="button"
            aria-label="Close the notes"
            onClick={closeNotesSheet}
            className="grid size-11 flex-none place-items-center text-ink-500/75"
          >
            <span aria-hidden className="relative block size-[11px]">
              <span className="absolute top-0 left-1/2 -ml-[.7px] block h-full w-[1.4px] rotate-45 rounded-[1px] bg-current" />
              <span className="absolute top-0 left-1/2 -ml-[.7px] block h-full w-[1.4px] -rotate-45 rounded-[1px] bg-current" />
            </span>
          </button>
        </div>
        <ul data-sheet-scroll className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pt-2.5 pb-[18px]">
          {listed.map((note) =>
            note.deletedAt !== null ? (
              <DeletedNote key={note.id} note={note} onUndo={() => restore(note.id)} phone />
            ) : (
              <NoteCard
                key={note.id}
                note={note}
                phone
                focused={note.id === focus}
                folded={folded.has(note.id)}
                onFold={() => toggleFold(note.id)}
                onDelete={() => remove(note.id)}
                cardRef={(el) => {
                  if (el) cards.current.set(note.id, el)
                  else cards.current.delete(note.id)
                }}
              />
            ),
          )}
        </ul>
        <div className="flex-none border-t border-line/10 px-[18px] pt-2.5 pb-1 font-mono fs-10.5 text-ink-900/50">
          kept by the agent · ask it to change one
        </div>
      </div>
    </BottomSheet>
  )
}
