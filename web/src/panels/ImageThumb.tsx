import { useState } from 'react'
import type { CSSProperties } from 'react'
import type { ImageRefEntry } from '../lib/types'
import { formatBytes } from '../lib/format'
import { useOrbital } from '../store/store'
import { MediaViewer } from './MediaViewer'
import { useImageUrl } from '../lib/images'
import { LOADER_FADE_MS, LOADING_SURFACE, MoonLoader } from '../ui/MoonLoader'
import { fileOpenHandlers, useFileMessage } from '../lib/fileOpen'

/**
 * One transcript image thumbnail (canvas 7a/7b/7d), clicking through to
 * the maximised media view (`MediaViewer`), opened on this image so the
 * reader can page on through the session's media. The box is reserved from the stored dimensions so decode
 * shifts nothing (7a acceptance); a pruned ref (`onerror`) swaps to the
 * NOT IN CACHE placeholder at the same footprint — housekeeping, not an
 * error, so no retry and nothing to click (7b-B).
 */

/** 7d: user-turn thumbs 120px tall, tool results 96px ("machinery reads
 * smaller than speech"), width capped at 86% of the 406px content column. */
const THUMB_HEIGHT_PX: Record<ThumbVariant, number> = {
  'user-solo': 120,
  user: 120,
  tool: 96,
  // Only the box of a wide thumb whose image carries no dimensions.
  'tool-wide': 96,
  // `Feature - Stop hook` 1g: inside a waiting message's dashed box.
  waiting: 138,
  // Its frame carries the box.
  picture: 0,
  'picture-tile': 0,
}
const THUMB_MAX_WIDTH_PX = 349


/**
 * `user-solo` — the thumbnail IS the bubble (image-only turn): bubble
 * corner geometry and the tag-hue border. `user` — under a text bubble:
 * neutral hairline, 8px radius. `tool` — inside an expanded tool row.
 * Only the solo turn borrows the hue; hue stays reserved for tags (7d).
 * `tool-wide` — the phone's image result under its tool row (canvas 10d):
 * the row's full width at the image's own aspect, with the ⤢ mark; only the
 * phone's tool-row seam (`PhoneToolRowContext`) asks for it.
 * `picture` — fills the frame of a picture the agent made (`PictureBlock`,
 * canvas 84d), the whole of it in view; `picture-tile` — cut to a square one.
 * `waiting` — inside the dashed box of a message waiting behind a hook.
 */
export type ThumbVariant = 'user-solo' | 'user' | 'tool' | 'tool-wide' | 'waiting' | 'picture' | 'picture-tile'

const FRAME_CLASSES: Record<ThumbVariant, string> = {
  'user-solo':
    'rounded-[12px_12px_4px_12px] border-[oklch(var(--tb-l)_var(--tb-c)_210_/_.3)] hover:border-[oklch(var(--tb-l)_var(--tb-c)_210_/_.6)]',
  user: 'rounded-lg border-line/18 hover:border-line/42',
  tool: 'rounded-[6px] border-line/12 hover:border-line/42',
  // canvas 10d
  'tool-wide': 'relative rounded-[8px] border-line/16',
  // `Feature - Stop hook` 1g: the waiting box's own border, 8px corners, not dimmed.
  waiting: 'rounded-[8px] border-accent/30 hover:border-accent/60',
  // The frame around it draws the hairline.
  picture: 'border-none',
  'picture-tile': 'border-none',
}

/** Where the frame's shape is not the image's own. */
const OBJECT_FIT: Partial<Record<ThumbVariant, string>> = { picture: 'object-contain', 'picture-tile': 'object-cover' }

/** The reserved box: stored dims scaled into the caps, never upscaled. */
function boxFor(image: ImageRefEntry, variant: ThumbVariant, widthCapPx?: number): CSSProperties {
  if (variant === 'picture' || variant === 'picture-tile') return { width: '100%', height: '100%' }
  if (variant === 'tool-wide') {
    return image.w && image.h
      ? { width: '100%', aspectRatio: `${image.w} / ${image.h}` }
      : { width: '100%', height: THUMB_HEIGHT_PX[variant] }
  }
  const capH = THUMB_HEIGHT_PX[variant]
  const capW = widthCapPx ?? THUMB_MAX_WIDTH_PX
  if (!image.w || !image.h) return { height: capH }
  const k = Math.min(capH / image.h, capW / image.w, 1)
  return { width: Math.round(image.w * k), height: Math.round(image.h * k) }
}

export interface ImageThumbProps {
  image: ImageRefEntry
  variant: ThumbVariant
  /** The media view's caption when the session's list holds no such image: its source label — `pasted image`, or the tool name. */
  source: string
  /** Two-up rows cap each thumb narrower (7a: 171px). */
  widthCapPx?: number
  /** The message it sits in, so the media view opens on this very item when the image recurs. */
  messageId?: string
  /** It arrived while the reader watched its place: it fades in even where its URL is known at once. */
  arrived?: boolean
}

