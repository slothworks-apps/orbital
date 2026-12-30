import { Directory, Filesystem } from '@capacitor/filesystem'
import { Preferences } from '@capacitor/preferences'
import { create } from 'zustand'
import { wavDurationMs } from '../../lib/dictation/wav'
import type { DictationKeeper } from '../../panels/dictation/useDictationCore'
import { base64ToBytes, bytesToBase64 } from '../platform/base64'

/**
 * The one recording the phone could not get transcribed (spec
 * 2026-12-29-voice-dictation-design § Phone; artboard 83e RECORDING NOT
 * SENT): kept on the phone, through restarts, until the user picks Try
 * again or Discard. Never sent on its own. A second one replaces it, so
 * there is never more than one.
 *
 * The WAV is a file in the app's Data directory (the OS does not clear it
 * as it may the cache); what it belongs to is a record in Preferences. The
 * file's name is fixed, never built from a session id.
 */

export type KeptMeta = {
  sessionId: string
  /** How long it plays, in whole seconds: the card's figure. */
  seconds: number
  /** When it was kept, ms since the epoch. */
  at: number
  /** The Mac never answered (`unreached`), or answered that its transcriber failed. */
  why: KeptWhy
}

export type KeptWhy = 'unreached' | 'failed'

/** The storage, as the tests replace it. */
export type KeptIO = {
  getPref(key: string): Promise<string | null>
  setPref(key: string, value: string): Promise<void>
  removePref(key: string): Promise<void>
  writeFile(path: string, bytes: Uint8Array): Promise<void>
  readFile(path: string): Promise<Uint8Array | null>
  deleteFile(path: string): Promise<void>
}

const PREF = 'orbital.dictation.kept'
const FILE = 'dictation/kept.wav'

function readMeta(raw: string | null): KeptMeta | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<KeptMeta>
    return typeof value.sessionId === 'string' && typeof value.seconds === 'number' && typeof value.at === 'number'
      ? { sessionId: value.sessionId, seconds: value.seconds, at: value.at, why: value.why === 'failed' ? 'failed' : 'unreached' }
      : null
  } catch {
    return null
  }
}

export type KeptRecording = ReturnType<typeof createKeptRecording>

export function createKeptRecording(io: KeptIO, now: () => number = Date.now) {
  let meta: KeptMeta | null = null
  let loaded: Promise<KeptMeta | null> | null = null
  const listeners = new Set<(meta: KeptMeta | null) => void>()
  const set = (next: KeptMeta | null) => {
    meta = next
    for (const listener of listeners) listener(next)
  }

  async function discard(): Promise<void> {
    set(null)
    await Promise.all([io.deleteFile(FILE), io.removePref(PREF)])
  }

  return {
    /** What is kept, as last loaded or changed. */
    current: () => meta,

    /** Reads the record once, after a start; a record whose file is gone is dropped. */
    load(): Promise<KeptMeta | null> {
      loaded ??= (async () => {
        const stored = readMeta(await io.getPref(PREF))
        if (stored && (await io.readFile(FILE)) === null) {
          await io.removePref(PREF)
          return null
        }
        if (stored && meta === null) set(stored)
        return meta
      })()
      return loaded
    },

    /** `wav` kept for `sessionId`, in place of whatever was kept before. */
    async keep(sessionId: string, wav: Blob, why: KeptWhy = 'unreached'): Promise<void> {
      const bytes = new Uint8Array(await wav.arrayBuffer())
      await io.writeFile(FILE, bytes)
      const next: KeptMeta = { sessionId, seconds: Math.round(wavDurationMs(bytes.length) / 1000), at: now(), why }
      await io.setPref(PREF, JSON.stringify(next))
      set(next)
    },

    /** The kept recording, for Try again; null when none is kept or its file is gone. */
    async take(): Promise<Blob | null> {
      if (meta === null) return null
      const bytes = await io.readFile(FILE)
      if (bytes === null) {
        await discard()
        return null
      }
      return new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'audio/wav' })
    },

    discard,

    /**
     * The session list has been read: a recording whose session is not in it
     * is dropped — only when the list is `complete` (every member listed,
     * ended sessions too), since a partial one says nothing about the rest.
     */
    async prune(sessions: ReadonlySet<string>, complete: boolean): Promise<void> {
      await this.load()
      if (complete && meta !== null && !sessions.has(meta.sessionId)) await discard()
    },

    subscribe(listener: (meta: KeptMeta | null) => void): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

