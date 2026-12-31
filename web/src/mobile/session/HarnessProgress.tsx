import { useState } from 'react'
import { createPortal } from 'react-dom'
import { isReadOnly } from '../../lib/types'
import { progress } from '../harness/gate'
import { StepsSheet } from '../harness/StepsSheet'
import { useHarness } from '../harness/useHarness'
import { SheetPresence } from '../ui'
import { Counter, CounterIcon } from './Counter'
import type { SlotProps } from './slot'

/**
 * Header row 2's first counter: the harness's step, "4/7", tapping into the
 * steps sheet (spec 2026-10-05-mobile-next § 1; canvas 89a). Reads before the
 * harness arrives from the snapshot's `harnessStep`; the sheet opens once the
 * harness is held.
 */
export function HarnessProgress({ session }: SlotProps) {
  const { harness, events } = useHarness(session.id)
  const [open, setOpen] = useState(false)
  if (isReadOnly(session)) return null
  const count = progress(harness, session)
  if (!count) return null

  return (
    <>
      <Counter label={`Harness steps, ${count.replace('/', ' of ')}`} open={open} disabled={!harness} onPress={() => setOpen(true)}>
        <CounterIcon kind="progress" />
        {count}
      </Counter>
      {/* Out of the header: a fixed sheet inside a clipped or transformed ancestor is cut away. */}
      {createPortal(
        <SheetPresence>
          {open && harness && (
            <StepsSheet sessionId={session.id} harness={harness} events={events} onDismiss={() => setOpen(false)} />
          )}
        </SheetPresence>,
        document.body,
      )}
    </>
  )
}
