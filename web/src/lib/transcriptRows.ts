import type { SessionEvent } from '../store/store'
import type { ChatMessage } from './types'

/**
 * How a held transcript takes what its `session:<id>` topic delivers, apart
 * from what only an open session has (its own sent turns, a harness). Shared
 * by the store's transcripts and a crew member's (`store/crew.ts`). Each
 * returns the array it was given when nothing changed.
 */

/** Where the next `delta` of each streaming row should start, by row id. */
export type StreamEnds = Record<string, number>

type Delta = Extract<SessionEvent, { event: 'delta' }>

function put(rows: ChatMessage[], at: number, row: ChatMessage): ChatMessage[] {
  const updated = rows.slice()
  updated[at] = row
  return updated
}

/**
 * `rows` with the message in the place of the row already held under its id:
 * the streamed twin of the block, or the same message delivered twice, which
 * changes nothing. Null when none is held.
 */
export function replacedRow(rows: ChatMessage[], message: ChatMessage, ends: StreamEnds): ChatMessage[] | null {
  const at = rows.findIndex((m) => m.id === message.id)
  if (at < 0) return null
  if (!rows[at].partial) return rows
  delete ends[message.id]
  return put(rows, at, message)
}

export function withDelta(rows: ChatMessage[], delta: Delta, ends: StreamEnds): ChatMessage[] {
  const at = rows.findIndex((m) => m.id === delta.id)
  const end = ends[delta.id]
  if (at < 0) {
    // A row not seen yet: the block's first delta, or a join mid-stream
    // (offset ahead of zero), in which case the row starts at the tail that
    // can be seen and the complete block fills in the rest.
    ends[delta.id] = delta.offset + delta.text.length
    return [
      ...rows,
      {
        id: delta.id,
        role: delta.role,
        text: delta.text,
        timestamp: new Date().toISOString(),
        partial: true,
        ...(delta.model ? { model: delta.model } : {}),
      },
    ]
  }
  const row = rows[at]
  // Behind the row: the same delta delivered twice. Not a partial row: the
  // block has already landed complete, and nothing may grow it.
  if (!row.partial || end === undefined || delta.offset < end) return rows
  ends[delta.id] = delta.offset + delta.text.length
  return put(rows, at, { ...row, text: (row.text ?? '') + delta.text })
}

/**
 * A row still partial when the turn ends keeps its streamed text as final:
 * the complete block never claimed it, and the file has the same words
 * (spec: 2026-09-24-streaming-output-design § 1).
 */
export function withStreamsClosed(rows: ChatMessage[], ends: StreamEnds): ChatMessage[] {
  if (!rows.some((m) => m.partial)) return rows
  return rows.map((m) => {
    if (!m.partial) return m
    delete ends[m.id]
    const { partial: _partial, ...final } = m
    return final
  })
}

/** Lets go of the stream bookkeeping of whatever partial rows `rows` holds. */
export function forgetStreams(rows: readonly ChatMessage[], ends: StreamEnds): void {
  for (const m of rows) if (m.partial) delete ends[m.id]
}
