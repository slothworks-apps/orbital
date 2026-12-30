import type { ChatMessage } from './types'

/**
 * The last page of the transcripts left behind, so a session shows what it
 * held at once on the way back while its file is read (spec
 * 2026-12-30-transcript-previews-design). Only ever drawn: the page that is
 * fetched replaces it whole.
 */
export type TranscriptPreviews = Readonly<Record<string, ChatMessage[]>>

/** How many sessions are kept; `0` keeps none. A setting of this device: the memory is this window's. */
export const TRANSCRIPT_PREVIEWS_KEY = 'transcript_previews'
export const TRANSCRIPT_PREVIEW_CHOICES = ['0', '5', '10', '20', '50'] as const
const DEFAULT_CHOICE = '10'

/** The server's default page: what the fetch that replaces a preview brings. */
export const TRANSCRIPT_PREVIEW_MESSAGES = 100

/** The stored choice, or the default for none and for one this version does not offer. */
export function transcriptPreviewChoice(settings: Record<string, string | undefined>): string {
  const stored = settings[TRANSCRIPT_PREVIEWS_KEY]
  return (TRANSCRIPT_PREVIEW_CHOICES as readonly (string | undefined)[]).includes(stored) ? stored! : DEFAULT_CHOICE
}

export function transcriptPreviewLimit(settings: Record<string, string | undefined>): number {
  return Number(transcriptPreviewChoice(settings))
}

/** At most `limit` of them, the ones left longest ago out first; the same object when nothing goes. */
export function trimPreviews(previews: TranscriptPreviews, limit: number): TranscriptPreviews {
  const entries = Object.entries(previews)
  return entries.length <= limit ? previews : Object.fromEntries(entries.slice(entries.length - limit))
}

/** With the session just left as the newest. A row still streaming is left out: its end would never come. */
export function withPreview(
  previews: TranscriptPreviews, id: string, messages: readonly ChatMessage[], limit: number,
): TranscriptPreviews {
  const { [id]: _before, ...rest } = previews
  const page = messages.filter((m) => !m.partial).slice(-TRANSCRIPT_PREVIEW_MESSAGES)
  return trimPreviews(page.length > 0 ? { ...rest, [id]: page } : rest, limit)
}

/** What to draw until the history is seated: the preview, then what arrived live since the session was opened. */
export function previewed(preview: readonly ChatMessage[], live: readonly ChatMessage[]): ChatMessage[] {
  const held = new Set(preview.map((m) => m.id))
  return [...preview, ...live.filter((m) => !held.has(m.id))]
}
