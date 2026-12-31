import { isReadOnly } from '../../lib/types'
import { Counter, CounterIcon } from '../session/Counter'
import type { SlotProps } from '../session/slot'
import { sessionSupports } from '../version'
import { figureOf } from './figure'
import { openProgressSheet, useProgressSheetOpen } from './ProgressSheet'

/**
 * Header row 2, where a harness shows its step: the progress list's "3/7",
 * which opens the list's sheet (canvas 89a). Only while the session has a
 * list the Mac serves and no harness leads: once one is attached the list is
 * frozen and the place is the harness's (`HarnessProgress`).
 */
export function ProgressReadout({ session }: SlotProps) {
  const open = useProgressSheetOpen(session.id)
  const supported = sessionSupports('progressList', session.id)
  const figure = session.progress
  if (!supported || !figure || figure.frozen || session.harnessStep || isReadOnly(session)) return null

  return (
    <Counter label={`Progress, ${figure.done} of ${figure.total}`} open={open} onPress={() => openProgressSheet(session.id)}>
      <CounterIcon kind="progress" />
      {figureOf(figure)}
    </Counter>
  )
}
