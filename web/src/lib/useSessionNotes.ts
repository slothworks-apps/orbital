import { useCallback, useEffect } from 'react'
import { create } from 'zustand'
import { NOTES_EVENT, type SessionNote } from '@orbital/shared/notes'
import { useOrbital } from '../store/store'
import { api, ApiError } from './api'
import { recordError } from './errors'
import { sessionNotesShown } from './experimental'
import { getSocket } from './socket'

/**
 * Each session's notes as last read (spec 2026-12-12-session-notes-design),
 * the user's deleted ones included (`deletedAt`), so a transcript row can
 * offer Undo for ever. They live in the Mac's database, not in the
 * transcript: read from `GET /api/sessions/:id/notes`.
 *
 * One reader per session, however many rows, panels and sheets show its
 * notes: the first `useSessionNotes` of a session subscribes to its topic and
 * reads, the last to go unsubscribes. A read follows each change the topic
 * announces (`NOTES_EVENT`) and each reconnect of the socket, which may have
 * missed some. A session's entry is dropped once nothing shows it and it is
 * no longer selected, or when it is removed, as its transcript is.
 */
const useNotes = create<{ notes: Record<string, SessionNote[]> }>(() => ({ notes: {} }))

/** The read in flight per session, so a burst of changes asks once at a time. */
const reading = new Map<string, Promise<void>>()
/** Sessions changed again while a read was out: read once more after it. */
const again = new Set<string>()

/**
 * Orders reads against the user's own deletes and restores. Each local
 * change stamps its session when it starts and again when the Mac has
 * answered; a read that started before the latest stamp may predate the
 * change and is not applied, or it would undo the change on screen. The
 * session is read again once the change is answered.
 */
let tick = 0
const changedAt = new Map<string, number>()
/** Sessions whose read was set aside for a local change still out. */
const setAside = new Set<string>()

async function changeLocally(sessionId: string, optimistic: () => void, ask: () => Promise<unknown>, failure: string): Promise<void> {
  changedAt.set(sessionId, ++tick)
  optimistic()
  try {
    await ask()
  } catch (err) {
    recordError(err, failure)
    setAside.add(sessionId)
  } finally {
    changedAt.set(sessionId, ++tick)
  }
  if (setAside.delete(sessionId)) void readNotes(sessionId)
}

/** Per session: how many hooks show its notes, and the subscription they share. */
interface Reader {
  refs: number
  stop: () => void
  teardown: ReturnType<typeof setTimeout> | null
  /** The session's note count when the reader last looked. */
  count: number | null
}
const readers = new Map<string, Reader>()

function setNotes(sessionId: string, update: (list: SessionNote[]) => SessionNote[]): void {
  useNotes.setState((s) => {
    const list = s.notes[sessionId]
    return list ? { notes: { ...s.notes, [sessionId]: update(list) } } : s
  })
}

function dropNotes(sessionId: string): void {
  if (!(sessionId in useNotes.getState().notes)) return
  useNotes.setState((s) => {
    const { [sessionId]: _gone, ...notes } = s.notes
    return { notes }
  })
}

/** The 403 a Mac with the Labs switch off answers: expected, nothing to record. */
function switchedOff(err: unknown): boolean {
  return err instanceof ApiError && err.status === 403 && err.message.includes('session_notes_disabled')
}

async function readNotes(sessionId: string): Promise<void> {
  if (reading.has(sessionId)) {
    again.add(sessionId)
    return
  }
  const read = (async () => {
    const started = tick
    try {
      const notes = await api.getSessionNotes(sessionId)
      if ((changedAt.get(sessionId) ?? 0) > started) {
        setAside.add(sessionId)
        return
      }
      // A session dropped while the read was out stays dropped.
      if (readers.has(sessionId)) useNotes.setState((s) => ({ notes: { ...s.notes, [sessionId]: notes } }))
    } catch (err) {
      // What was read stays, and the next change asks again.
      if (!switchedOff(err)) recordError(err, 'Could not read the session’s notes')
    }
  })()
  reading.set(sessionId, read)
  await read
  reading.delete(sessionId)
  if (again.delete(sessionId)) await readNotes(sessionId)
}

