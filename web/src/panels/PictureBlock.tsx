import { useRef, type ReactNode } from 'react'
import { formatElapsed } from '../lib/compaction'
import { FileMessageContext, fileOpenHandlers } from '../lib/fileOpen'
import { formatToolDuration } from '../lib/format'
import { formatResetCell } from '../lib/limits'
import { LIMITS_PATH, limitsPathFor } from '../limits/route'
import { useUsedUpWindow } from '../limits/usedUp'
import { pictureSpanMs, picturesOf, type Picture, type PictureCall } from '../lib/pictures'
import { useNow } from '../lib/useNow'
import { ImageThumb } from './ImageThumb'

/** Canvas 84d GENERATING, for a call that does not say what size it asked for. */
const DEFAULT_SIZE = { w: 3, h: 2 }

/** The tallest a frame gets: an upright picture at the width the canvas draws the panel. A wider panel does not grow it. */
const MAX_HEIGHT_PX = 610

/** The hairline lies over the picture, so that the frame is the picture's shape to the pixel. */
const FRAME =
  'relative overflow-hidden bg-space/45 after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:border after:border-line/18 has-[button:hover]:after:border-line/42'

export interface PictureBlockProps {
  /** One call, or several the agent had going at once. */
  calls: readonly PictureCall[]
  /** The session can still finish a call without a result. */
  live: boolean
  /** The provider, as its own words for a failure are introduced. */
  providerName: string
  /** The session's profile (`sessionProfile`), whose limit it is that runs out. */
  profile?: string | null
}

/**
 * The pictures the agent made itself (canvas 84d PICTURES CODEX MAKES). A
 * frame takes the picture's place as soon as the call is there and keeps its
 * shape when the picture arrives, so the transcript below never moves. Only a
 * failure folds it, to the provider's own words; one of several, under the rest.
 */
export function PictureBlock({ calls, live, providerName, profile = null }: PictureBlockProps) {
  const pictures = calls.flatMap((call) => picturesOf(call, live))
  // What was here while its picture was being made: it keeps its shape, and the picture fades in.
  const watched = useRef(new Map<string, { w: number; h: number }>())
  for (const p of pictures) {
    if (p.state === 'making') watched.current.set(p.key, p.size ?? DEFAULT_SIZE)
  }

  const framed = pictures.filter((p) => p.state === 'making' || p.state === 'done')
  const notMade = pictures
    .filter((p) => !framed.includes(p))
    .map((p) => <NotMade key={p.key} picture={p} oneOf={pictures.length} providerName={providerName} profile={profile} />)
  if (framed.length === 0) return <div className="flex flex-col gap-1.5">{notMade}</div>
  const [first] = pictures

  const single = pictures.length === 1
  const size = watched.current.get(first.key) ?? first.size ?? DEFAULT_SIZE
  return (
    <div data-picture-block className="flex flex-col gap-[7px]">
      <div className="flex items-center gap-2 whitespace-nowrap font-mono fs-11 text-ink-900/75">
        <span className="text-ink-100">Image</span>
        {single ? first.name && <span className="min-w-0 truncate">· {first.name}</span> : `· ${pictures.length} images`}
        <span aria-hidden className="flex-1" />
        <Facts pictures={pictures} />
      </div>
      {single ? (
        <div
          className={`${FRAME} w-full rounded-[9px]`}
          style={{ aspectRatio: `${size.w} / ${size.h}`, maxWidth: Math.round((MAX_HEIGHT_PX * size.w) / size.h) }}
        >
          <Made picture={first} variant="picture" arrived={watched.current.has(first.key)}>
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-[7px] px-[30px] text-center fs-12 leading-[1.5] text-ink-600/80 [text-wrap:pretty]">
              <span className="font-mono fs-11.5 text-ink-500/90">
                generating
                <TimeSoFar pictures={pictures} lead=" · " />
              </span>
              {first.prompt && <span className="line-clamp-4">{first.prompt}</span>}
            </div>
          </Made>
        </div>
      ) : (
        <div className="grid grid-cols-3 gap-1.5">
          {inOrderOfArrival(framed).map((p) => (
            <div key={p.key} title={p.prompt ?? undefined} className={`${FRAME} aspect-square w-full rounded-[7px]`}>
              <Made picture={p} variant="picture-tile" arrived={watched.current.has(p.key)}>
                <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 p-2 text-center">
                  <span className="font-mono fs-10.5 text-ink-500/85">generating</span>
                  {p.prompt && <span className="line-clamp-4 fs-11 leading-[1.4] text-ink-600/80 [overflow-wrap:anywhere]">{p.prompt}</span>}
                </span>
              </Made>
            </div>
          ))}
        </div>
      )}
      {notMade}
    </div>
  )
}