/** Canvas 84d DONE. */
const ARRIVAL_FADE_MS = 200

export function ImageThumb({ image, variant, source, widthCapPx, messageId, arrived = false }: ImageThumbProps) {
  const [missing, setMissing] = useState(false)
  const [open, setOpen] = useState(false)
  const box = boxFor(image, variant, widthCapPx)
  const { url, failed, async: fadeIn, retry } = useImageUrl(image.ref, { thumb: true })
  const [loaded, setLoaded] = useState(false)
  // 10e2: the moon stays under the image until the image is opaque.
  const [covered, setCovered] = useState(false)
  // The phone's seam (`lib/fileOpen.ts`): configured, a press opens its own
  // viewer at this image of this message, and no `MediaViewer` is mounted.
  const routed = fileOpenHandlers()
  const fileMessage = useFileMessage()
  const sessionId = useOrbital((s) => s.ui.selectedId)

  if (missing) {
    return (
      <div
        style={box}
        className="flex flex-col items-center justify-center gap-1.5 rounded-[6px] border border-line/10 bg-space/60"
      >
        <span aria-hidden className="h-3.5 w-3.5 rounded-[3px] border border-ink-900/35" />
        <span className="font-mono fs-9 tracking-[0.1em] text-ink-900/50">
          NOT IN CACHE
        </span>
      </div>
    )
  }

  // The bytes did not arrive over the tunnel (9p): the box stays, and a tap asks again.
  if (failed) {
    return (
      <button
        type="button"
        onClick={retry}
        style={box}
        className="flex flex-col items-center justify-center gap-1.5 rounded-[6px] border border-line/10 bg-space/60"
      >
        <span aria-hidden className="h-3.5 w-3.5 rounded-[3px] border border-ink-900/35" />
        <span className="font-mono fs-9 tracking-[0.1em] text-ink-900/50">
          COULDN&apos;T LOAD · RETRY
        </span>
      </button>
    )
  }

  const caption = [
    source,
    image.w && image.h ? `${image.w}×${image.h}` : null,
    formatBytes(image.bytes),
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <>
      <button
        type="button"
        aria-label="Open image full size"
        onClick={() =>
          routed
            ? routed.open({ kind: 'ref', ref: image.ref, messageId: fileMessage?.messageId })
            : setOpen(true)
        }
        style={{ ...box, cursor: 'zoom-in' }}
        className={[
          'block overflow-hidden border p-0 transition-[border-color,box-shadow] duration-[160ms] ease-out',
          'hover:shadow-[0_0_0_3px_color-mix(in_oklab,_var(--color-accent)_12%,_transparent)]',
          'focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent/70',
          FRAME_CLASSES[variant],
          fadeIn ? 'relative' : '',
        ].join(' ')}
      >
        {/* Canvas 10e2: only bytes that arrive later — the phone's — wait under the moon. */}
        {fadeIn && !covered && (
          <span aria-hidden className="absolute inset-0" style={{ background: LOADING_SURFACE }}>
            <MoonLoader size={variant === 'tool-wide' ? 'row' : 'thumb'} />
          </span>
        )}
        {url && (
          <img
            src={url}
            alt=""
            loading="lazy"
            onError={() => setMissing(true)}
            onLoad={() => setLoaded(true)}
            onTransitionEnd={() => loaded && setCovered(true)}
            // The reserved box already carries the aspect ratio; unknown dims
            // fall back to the height cap and let the image size itself.
            className={['block h-full w-full', fadeIn ? 'relative' : '', OBJECT_FIT[variant] ?? ''].join(' ')}
            style={{
              ...((image.w && image.h) || variant in OBJECT_FIT ? {} : { width: 'auto', maxHeight: '100%' }),
              // Only bytes that arrived later fade in, over the moon (10e2); a URL known at first paint just shows.
              ...(fadeIn || arrived
                ? { opacity: loaded ? 1 : 0, transition: `opacity ${fadeIn ? LOADER_FADE_MS : ARRIVAL_FADE_MS}ms ease` }
                : {}),
            }}
          />
        )}
        {variant === 'tool-wide' && (
          // canvas 10d: the mark that says a press opens it full screen.
          <span
            aria-hidden
            className="absolute bottom-2 right-2 grid h-7 w-7 place-items-center rounded-[8px] bg-space/75 fs-13 text-ink-100"
          >
            ⤢
          </span>
        )}
      </button>
      {!routed && (
        <MediaViewer
          open={open}
          sessionId={sessionId}
          target={{ kind: 'ref', ref: image.ref, messageId }}
          fallbackCaption={caption}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}