function acquire(sessionId: string): void {
  const held = readers.get(sessionId)
  if (held) {
    held.refs += 1
    if (held.teardown) clearTimeout(held.teardown)
    held.teardown = null
    return
  }
  const socket = getSocket()
  const offTopic = socket.subscribe(`session:${sessionId}`, (msg: { event?: string }) => {
    if (msg.event === NOTES_EVENT) void readNotes(sessionId)
  })
  // Called at once with the current status: an open socket reads now, and
  // every reconnect reads again.
  const offStatus = socket.onStatusChange((status) => {
    if (status === 'open') void readNotes(sessionId)
  })
  readers.set(sessionId, {
    refs: 1,
    teardown: null,
    count: null,
    stop: () => {
      offTopic()
      offStatus()
    },
  })
}

function release(sessionId: string): void {
  const held = readers.get(sessionId)
  if (!held) return
  held.refs -= 1
  if (held.refs > 0) return
  // A row unmounted and mounted again in the same render keeps the reader.
  held.teardown = setTimeout(() => {
    if (held.refs > 0) return
    held.stop()
    readers.delete(sessionId)
    if (useOrbital.getState().ui.selectedId !== sessionId) dropNotes(sessionId)
  }, 0)
}

// A session no longer selected, or gone, takes its notes with it, unless a
// reader still shows them (`dropTranscript`'s seam, for the same reason).
useOrbital.subscribe((state, prev) => {
  const left = prev.ui.selectedId
  if (left && left !== state.ui.selectedId && !readers.has(left)) dropNotes(left)
  if (state.sessions === prev.sessions) return
  for (const id of Object.keys(useNotes.getState().notes)) {
    if (!(id in state.sessions) && id in prev.sessions) dropNotes(id)
  }
})

/** Marks the note deleted at once, then asks the Mac; a refusal is recorded and the notes read again. */
function deleteNote(sessionId: string, noteId: string): Promise<void> {
  const at = Date.now()
  return changeLocally(
    sessionId,
    () => setNotes(sessionId, (list) => list.map((n) => (n.id === noteId && n.deletedAt === null ? { ...n, deletedAt: at } : n))),
    () => api.deleteSessionNote(sessionId, noteId),
    'Could not delete the note',
  )
}

/** Undo: the note stands again at once, then the Mac is asked; a refusal is recorded and the notes read again. */
function restoreNote(sessionId: string, noteId: string): Promise<void> {
  return changeLocally(
    sessionId,
    () => setNotes(sessionId, (list) => list.map((n) => (n.id === noteId ? { ...n, deletedAt: null } : n))),
    () => api.restoreSessionNote(sessionId, noteId),
    'Could not restore the note',
  )
}

const NO_NOTES: SessionNote[] = []

/**
 * The session's notes, newest first and deleted ones included, while they
 * are shown (`sessionNotesShown`) and the session has had a note — its
 * `noteCount` is not null, 0 when every note is deleted — or `always`;
 * empty otherwise. `sessionId` undefined reads nothing. `loaded` is false
 * until the first read lands.
 */
export function useSessionNotes(sessionId: string | undefined, { always = false }: { always?: boolean } = {}): {
  notes: SessionNote[]
  loaded: boolean
  remove: (noteId: string) => void
  restore: (noteId: string) => void
} {
  const count = useOrbital((s) => (sessionId ? (s.sessions[sessionId]?.noteCount ?? null) : null))
  const shown = useOrbital((s) => sessionNotesShown(s.settings, count))
  const held = useNotes((s) => (sessionId ? s.notes[sessionId] : undefined))
  const active = Boolean(sessionId) && shown && (count !== null || always)

  useEffect(() => {
    if (!active || !sessionId) return
    acquire(sessionId)
    return () => release(sessionId)
  }, [active, sessionId])

  // The count moving says the notes changed too (a note added on another
  // device reaches this one through the session's shape): read once per
  // move, whichever hook sees it first.
  useEffect(() => {
    const reader = active && sessionId ? readers.get(sessionId) : undefined
    if (!reader || !sessionId) return
    const seen = reader.count
    reader.count = count
    if (seen !== null && seen !== count) void readNotes(sessionId)
  }, [active, sessionId, count])

  const remove = useCallback((noteId: string) => {
    if (sessionId) void deleteNote(sessionId, noteId)
  }, [sessionId])
  const restore = useCallback((noteId: string) => {
    if (sessionId) void restoreNote(sessionId, noteId)
  }, [sessionId])

  return { notes: active ? (held ?? NO_NOTES) : NO_NOTES, loaded: active && held !== undefined, remove, restore }
}
