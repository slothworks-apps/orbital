import { describe, expect, it, vi } from 'vitest'

vi.mock('@capacitor/filesystem', () => ({ Directory: { Data: 'DATA' }, Filesystem: {} }))
vi.mock('@capacitor/preferences', () => ({ Preferences: {} }))

import { createKeptRecording, pruneAfterResync, sessionKeeper, type KeptIO } from '../mobile/dictation/keptRecording'

/** The phone's storage as two maps that outlive any one `createKeptRecording`: what a restart keeps. */
function disk() {
  const prefs = new Map<string, string>()
  const files = new Map<string, Uint8Array>()
  const io: KeptIO = {
    getPref: async (key) => prefs.get(key) ?? null,
    setPref: async (key, value) => {
      prefs.set(key, value)
    },
    removePref: async (key) => {
      prefs.delete(key)
    },
    writeFile: async (path, bytes) => {
      files.set(path, bytes)
    },
    readFile: async (path) => files.get(path) ?? null,
    deleteFile: async (path) => {
      files.delete(path)
    },
  }
  return { io, prefs, files }
}

const wav = (n: number) => new Blob([new Uint8Array(n).fill(7)], { type: 'audio/wav' })
const bytesOf = async (blob: Blob | null) => (blob ? new Uint8Array(await blob.arrayBuffer()) : null)

describe('the kept recording', () => {
  it('survives a restart: what was kept is there again, for its session, after a fresh load', async () => {
    const { io } = disk()
    await createKeptRecording(io).keep('s1', wav(44 + 32_000))

    const after = createKeptRecording(io)
    const meta = await after.load()
    expect(meta).toMatchObject({ sessionId: 's1', seconds: 1 })
    expect(await bytesOf(await after.take())).toEqual(new Uint8Array(44 + 32_000).fill(7))
  })

  it('keeps only one: a second recording replaces the first, and the first file goes', async () => {
    const { io, files } = disk()
    const kept = createKeptRecording(io)
    await kept.keep('s1', wav(100))
    await kept.keep('s2', wav(200))
    expect(files.size).toBe(1)
    expect((await createKeptRecording(io).load())?.sessionId).toBe('s2')
  })

  it('discard removes the file and the record of it', async () => {
    const { io, files, prefs } = disk()
    const kept = createKeptRecording(io)
    await kept.keep('s1', wav(100))
    await kept.discard()
    expect(files.size).toBe(0)
    expect(prefs.size).toBe(0)
    expect(await kept.take()).toBeNull()
    expect(await createKeptRecording(io).load()).toBeNull()
  })

  it('a record whose file the phone lost reads as nothing kept', async () => {
    const { io, files } = disk()
    await createKeptRecording(io).keep('s1', wav(100))
    files.clear()
    const after = createKeptRecording(io)
    await after.load()
    expect(await after.take()).toBeNull()
    expect(after.current()).toBeNull()
  })

  it('tells its listeners what is kept as it changes', async () => {
    const { io } = disk()
    const kept = createKeptRecording(io)
    const seen: (string | null)[] = []
    kept.subscribe((meta) => seen.push(meta?.sessionId ?? null))
    await kept.keep('s1', wav(100))
    await kept.discard()
    expect(seen).toEqual(['s1', null])
  })
})

describe('a kept recording whose session is gone', () => {
  it('is dropped once a complete list no longer has its session, and kept while the list may be partial', async () => {
    const { io, files } = disk()
    const kept = createKeptRecording(io)
    await kept.keep('gone', wav(100))
    await kept.prune(new Set(['other']), false)
    expect(files.size).toBe(1)
    await kept.prune(new Set(['gone']), true)
    expect(files.size).toBe(1)
    await kept.prune(new Set(['other']), true)
    expect(files.size).toBe(0)
    expect(kept.current()).toBeNull()
  })

  it('survives a resync a ready Mac did not answer, or one read while a Mac was still coming up', async () => {
    const { io, files } = disk()
    const kept = createKeptRecording(io)
    await kept.keep('on-the-silent-mac', wav(100))
    const listed = (unanswered: string[]) => ({ sessions: { other: {} }, listUnanswered: unanswered })
    const resync = (read: { endedToo?: boolean; endedSummary?: unknown; readyBefore?: boolean[]; unanswered?: string[] }) =>
      pruneAfterResync(kept, {
        endedToo: read.endedToo ?? false,
        endedSummary: 'endedSummary' in read ? read.endedSummary : null,
        readyBefore: read.readyBefore ?? [true, true],
        listed: listed(read.unanswered ?? []),
      })
    await resync({ unanswered: ['mac-b'] })
    expect(files.size).toBe(1)
    await resync({ readyBefore: [true, false] })
    expect(files.size).toBe(1)
    // A summary of ENDED not read: the session may be in the fold.
    await resync({ endedSummary: { count: 3 } })
    expect(files.size).toBe(1)
    // Every Mac answered, every session sent: the session is gone.
    await resync({})
    expect(files.size).toBe(0)
  })

  it('is dropped by a resync that read the ENDED fold, when every Mac answered', async () => {
    const { io, files } = disk()
    const kept = createKeptRecording(io)
    await kept.keep('gone', wav(100))
    await pruneAfterResync(kept, {
      endedToo: true,
      endedSummary: { count: 3 },
      readyBefore: [true],
      listed: { sessions: { other: {} }, listUnanswered: [] },
    })
    expect(files.size).toBe(0)
  })

  it('a recording the phone cannot store is reported with its reason, and nothing is offered for Try again', async () => {
    const { io } = disk()
    io.writeFile = async () => {
      throw new Error('No space left on device')
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const kept = createKeptRecording(io)
      const unkept = vi.fn()
      sessionKeeper(kept, () => 's1', () => 'unreached', unkept).keep(wav(100))
      await vi.waitFor(() => expect(unkept).toHaveBeenCalledWith('No space left on device'))
      expect(kept.current()).toBeNull()
      expect(warn).toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })
})
