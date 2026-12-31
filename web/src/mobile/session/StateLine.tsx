import { swatch } from '../../lib/palette'
import { timeAgo } from '../../lib/format'
import { stateColor } from '../../lib/stateStyle'
import { sessionStateKey } from '../../lib/types'
import { useNow } from '../../lib/useNow'
import { CLOCK_TICK_MS } from '../constants'
import { Glyph } from '../screens/Glyph'
import { useMobile } from '../state'
import { useSessionAsOf } from '../useDevice'
import { headerState, type HeaderStateKind } from '../stateWords'
import type { SlotProps } from './slot'

/**
 * The neutral ink of the still states (canvas 89b): canvas 10k's limit wait, 10c's
 * reviewer and 10b's reopened step. Never amber — none of them asks anything.
 */
const NEUTRAL_INK: Record<Exclude<HeaderStateKind, 'plain' | 'gate'>, string> = {
  limit: swatch('ink-500', 0.85),
  reviewer: swatch('ink-500', 0.85),
  reopened: swatch('ink-500', 0.85),
}

const ASLEEP_INK = swatch('ink-500', 0.85)

/**
 * Header row 2, first: the state's mark and word (`stateWords.ts`), and on
 * a plain live state the age of the last activity. A gate's diamond and the
 * neutral states' hollow dot are still — no breathe, no pulse (canvas 10b,
 * 10k; `why-orbital`).
 */
export function StateLine({ session, offline }: SlotProps) {
  const asOf = useSessionAsOf(session.id)
  const reopenedStep = useMobile((s) =>
    s.composerIntent?.sessionId === session.id && s.composerIntent.intent.kind === 'reopen'
      ? s.composerIntent.intent.step
      : null,
  )
  const now = useNow(true, CLOCK_TICK_MS)
  const state = headerState({ session, offline, asOf, now, reopenedStep })
  const key = sessionStateKey(session)
  // 89b "Computer asleep": what it WAS is past, so it takes the still ink too.
  const wasPlain = offline && state.kind === 'plain'
  const ink = wasPlain ? ASLEEP_INK : state.kind === 'plain' || state.kind === 'gate' ? stateColor(key) : NEUTRAL_INK[state.kind]

  return (
    <span
      className="flex items-center gap-[7px] font-mono fs-10.5 tracking-[0.03em]"
      style={{ color: ink }}
    >
      {state.kind === 'plain' && !wasPlain ? (
        <Glyph session={session} offline={false} />
      ) : state.kind === 'gate' ? (
        // Canvas 10b: a 7 px square turned to a diamond, filled, still.
        <span
          aria-hidden
          className={['block h-[7px] w-[7px] shrink-0 rotate-45 rounded-[1.5px]', offline ? 'opacity-50' : ''].join(' ')}
          style={{ background: ink }}
        />
      ) : (
        // Canvas 10k, 10c, 89b asleep: a hollow 7 px dot, still.
        <span
          aria-hidden
          className="box-border block h-[7px] w-[7px] shrink-0 rounded-full border-[1.3px] border-ink-500/85"
        />
      )}
      {state.word}
      {/* Live, the last activity; offline, the word already says when. */}
      {state.age && session.lastAt !== null && <span>· {timeAgo(session.lastAt, now)}</span>}
    </span>
  )
}
