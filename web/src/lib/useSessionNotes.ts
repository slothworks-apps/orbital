import { useCallback, useEffect } from 'react'
import { create } from 'zustand'
import { NOTES_EVENT, type SessionNote } from '@orbital/shared/notes'
import { useOrbital } from '../store/store'
import { api } from './api'
import { sessionNotesShown } from './experimental'
import { getSocket } from './socket'

/**
 * Each session's notes as last read (spec 2026-12-12-session-notes-design).
 * They live in the Mac's database, not in the transcript: read from
 * `GET /api/sessions/:id/notes`, and read again when the session's topic says
 * they changed (`NOTES_EVENT`) or its note count moves.
 */
const useNotes = create<{ notes: Record<string, SessionNote[]> }>(() => ({ notes: {} }))

/** The read in flight per session, so a burst of changes asks once at a time. */
const reading = new Map<string, Promise<void>>()
/** Sessions changed again while a read was out: read once more after it. */
const again = new Set<string>()

async function readNotes(sessionId: string): Promise<void> {
  if (reading.has(sessionId)) {
    again.add(sessionId)
    return
  }
  const read = (async () => {
    try {
      const notes = await api.getSessionNotes(sessionId)
      useNotes.setState((s) => ({ notes: { ...s.notes, [sessionId]: notes } }))
    } catch {
      // A Mac with the switch off (403) or out of reach: what was read stays,
      // and the next change asks again.
    }
  })()
  reading.set(sessionId, read)
  await read
  reading.delete(sessionId)
  if (again.delete(sessionId)) await readNotes(sessionId)
}

/** Takes the note out at once, then asks the Mac; a refusal reads the notes again. */
export async function deleteNote(sessionId: string, noteId: string): Promise<void> {
  useNotes.setState((s) => {
    const list = s.notes[sessionId]
    return list ? { notes: { ...s.notes, [sessionId]: list.filter((n) => n.id !== noteId) } } : s
  })
  try {
    await api.deleteSessionNote(sessionId, noteId)
  } catch {
    void readNotes(sessionId)
  }
}

const NO_NOTES: SessionNote[] = []

/**
 * The session's notes while the Labs switch is on and the session has any;
 * empty otherwise. `sessionId` undefined reads nothing. `always` reads them
 * whatever the count says — the open notes view, which shows that the last
 * one went.
 */
export function useSessionNotes(sessionId: string | undefined, opts: { always?: boolean } = {}): {
  notes: SessionNote[]
  loaded: boolean
  remove: (noteId: string) => void
} {
  const count = useOrbital((s) => (sessionId ? (s.sessions[sessionId]?.noteCount ?? 0) : 0))
  const enabled = useOrbital((s) => sessionNotesShown(s.settings, count))
  const held = useNotes((s) => (sessionId ? s.notes[sessionId] : undefined))
  const active = Boolean(sessionId) && enabled && (count > 0 || opts.always === true)

  // Read on first use, and again whenever the count moves — a note added or
  // removed on another device reaches this one through the session's shape.
  useEffect(() => {
    if (active && sessionId) void readNotes(sessionId)
  }, [active, sessionId, count])

  // An update keeps the count: the session's topic says so instead.
  useEffect(() => {
    if (!active || !sessionId) return
    return getSocket().subscribe(`session:${sessionId}`, (msg: { event?: string }) => {
      if (msg.event === NOTES_EVENT) void readNotes(sessionId)
    })
  }, [active, sessionId])

  const remove = useCallback((noteId: string) => {
    if (sessionId) void deleteNote(sessionId, noteId)
  }, [sessionId])

  return { notes: active ? (held ?? NO_NOTES) : NO_NOTES, loaded: held !== undefined, remove }
}