/**
 * Whether a session list just read is whole enough for `prune` to drop a
 * recording whose session is not in it: the ENDED fold read or empty, every
 * device ready before the read began (one that came up during it was never
 * asked), and every device asked answered.
 */
export function listIsWhole(list: {
  endedRead: boolean
  readyBefore: readonly boolean[]
  unanswered: readonly string[]
}): boolean {
  return list.endedRead && list.readyBefore.every(Boolean) && list.unanswered.length === 0
}

/**
 * After a resync's list read: drops the kept recording if its session is gone
 * from a list that is whole (`listIsWhole`). `endedToo` is whether the ENDED
 * fold was read with it, `endedSummary` the list's summary of ENDED (null when
 * a Mac sent every session), `readyBefore` each device's readiness from before
 * the read, and `listed` the store as the read left it.
 */
export function pruneAfterResync(
  kept: Pick<KeptRecording, 'prune'>,
  read: {
    endedToo: boolean
    endedSummary: unknown
    readyBefore: readonly boolean[]
    listed: { sessions: Record<string, unknown>; listUnanswered: readonly string[] }
  },
): Promise<void> {
  const complete = listIsWhole({
    endedRead: read.endedToo || read.endedSummary === null,
    readyBefore: read.readyBefore,
    unanswered: read.listed.listUnanswered,
  })
  return kept.prune(new Set(Object.keys(read.listed.sessions)), complete)
}

/** What a failed write or delete says, for the line and the log. */
function reasonOf(err: unknown): string {
  return err instanceof Error && err.message ? err.message : String(err)
}

/** Lets the kept recording go, logging a failure: the record may then come back after a restart. */
export function discardKept(kept: Pick<KeptRecording, 'discard'>): void {
  kept.discard().catch((err: unknown) => console.warn('[mobile] could not discard the kept recording', err))
}

/**
 * The composer's keeper (`useDictationCore`) over `kept`, for the session
 * `sessionId()` names: a failed recording is kept for it; only a
 * transcription that worked lets it go (and Discard, which the card calls
 * itself). A new take, an edit or leaving the session never do. A recording
 * the phone could not store is logged and handed to `unkept` with the
 * reason, so the line says it is lost instead of offering a Try again that
 * has nothing to send.
 */
export function sessionKeeper(
  kept: KeptRecording,
  sessionId: () => string | null,
  why: () => KeptWhy,
  unkept: (reason: string) => void = () => {},
): DictationKeeper {
  const mine = () => kept.current()?.sessionId === sessionId()
  return {
    keep: (wav) => {
      const id = sessionId()
      if (id === null) return
      kept.keep(id, wav, why()).catch((err: unknown) => {
        console.warn('[mobile] could not keep the recording', err)
        unkept(reasonOf(err))
      })
    },
    take: () => (mine() ? kept.take() : null),
    done: () => {
      if (mine()) discardKept(kept)
    },
    release: () => {},
  }
}

const capacitorIO: KeptIO = {
  getPref: async (key) => (await Preferences.get({ key })).value,
  setPref: (key, value) => Preferences.set({ key, value }),
  removePref: (key) => Preferences.remove({ key }),
  async writeFile(path, bytes) {
    await Filesystem.writeFile({ path, data: bytesToBase64(bytes), directory: Directory.Data, recursive: true })
  },
  async readFile(path) {
    try {
      const { data } = await Filesystem.readFile({ path, directory: Directory.Data })
      return typeof data === 'string' ? base64ToBytes(data) : new Uint8Array(await data.arrayBuffer())
    } catch {
      return null
    }
  },
  async deleteFile(path) {
    try {
      await Filesystem.deleteFile({ path, directory: Directory.Data })
    } catch {
      // Already gone.
    }
  },
}

export const keptRecording = createKeptRecording(capacitorIO)

/** What is kept, for the screens: the card and the resting mic follow it. */
export const useKeptRecording = create<{ kept: KeptMeta | null }>(() => ({ kept: keptRecording.current() }))
keptRecording.subscribe((kept) => useKeptRecording.setState({ kept }))
