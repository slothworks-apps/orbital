import type { ChatMessage, ImageRefEntry } from './types'

/**
 * A picture the agent makes itself, as its block in the transcript needs it
 * (canvas 84d). Pure: `PictureBlock` draws it.
 */

export interface PictureCall {
  key: string
  toolUse: ChatMessage
  toolResult?: ChatMessage
}

/** `stopped`: the session ended or was stopped before the provider said what came of it. */
export type PictureState = 'making' | 'done' | 'failed' | 'stopped'

export interface Picture {
  key: string
  state: PictureState
  /** The file it was saved as. */
  name: string | null
  prompt: string | null
  startedAt: number | null
  endedAt: number | null
  /** Width by height: the picture's own once there is one, else the size asked for. */
  size: { w: number; h: number } | null
  image: ImageRefEntry | null
  /** The message the image is in. */
  messageId: string
  /** The provider's own words for why there is none. */
  reason: string | null
  /** There is none because the account's limit is reached; when it resets (ISO), where that is known. */
  limit: { resetsAt: string | null } | null
}

const time = (message: ChatMessage | undefined): number | null => {
  const at = message?.timestamp ? Date.parse(message.timestamp) : Number.NaN
  return Number.isNaN(at) ? null : at
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null)

/** The result knows better: some providers name the file and what was drawn only once it is there. */
function calledFor(toolUse: ChatMessage, toolResult: ChatMessage | undefined): Pick<Picture, 'name' | 'prompt'> {
  const path = text(toolResult?.picture?.path) ?? (toolUse.action?.kind === 'image' ? text(toolUse.action.path) : null)
  return {
    name: path?.split('/').at(-1) || null,
    prompt: text(toolResult?.picture?.prompt) ?? text((toolUse.toolInput as { prompt?: unknown } | null | undefined)?.prompt),
  }
}

/** The pictures of one call: one, or as many as it returned. `live`: the session can still finish it. */
export function picturesOf({ key, toolUse, toolResult }: PictureCall, live: boolean): Picture[] {
  const base = {
    key, ...calledFor(toolUse, toolResult), startedAt: time(toolUse), endedAt: time(toolResult),
    size: null, image: null, messageId: toolResult?.id ?? toolUse.id, reason: null, limit: null,
  }
  if (!toolResult) return [{ ...base, state: live ? 'making' : 'stopped' }]
  const images = toolResult.images ?? []
  if (images.length === 0) {
    // Orbital's own sentence only says that there is none, which the block says already.
    const reason = toolResult.saidBy === 'orbital' ? null : text(toolResult.text)
    return [{ ...base, state: 'failed', reason, limit: toolResult.picture?.limit ?? null }]
  }
  return images.map((image, i) => ({
    ...base,
    key: i === 0 ? key : `${key}:${i}`,
    state: 'done',
    size: image.w && image.h ? { w: image.w, h: image.h } : null,
    image,
  }))
}

/**
 * Whether a call belongs with those before it: it began while one of them was
 * still being made. Pictures made one after another keep a frame each, since
 * joining them would redraw one already on screen.
 */
export function madeTogether(earlier: readonly PictureCall[], next: PictureCall): boolean {
  const start = time(next.toolUse)
  return earlier.some((call) => {
    const end = time(call.toolResult)
    return !call.toolResult || (start !== null && end !== null && start < end)
  })
}

export function pictureSpanMs(pictures: readonly Picture[], now: number): number | null {
  const starts = pictures.flatMap((p) => p.startedAt ?? [])
  if (starts.length === 0) return null
  const making = pictures.some((p) => p.state === 'making')
  const ends = pictures.flatMap((p) => p.endedAt ?? [])
  if (!making && ends.length === 0) return null
  return Math.max(0, (making ? now : Math.max(...ends)) - Math.min(...starts))
}
