import { useEffect, useRef, useState } from 'react'
import { noteAsMarkdown, type SessionNote } from '@orbital/shared/notes'
import { sessionNotesShown } from '../lib/experimental'
import { stampTime } from '../lib/format'
import type { ApiSession } from '../lib/types'
import { useCopied } from '../lib/useCopied'
import { useSessionNotes } from '../lib/useSessionNotes'
import { useOrbital } from '../store/store'
import { headerChipClass } from '../ui/Chip'
import { Collapse, type CollapseTiming } from '../ui/Collapse'
import { Panel } from '../ui/Panel'
import { useEscapeLayer } from '../ui/escapeLayer'
import { CloseGlyph, CopyGlyph, NoteGlyph } from '../ui/UtilityButton'
import { slotChrome } from './HarnessPanel'
import { DashedSeam, HeadButton, Kicker } from './harness/parts'
import { MessageView } from './MessageView'
import { BackToSession, type SubagentPanelProps } from './SubagentPanel'

/**
 * The notes' way in (canvas `Feature - Session notes` 77d): a chip in the
 * header's state row after the subagent and task chips, in their form — the
 * note glyph and how many notes the session keeps. A stock, not an unread
 * count: reading changes nothing. Only while the session has notes and the
 * Labs switch is on; active while the panel is open, and a second click
 * closes it.
 */
export function NotesChip({ session }: { session: ApiSession }) {
  const shown = useOrbital((s) => sessionNotesShown(s.settings, session.noteCount))
  const open = useOrbital((s) => s.notesPanel?.sessionId === session.id)
  const count = session.noteCount ?? 0
  if (!shown || count === 0) return null
  return (
    <button
      type="button"
      data-notes-chip
      aria-pressed={open}
      aria-label={`Session notes: ${count}`}
      title="Session notes"
      onClick={() => useOrbital.getState().openNotes(session.id)}
      // 77d: the subagent and task chips' 22 px chip; open, the active chip.
      className={headerChipClass(open)}
    >
      <NoteGlyph size="chip" />
      {count}
    </button>
  )
}

/** Canvas 77c's LABS mark beside SESSION NOTES. */
export function LabsMark() {
  return (
    <span className="rounded-[4px] border border-line/14 px-1.5 py-px font-mono fs-9 tracking-[0.14em] text-ink-900/60">LABS</span>
  )
}

/** The mono line under a note's title (77c): when and why it was saved, and when it was last changed. */
function noteMeta(note: SessionNote): string {
  const parts = [`saved ${stampTime(note.createdAt)}`, note.asked ? 'you asked' : 'on its own']
  if (note.updatedAt !== note.createdAt) parts.push(`updated ${stampTime(note.updatedAt)}`)
  return parts.join(' · ')
}

/**
 * The notes the panel or the phone's sheet lists: the standing ones, and
 * those deleted while it was open — a deleted note keeps its Undo line until
 * the panel closes (77c). `seen` collects the notes it has shown standing.
 */
function shownNotes(notes: readonly SessionNote[], seen: Set<string>): SessionNote[] {
  for (const note of notes) if (note.deletedAt === null) seen.add(note.id)
  return notes.filter((note) => note.deletedAt === null || seen.has(note.id))
}

/** How long a note takes to fold or unfold (77c/77e). */
const FOLD_MS = 240
const FOLD_TIMING: CollapseTiming = { heightMs: FOLD_MS, fadeMs: 200, ease: 'ease' }
/** The gap between a note's rows, which a folding body takes with it. */
const CARD_GAP_PX = 9
/** `Collapse` starts unfolding a few frames after the state changes; measured sooner, the note is not at its full height yet. */
const SETTLE_MS = 80

/**
 * What the panel and the phone's sheet keep about their list: the notes
 * listed (`shownNotes`), which are unfolded (none, until the user unfolds
 * one), and each card's element, so Open › (or a row's tap on the phone)
 * unfolds the focused note and scrolls to it once it is there to scroll to.
 * `view` is the store's object, new on each Open ›, so opening the same note
 * again after folding it unfolds it again.
 */
