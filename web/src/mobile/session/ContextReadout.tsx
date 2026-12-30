import { sessionHas } from '@orbital/shared/providers'
import { useState } from 'react'
import { useNow } from '../../lib/useNow'
import { useOrbital } from '../../store/store'
import { useSessionModels } from '../../store/useProviders'
import { takeReport, useReportSource } from '../../store/takeContextReport'
import { CLOCK_TICK_MS } from '../constants'
import { ContextSheet } from '../limits/ContextSheet'
import { contextReading, readoutLines, ringGradient } from '../limits/context'
import { SheetPresence } from '../ui'
import type { SlotProps } from './slot'

/** Canvas 10k: the ring's stroke, cut out of a filled disc. */
const RING_MASK = 'radial-gradient(farthest-side,transparent calc(100% - 3px),#000 calc(100% - 2.5px))'

/**
 * Header row 1, after the title: "used / window" and its ring (spec
 * 2026-10-05-mobile-next § 5; canvas 10k). A tap opens the session's
 * `/context` report sheet (canvas `Feature - Context report from the
 * read-out` 71e); the 10l facts sheet stays only where no report can be had.
 * It changes per turn without animating. Absent for a terminal session,
 * whose context is never measured (spec § 8 Decision 1).
 */
export function ContextReadout({ session, offline }: SlotProps) {
  const models = useSessionModels(session)
  const learned = useOrbital((s) => s.contextWindows)
  const [open, setOpen] = useState(false)
  const reportSource = useReportSource(session.id)
  const now = useNow(open, CLOCK_TICK_MS)
  const reading = contextReading(session, models, learned)
  if (!reading) return null

  // Canvas 84d: no report is to be had of this session, so there is nothing to press.
  const plain = reportSource === null && !sessionHas(session, 'contextReport')
  const lines = readoutLines(reading)
  const ring = ringGradient(reading)

  const Root = plain ? 'div' : 'button'

  return (
    <>
      <Root
        {...(plain
          ? { role: 'group' }
          : {
              type: 'button' as const,
              onClick: () => (reportSource !== null ? void takeReport(session.id) : setOpen(true)),
            })}
        aria-label="Context used"
        // canvas 10k: dimmed while the Mac sleeps — the number is the last sync's.
        className={['flex h-11 shrink-0 items-center gap-[7px] px-1', offline ? 'opacity-70' : ''].join(' ')}
      >
        <span className="flex flex-col items-end font-mono leading-[1.2]">
          <span className="fs-11 text-ink-100">{lines.used}</span>
          {lines.window && <span className="fs-9.5 text-ink-900/55">{lines.window}</span>}
        </span>
        {ring && (
          <span
            aria-hidden
            className="block h-[18px] w-[18px] rounded-full"
            style={{ background: ring, WebkitMask: RING_MASK, mask: RING_MASK }}
          />
        )}
      </Root>
      <SheetPresence>
        {open && (
          <ContextSheet session={session} reading={reading} models={models} now={now} onDismiss={() => setOpen(false)} />
        )}
      </SheetPresence>
    </>
  )
}
