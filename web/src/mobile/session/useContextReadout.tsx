import { useState, type ReactNode } from 'react'
import { sessionHas } from '@orbital/shared/providers'
import type { ApiSession } from '../../lib/types'
import { useNow } from '../../lib/useNow'
import { useOrbital } from '../../store/store'
import { takeReport, useReportSource } from '../../store/takeContextReport'
import { useSessionModels } from '../../store/useProviders'
import { CLOCK_TICK_MS } from '../constants'
import { ContextSheet } from '../limits/ContextSheet'
import { contextReading, type ContextReading } from '../limits/context'
import { SheetPresence } from '../ui'

export interface ContextReadout {
  /** Null for a terminal session, whose context is never measured (spec 2026-10-05-mobile-next § 8 Decision 1). */
  reading: ContextReading | null
  /** Opens the report; undefined where none is to be had (canvas 84d). */
  open?: () => void
  /** The sheet `open` may raise, for the caller to render. */
  sheet: ReactNode
}

/**
 * How full a session's context is and what opens from it, shared by the
 * header's ring and the Context row of Session details. It opens the
 * session's `/context` report (canvas `Feature - Context report from the
 * read-out` 71e); the 10l facts sheet stays only where no report can be had.
 */
export function useContextReadout(session: ApiSession): ContextReadout {
  const models = useSessionModels(session)
  const learned = useOrbital((s) => s.contextWindows)
  const [open, setOpen] = useState(false)
  const source = useReportSource(session.id)
  const now = useNow(open, CLOCK_TICK_MS)
  const reading = contextReading(session, models, learned)
  if (!reading) return { reading: null, sheet: null }
  return {
    reading,
    open:
      source !== null ? () => void takeReport(session.id)
      : sessionHas(session, 'contextReport') ? () => setOpen(true)
      : undefined,
    sheet: (
      <SheetPresence>
        {open && (
          <ContextSheet session={session} reading={reading} models={models} now={now} onDismiss={() => setOpen(false)} />
        )}
      </SheetPresence>
    ),
  }
}
