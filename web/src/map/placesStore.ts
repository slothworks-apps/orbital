import { noPlaces, type SavedPlaces } from './ownPlaces'

/**
 * Where the planets stood, kept in this browser (on a desktop, in the app's
 * window) between launches: enough while planets with places of their own are
 * an experiment. Promoted, they go to the server (spec
 * 2027-01-01-places-on-the-map-design § Where places are stored).
 */

const KEY = 'orbital.map-places'
/** Long enough to take a burst of changes as one write. */
const WRITE_AFTER_MS = 400

let pending: SavedPlaces | null = null
let timer: ReturnType<typeof setTimeout> | undefined

const isPoint = (p: unknown): p is { x: number; y: number } =>
  typeof p === 'object' && p !== null && Number.isFinite((p as { x: unknown }).x) && Number.isFinite((p as { y: unknown }).y)

/** What is stored, or nothing: a value that does not read leaves the map to lay itself out. */
export function parsePlaces(text: string | null): SavedPlaces {
  const places = noPlaces()
  try {
    const read = JSON.parse(text ?? 'null') as Partial<SavedPlaces> | null
    if (typeof read?.sizing === 'string') places.sizing = read.sizing
    for (const [id, tag] of Object.entries(read?.tags ?? {})) {
      if (isPoint(tag) && (tag.anchor === null || isPoint(tag.anchor))) places.tags[id] = tag
    }
    for (const [id, body] of Object.entries(read?.bodies ?? {})) {
      if (isPoint(body) && Number.isInteger(body.tagId)) places.bodies[id] = { ...body, placed: body.placed === true }
    }
  } catch {
    return noPlaces()
  }
  return places
}

export function loadPlaces(): SavedPlaces {
  // What the map being replaced has not written yet.
  flush()
  return parsePlaces(globalThis.localStorage?.getItem(KEY) ?? null)
}

export function savePlaces(places: SavedPlaces): void {
  pending = places
  timer ??= setTimeout(flush, WRITE_AFTER_MS)
}

/** Forgets every place, so the map lays itself out afresh. */
export function forgetPlaces(): void {
  clearTimeout(timer)
  timer = undefined
  pending = null
  globalThis.localStorage?.removeItem(KEY)
}

function flush(): void {
  clearTimeout(timer)
  timer = undefined
  if (!pending) return
  const text = JSON.stringify(pending)
  pending = null
  try {
    globalThis.localStorage?.setItem(KEY, text)
  } catch {
    // Full or refused: the places hold until the app closes.
  }
}

globalThis.addEventListener?.('pagehide', flush)
