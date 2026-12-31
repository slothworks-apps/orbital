import { useState, type ReactNode } from 'react'
import type { ApiSession } from '../../lib/types'
import { useSessionMedia } from '../../store/media'
import { NEVER_ASKS_INK } from '../../ui/ModeMark'
import { UnlistedMode } from '../../ui/ModeReadout'
import { MembersChip } from '../crew/MembersChip'
import { useSessionMode } from '../details/ModePage'
import { SessionDetailsSheet } from '../details/SessionDetailsSheet'
import { ringGradient, type ContextReading } from '../limits/context'
import { NotesReadout } from '../notes/NotesSheet'
import { ProgressReadout } from '../progress/ProgressReadout'
import { SheetPresence } from '../ui'
import { TreesSheet } from '../where/TreesSheet'
import { HarnessProgress } from './HarnessProgress'
import { MoonsChip } from './MoonsChip'
import { StateLine } from './StateLine'
import { useContextReadout } from './useContextReadout'

/**
 * The header of an open session (spec
 * 2026-12-31-phone-session-details-design; canvas `Feature - Phone session
 * header` 89a, 89b). Row 1 says which session it is: back, the title that
 * opens Session details, the context ring. Row 2 says what it is doing: the
 * state, then the counters, each only while it counts something.
 *
 * Only the title is ever cut. The state and the counters never shrink: when
 * they do not fit side by side the counters take a line of their own.
 */
export function SessionHeader({
  session, whole = session, offline, onBack,
}: {
  session: ApiSession | undefined
  /** The session with the crew it leads, where `session` is the lead's own. */
  whole?: ApiSession
  offline: boolean
  onBack: () => void
}) {
  const back = (
    <button
      type="button"
      aria-label="Back to sessions"
      onClick={onBack}
      className="grid h-11 w-11 shrink-0 place-items-center rounded-[12px] fs-28 leading-none text-ink-200/85"
    >
      ‹
    </button>
  )
  // 9d opens a session ahead of its upsert.
  if (!session || !whole) {
    return (
      <div className="flex min-h-11 items-center px-1">
        {back}
        <h1 className="truncate fs-16.5 font-bold">Untitled session</h1>
      </div>
    )
  }
  return (
    <div className="px-1">
      <TitleRow session={session} whole={whole} offline={offline} back={back} />
      <div className="flex flex-wrap items-center pl-3">
        <span className="flex min-h-11 max-w-full flex-[1_0_auto] items-center">
          <StateLine session={session} offline={offline} />
        </span>
        <span className="ml-auto flex">
          <HarnessProgress session={session} offline={offline} />
          <ProgressReadout session={session} offline={offline} />
          <MoonsChip session={session} offline={offline} />
          <NotesReadout session={session} offline={offline} />
          <MembersChip session={whole} />
        </span>
      </div>
    </div>
  )
}

function TitleRow({ session, whole, offline, back }: { session: ApiSession; whole: ApiSession; offline: boolean; back: ReactNode }) {
  const [sheet, setSheet] = useState<'details' | 'trees' | null>(null)
  const context = useContextReadout(session)
  const mode = useSessionMode(session)
  const neverAsks = mode?.neverAsks ?? false
  // A mode this phone was not given (its provider's list not read yet) says its own word: no mark would read as "it asks".
  const unlisted = mode ? null : session.permissionMode
  // The details' Media tile needs to know whether there is any, before it
  // opens (canvas 24g, 24h B); a message that brings media asks again.
  useSessionMedia(session.id, false)
  const title = session.title || 'Untitled session'
  const close = () => setSheet(null)

  return (
    <>
      <div className="flex min-h-11 items-center">
        {back}
        <h1 className="flex min-w-0 flex-1">
          <button
            type="button"
            aria-label={`${title}, session details${neverAsks ? '. Skips every permission check.' : unlisted ? `. Permission mode ${unlisted.replace(/^\W+/, '')}.` : ''}`}
            aria-haspopup="dialog"
            aria-expanded={sheet === 'details'}
            onClick={() => setSheet('details')}
            className="flex min-h-11 min-w-0 flex-1 items-center gap-[7px] rounded-[9px] text-left"
          >
            <span className="min-w-0 truncate fs-16.5 font-bold text-ink-100">{title}</span>
            {neverAsks && <NeverAsksMark />}
            {unlisted && <UnlistedMode mode={unlisted} touch />}
            <span aria-hidden className="shrink-0 text-[10px] text-ink-500/85">▾</span>
          </button>
        </h1>
        {context.reading && <ContextRing reading={context.reading} onPress={context.open} offline={offline} />}
      </div>
      {context.sheet}
      <SheetPresence>
        {sheet === 'details' && (
          <SessionDetailsSheet
            session={session}
            whole={whole}
            offline={offline}
            context={context}
            onTrees={() => setSheet('trees')}
            onClose={close}
          />
        )}
      </SheetPresence>
      <SheetPresence>{sheet === 'trees' && <TreesSheet session={session} onClose={close} />}</SheetPresence>
    </>
  )
}

/** The one mode with a trace in the header: its dot in a ring (89b). Still. */
function NeverAsksMark() {
  return (
    <span
      aria-hidden
      className="box-border grid h-[15px] w-[15px] shrink-0 place-items-center rounded-full border-[1.4px]"
      style={{ borderColor: NEVER_ASKS_INK }}
    >
      <span className="block h-[7px] w-[7px] rounded-full" style={{ background: NEVER_ASKS_INK }} />
    </span>
  )
}

/** Canvas 89a: the ring's stroke, cut out of a filled disc. */
const RING_MASK = 'radial-gradient(farthest-side,transparent calc(100% - 3.6px),#000 calc(100% - 3px))'

/**
 * The context ring; its numbers are in Session details. It changes per turn
 * without animating. None without a known window: there is nothing to fill.
 */
function ContextRing({ reading, onPress, offline }: { reading: ContextReading; onPress?: () => void; offline: boolean }) {
  const ring = ringGradient(reading)
  if (!ring) return null
  const label = reading.percent === null ? 'Context not measured yet' : `Context ${reading.percent}% used`
  const disc = (
    <span
      aria-hidden
      className={['block h-[22px] w-[22px] rounded-full', offline ? 'opacity-70' : ''].join(' ')}
      style={{ background: ring, WebkitMask: RING_MASK, mask: RING_MASK }}
    />
  )
  const box = 'grid h-11 w-11 shrink-0 place-items-center rounded-[9px]'
  return onPress ? (
    <button type="button" aria-label={label} aria-haspopup="dialog" onClick={onPress} className={box}>{disc}</button>
  ) : (
    <span role="img" aria-label={label} className={box}>{disc}</span>
  )
}