/** Tiles fill in the order the pictures arrive, so an empty one is never left between two. */
function inOrderOfArrival(pictures: readonly Picture[]): Picture[] {
  return [...pictures].sort((a, b) => (a.endedAt ?? Infinity) - (b.endedAt ?? Infinity) || 0)
}

function Made({ picture, variant, arrived, children }: {
  picture: Picture
  variant: 'picture' | 'picture-tile'
  arrived: boolean
  /** What the frame holds until the picture is there. */
  children: ReactNode
}) {
  if (!picture.image) return children
  const { image, messageId } = picture
  return (
    <FileMessageContext.Provider value={fileOpenHandlers() ? { messageId, images: [{ kind: 'ref', ref: image.ref, image }] } : null}>
      <div className="absolute inset-0">
        <ImageThumb image={image} messageId={messageId} variant={variant} source={picture.name ?? 'Image'} arrived={arrived} />
      </div>
    </FileMessageContext.Provider>
  )
}

/** The right end of the head: a picture's size and how long it took, or how many of several are there and for how long. */
function Facts({ pictures }: { pictures: readonly Picture[] }) {
  const [first] = pictures
  const making = pictures.some((p) => p.state === 'making')
  const span = making ? undefined : formatToolDuration(pictureSpanMs(pictures, 0) ?? undefined)
  if (pictures.length === 1) {
    const facts = [first.image && first.size ? `${first.size.w} × ${first.size.h}` : null, span]
    return <span>{facts.filter(Boolean).join(' · ')}</span>
  }
  const done = pictures.filter((p) => p.state === 'done').length
  return (
    <span>
      {done < pictures.length && `${done} of ${pictures.length}`}
      {making ? <TimeSoFar pictures={pictures} lead=" · " /> : [done < pictures.length ? ' ' : null, span].filter(Boolean).join('· ')}
    </span>
  )
}

/** Counts up by itself, so that the block around it is not drawn again each second. */
function TimeSoFar({ pictures, lead }: { pictures: readonly Picture[]; lead: string }) {
  const span = pictureSpanMs(pictures, useNow(true))
  return span === null ? null : <span className="tabular-nums">{lead + formatElapsed(span)}</span>
}

function LimitsLink({ profile }: { profile: string | null }) {
  const open = fileOpenHandlers()?.openLimits
  const look = 'flex-none whitespace-nowrap font-mono fs-11 text-sky hover:text-sky-soft'
  return open ? (
    // A thumb's height, reaching into the row's own padding.
    <button type="button" onClick={open} className={`${look} -my-2.5 flex min-h-11 items-center`}>
      limits ›
    </button>
  ) : (
    <a href={profile ? limitsPathFor(profile) : LIMITS_PATH} className={`${look} no-underline`}>
      limits ›
    </a>
  )
}

/** Canvas 84d FAILED and OUT OF LIMIT. In no alarm colour: the agent goes on, and usually tries again. */
function NotMade({ picture, oneOf, providerName, profile }: { picture: Picture; oneOf: number; providerName: string; profile: string | null }) {
  const usedUp = useUsedUpWindow(profile, picture.limit?.resetsAt ?? null)
  // Alone, the transcript around it says which picture it was.
  const which = oneOf > 1 ? (picture.name ?? picture.prompt) : null
  return (
    <div data-picture-failed className="flex items-center gap-3 rounded-[9px] border border-line/16 bg-space/45 px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="flex gap-1.5 whitespace-nowrap fs-12.5 text-ink-600/80">
          <span className="font-semibold text-ink-100">Image not generated</span>
          {which && <span title={which} className="min-w-0 truncate">· {which}</span>}
        </div>
        {(picture.limit || picture.reason) && (
          <div className="mt-[3px] fs-12 leading-[1.45] text-ink-600/80 [overflow-wrap:anywhere] [text-wrap:pretty]">
            {picture.limit
              ? `The ${usedUp ?? 'limit'} of this ${providerName} account is used up.${picture.limit.resetsAt ? ` Resets ${formatResetCell(picture.limit.resetsAt)}.` : ''}`
              : `${providerName}: “${picture.reason}”`}
          </div>
        )}
      </div>
      {picture.limit && <LimitsLink profile={profile} />}
    </div>
  )
}
