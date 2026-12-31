import { useState } from 'react'
import { tagColor } from '../../lib/types'
import { useOrbital } from '../../store/store'
import { moonCounts, moonCountsLabel } from '../subagents/model'
import { MoonsSheet, takeReturnToSheet } from '../subagents/MoonsSheet'
import { SheetPresence } from '../ui'
import { Counter, CounterIcon } from './Counter'
import type { SlotProps } from './slot'
import { primaryTag } from '../../lib/primaryTag'

/**
 * Header row 2, after the progress: how many subagents and background tasks
 * the session has, which opens SUBAGENTS & BACKGROUND TASKS (spec
 * 2026-10-05-mobile-next § 3; canvas 89a). Nothing when it has neither.
 */
export function MoonsChip({ session, offline }: SlotProps) {
  const tag = useOrbital((s) => primaryTag(session.tagIds, s.tags))
  const [open, setOpen] = useState(() => takeReturnToSheet(session.id))
  const tagHue = tag ? tagColor(tag.hue) : 'var(--state-neutral)'
  const counts = moonCounts(session.subagents, session.backgroundTasks ?? [])
  if (counts === null) return null

  return (
    <>
      <Counter label={moonCountsLabel(counts)} open={open} onPress={() => setOpen(true)}>
        {counts.subagents > 0 && (
          <>
            <CounterIcon kind="subagents" />
            {counts.subagents}
          </>
        )}
        {counts.tasks > 0 && (
          <>
            <CounterIcon kind="tasks" />
            {counts.tasks}
          </>
        )}
      </Counter>
      <SheetPresence>
        {open && <MoonsSheet session={session} tagHue={tagHue} offline={offline} onClose={() => setOpen(false)} />}
      </SheetPresence>
    </>
  )
}
