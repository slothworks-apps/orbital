import { useEffect, useState } from 'react'
import { noteAsMarkdown, type SessionNote } from '@orbital/shared/notes'
import { copyToClipboard } from '../lib/clipboard'
import { sessionNotesShown } from '../lib/experimental'
import { stampTime } from '../lib/format'
import type { ApiSession } from '../lib/types'
import { useSessionNotes } from '../lib/useSessionNotes'
import { useOrbital } from '../store/store'
import { Button } from '../ui/Button'
import { Panel } from '../ui/Panel'
import { Tooltip } from '../ui/Tooltip'
import { useEscapeLayer } from '../ui/escapeLayer'
import { CloseGlyph, PageGlyph, UtilityButton } from '../ui/UtilityButton'
import { slotChrome } from './HarnessPanel'
import { DashedSeam, HeadButton, HeaderBlock, Kicker } from './harness/parts'
import { COPIED_FEEDBACK_MS, MessageView } from './MessageView'
import { BackToSession, type SubagentPanelProps } from './SubagentPanel'

/**
 * The notes' way in on the session panel's strip (spec
 * 2026-12-12-session-notes-design § Showing it): after the path, like the
 * media readout, present only once the session has notes and the Labs switch
 * is on. No count and no mark: a note saved changes nothing about how the
 * session looks. Provisional until Claude Design places it.
 */
export function NotesStripButton({ session, delayMs }: { session: ApiSession; delayMs: number }) {
  const enabled = useOrbital((s) => sessionNotesShown(s.settings, session.noteCount))
  const open = useOrbital((s) => s.notesPanel?.sessionId === session.id)
  if (!enabled || !session.noteCount) return null
  return (
    <span className="ml-2.5 flex flex-none">
      <Tooltip variant="name" title="Notes" align="right" delayMs={delayMs}>
        <UtilityButton aria-label="Notes" open={open} onClick={() => useOrbital.getState().openNotes(session.id)}>
          <PageGlyph />
        </UtilityButton>
      </Tooltip>
    </span>
  )
}

/** Copy and Delete on one note: the code block's pill buttons. */
function NoteActions({ note, onDelete }: { note: SessionNote; onDelete: () => void }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <span className="flex flex-none gap-1.5">
      <Button
        variant="pill-muted"
        size="pill"
        aria-label={`Copy the note ${note.title}`}
        onClick={() => void copyToClipboard(noteAsMarkdown(note)).then((ok) => setCopied(ok))}
      >
        {copied ? 'Copied' : 'Copy'}
      </Button>
      {/* One click, no confirmation: the agent may save notes nobody asked for (spec § What the user does). */}
      <Button variant="pill-muted" size="pill" aria-label={`Delete the note ${note.title}`} onClick={onDelete}>
        Delete
      </Button>
    </span>
  )
}

/** One note: its title, its copy and delete, and its body rendered as a transcript message is. */
function NoteCard({ note, onDelete }: { note: SessionNote; onDelete: () => void }) {
  return (
    <li data-note-id={note.id} className="flex flex-col gap-1 border-b border-line/8 py-3 last:border-b-0">
      <div className="flex items-center gap-2">
        <span data-selectable className="min-w-0 flex-1 truncate fs-13 font-semibold text-ink-100" title={note.title}>
          {note.title}
        </span>
        <NoteActions note={note} onDelete={onDelete} />
      </div>
      <div data-selectable className="min-w-0">
        <MessageView message={{ id: `note-${note.id}`, role: 'assistant', text: note.body }} />
      </div>
      <span className="font-mono fs-9.5 text-ink-900/50">
        {note.updatedAt !== note.createdAt ? `updated ${stampTime(note.updatedAt)}` : `saved ${stampTime(note.createdAt)}`}
      </span>
    </li>
  )
}

function NotesSlot({ sessionId, widthPx, inWindow, swap }: { sessionId: string; widthPx: number; inWindow: boolean; swap: boolean }) {
  const close = useOrbital((s) => s.closeNotes)
  const session = useOrbital((s) => s.sessions[sessionId])
  const { notes, loaded, remove } = useSessionNotes(sessionId, { always: true })
  useEscapeLayer(true, close)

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
      <HeaderBlock chrome={chrome}>
        {chrome.row(
          <>
            <span className="flex text-ink-900/60">
              <PageGlyph />
            </span>
            <Kicker>NOTES</Kicker>
            <span className="flex-1" />
            {chrome.close}
          </>,
        )}
      </HeaderBlock>
      {notes.length > 0 ? (
        <ul aria-label="Session notes" className="flex min-h-0 flex-1 flex-col overflow-y-auto px-[18px] pb-2">
          {notes.map((note) => (
            <NoteCard key={note.id} note={note} onDelete={() => remove(note.id)} />
          ))}
        </ul>
      ) : (
        <div className="flex-1 px-[18px] pt-3 font-mono fs-10 text-ink-900/55">{loaded ? 'No notes in this session.' : ''}</div>
      )}
      <div className="flex-none border-t border-line/8 px-[18px] py-[11px] font-mono fs-9.5 text-ink-900/50">
        the agent keeps these notes · ask it to change one
      </div>
    </Panel>
  )
}

/**
 * The session's notes in the side slot (spec 2026-12-12-session-notes-design):
 * the progress list's slot and shell, the notes in the order they were saved,
 * each with Copy and Delete. Renders nothing while `store.notesPanel` is null.
 * Provisional until the design for it lands.
 */
export function NotesPanel({ widthPx, inWindow = false, swap = false }: SubagentPanelProps) {
  const view = useOrbital((s) => s.notesPanel)
  if (!view) return null
  return <NotesSlot key={view.sessionId} sessionId={view.sessionId} widthPx={widthPx} inWindow={inWindow || swap} swap={swap} />
}