export function useNotesList(notes: readonly SessionNote[], view: { focus: string | null } | null, scroll: ScrollIntoViewOptions) {
  const focus = view?.focus ?? null
  const seen = useRef(new Set<string>()).current
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set())
  const cards = useRef(new Map<string, HTMLLIElement>())
  const listed = shownNotes(notes, seen)
  const focusShown = focus !== null && listed.some((n) => n.id === focus && n.deletedAt === null)

  // The Open › already followed: a deleted note coming back by Undo is not another one.
  const followed = useRef<typeof view>(null)
  useEffect(() => {
    if (!focus || !focusShown || followed.current === view) return
    followed.current = view
    const scrollToNote = () => cards.current.get(focus)?.scrollIntoView?.(scroll)
    scrollToNote()
    setUnfolded((prev) => new Set(prev).add(focus))
    // Once more at its full height: while folded, only its title was there to bring into view.
    const settled = setTimeout(scrollToNote, FOLD_MS + SETTLE_MS)
    return () => clearTimeout(settled)
    // Only an Open › moves the list: not the user folding a note, nor the caller's options.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, focusShown])

  const toggleFold = (id: string) =>
    setUnfolded((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      return next
    })
  const cardRef = (id: string) => (el: HTMLLIElement | null) => {
    if (el) cards.current.set(id, el)
    else cards.current.delete(id)
  }
  return { listed, unfolded, toggleFold, cardRef }
}

/**
 * A note the user deleted with the panel open (77c), or the phone's sheet
 * (77e, one size up with a 44 px Undo): one dashed line with Undo.
 */
export function DeletedNote({ note, onUndo, phone = false }: { note: SessionNote; onUndo: () => void; phone?: boolean }) {
  return (
    <li
      className={[
        'flex items-center gap-2.5 rounded-[10px] border border-dashed border-line/20 pr-1.5 pl-3 text-ink-900/70',
        phone ? 'min-h-12 fs-14' : 'min-h-[38px] fs-12.5',
      ].join(' ')}
    >
      <span className="min-w-0 flex-1 truncate">Deleted “{note.title}”</span>
      <button
        type="button"
        onClick={onUndo}
        className={['flex-none rounded-[7px] px-2.5 font-semibold text-accent hover:bg-line/8', phone ? 'h-11 fs-14' : 'h-6 fs-12.5'].join(' ')}
      >
        Undo
      </button>
    </li>
  )
}

/**
 * One note (77c): the caret and the title, one button that folds and unfolds
 * the note, Copy and ✕, the mono line, and the markdown body as a transcript
 * message renders it. Copy says ✓ Copied until the pointer leaves the note.
 * `phone` is the sheet's (77e): one size up, 44 px targets, and Copied until
 * the next tap.
 */
export function NoteCard({
  note, focused, folded, onFold, onDelete, cardRef, phone = false,
}: {
  note: SessionNote
  focused: boolean
  folded: boolean
  onFold: () => void
  onDelete: () => void
  cardRef?: (el: HTMLLIElement | null) => void
  phone?: boolean
}) {
  const { copied, copy, reset } = useCopied({ until: phone ? 'next-tap' : 'reset' })
  return (
    <li
      ref={cardRef}
      data-note-id={note.id}
      onMouseLeave={phone ? undefined : reset}
      // 77c "OPENED FROM THE TRANSCRIPT": an accent outline that stays until something else is opened.
      className={[
        'flex flex-col gap-[9px] rounded-[10px] border',
        phone ? 'pt-3 pr-2.5 pb-3.5 pl-3' : 'pt-2.5 pr-2 pb-3 pl-2.5',
        focused ? 'border-accent/40 bg-accent/6' : 'border-transparent',
      ].join(' ')}
    >
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-expanded={!folded}
          onClick={onFold}
          className={['-ml-1 flex min-w-0 flex-1 items-center gap-1 text-left', phone ? 'min-h-11' : 'min-h-6'].join(' ')}
        >
          <span aria-hidden className={['flex-none text-center fs-10 text-ink-900/60', phone ? 'w-8' : 'w-5'].join(' ')}>
            <span
              className="inline-block transition-transform ease-[ease]"
              style={{ transform: folded ? 'rotate(-90deg)' : undefined, transitionDuration: `${FOLD_MS}ms` }}
            >
              ▾
            </span>
          </span>
          <span className={['min-w-0 flex-1 leading-[1.35] font-semibold text-pretty text-ink-100', phone ? 'fs-15.5' : 'fs-14'].join(' ')}>
            {note.title}
          </span>
        </button>
        <button
          type="button"
          aria-label={`Copy the note ${note.title}`}
          onClick={() => copy(noteAsMarkdown(note))}
          className={[
            'flex flex-none items-center gap-1.5 rounded-[7px] font-mono hover:bg-line/8',
            phone ? 'h-11 px-3 fs-12' : 'h-6 px-2 fs-10.5',
            copied ? 'text-ink-100' : 'text-ink-500/80',
          ].join(' ')}
        >
          {copied ? <span className="text-accent">✓</span> : <CopyGlyph />}
          {copied ? 'Copied' : 'Copy'}
        </button>
        {/* One click, no confirmation: the agent may save notes nobody asked for (spec § What the user does). */}
        <button
          type="button"
          aria-label={`Delete the note ${note.title}`}
          title="Delete note"
          onClick={onDelete}
          className={[
            'grid flex-none place-items-center rounded-[7px] text-ink-500/70 hover:bg-line/8 hover:text-ink-100',
            phone ? 'size-11' : 'size-6',
          ].join(' ')}
        >
          <CloseGlyph />
        </button>
      </div>
      <div className={['-mt-[5px] font-mono text-ink-900/55', phone ? 'pl-7 fs-11' : 'pl-4 fs-10'].join(' ')}>{noteMeta(note)}</div>
      {/* 77c/77e: grid-template-rows .24s, opacity .2s, margin-top .24s. A folded body is not rendered at all. */}
      <Collapse open={!folded} pull={-CARD_GAP_PX} timing={FOLD_TIMING}>
        <div data-selectable className={phone ? 'pl-7' : 'pl-4'}>
          <MessageView message={{ id: `note-${note.id}`, role: 'assistant', text: note.body }} />
        </div>
      </Collapse>
    </li>
  )
}

const PANEL_SCROLL: ScrollIntoViewOptions = { block: 'nearest', behavior: 'smooth' }

function NotesSlot({ sessionId, widthPx, inWindow, swap }: { sessionId: string; widthPx: number; inWindow: boolean; swap: boolean }) {
  const close = useOrbital((s) => s.closeNotes)
  const view = useOrbital((s) => s.notesPanel)
  const session = useOrbital((s) => s.sessions[sessionId])
  const { notes, loaded, remove, restore } = useSessionNotes(sessionId)
  // 77c: Open › scrolls the panel to the note.
  const { listed, unfolded, toggleFold, cardRef } = useNotesList(notes, view, PANEL_SCROLL)
  useEscapeLayer(true, close)

  const standing = listed.filter((n) => n.deletedAt === null).length

  const chrome = slotChrome({
    inWindow,
    swap,
    back: <BackToSession parent={session} onBack={close} />,
    close: (
      <HeadButton label="Close the notes" onClick={close}>
        <CloseGlyph />
      </HeadButton>
    ),
  })

  return (
    <Panel side={swap ? 'right' : 'subagent'} widthPx={widthPx} fill={inWindow} className="relative flex h-full flex-col overflow-hidden">
      {!swap && <DashedSeam />}
      {/* 77c's header: 14/16/13 over a hairline; SESSION NOTES · LABS and ✕, then ↖ the session. */}
      <div className="orbital-band-controls relative flex-none border-b border-line/10 px-4 pt-[14px] pb-[13px]">
        {chrome.swapStrip}
        {chrome.row(
          <>
            <Kicker>SESSION NOTES</Kicker>
            <LabsMark />
            <span className="flex-1" />
            {chrome.close}
          </>,
        )}
        <div className="mt-1 flex items-center gap-[7px] overflow-hidden font-mono fs-10 whitespace-nowrap text-ink-900/60">
          <span aria-hidden className="text-line/35">↖</span>
          <span className="truncate">{session?.title || 'Untitled session'}</span>
        </div>
      </div>
      <ul aria-label="Session notes" className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-auto px-2 pt-2.5 pb-3.5">
        {listed.map((note) =>
          note.deletedAt !== null ? (
            <DeletedNote key={note.id} note={note} onUndo={() => restore(note.id)} />
          ) : (
            <NoteCard
              key={note.id}
              note={note}
              focused={note.id === view?.focus}
              folded={!unfolded.has(note.id)}
              onFold={() => toggleFold(note.id)}
              onDelete={() => remove(note.id)}
              cardRef={cardRef(note.id)}
            />
          ),
        )}
        {loaded && standing === 0 && (
          // 77c EMPTY: after the last note is deleted with the panel open.
          <li className="mx-1.5 mt-1.5 flex flex-col gap-1.5 rounded-[10px] border border-dashed border-line/16 px-4 py-[18px]">
            <span className="fs-13 font-semibold text-ink-100">No notes</span>
            <span className="fs-12.5 leading-[1.55] text-pretty text-ink-900/75">
              Notes the agent keeps for this session appear here. Ask it to “save this to notes”, or it may keep one on its own.
            </span>
          </li>
        )}
      </ul>
      {/* 77c's foot, the subagent panel's strip (11b): nothing here accepts text. */}
      <div className="flex flex-none items-center gap-2 border-t border-line/10 bg-space/40 px-4 py-[11px] font-mono fs-10 tracking-[0.06em] text-ink-900/50">
        <span>kept by the agent · ask it to change one</span>
        <span aria-hidden className="flex-1" />
        <span>⎋ close</span>
      </div>
    </Panel>
  )
}

/**
 * The session's notes in the third panel (canvas `Feature - Session notes`
 * 77a, 77c; spec 2026-12-12-session-notes-design): the subagent panel's slot
 * and shell, one slot, so a moon's panel swaps them out. Newest first; each
 * note folds, copies and deletes, and a deleted one keeps its Undo until the
 * panel closes. Renders nothing while `store.notesPanel` is null.
 */
export function NotesPanel({ widthPx, inWindow = false, swap = false }: SubagentPanelProps) {
  const view = useOrbital((s) => s.notesPanel)
  if (!view) return null
  return <NotesSlot key={view.sessionId} sessionId={view.sessionId} widthPx={widthPx} inWindow={inWindow || swap} swap={swap} />
}
