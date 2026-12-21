import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { create } from 'zustand'
import { stepNumbersOf, type AlertMoment } from '@orbital/shared/alerts'
import { armedAlertShown } from '../../lib/experimental'
import { isReadOnly, type ApiSession, type SessionHarness } from '../../lib/types'
import { useSessionAlert, type SessionAlertHook } from '../../lib/useSessionAlert'
import { useOrbital } from '../../store/store'
import { BellGlyph } from '../../ui/BellGlyph'
import { CloseGlyph } from '../../ui/UtilityButton'
import { useHarness } from '../harness/useHarness'
import { askForNotifications } from '../platform/push'
import type { SlotProps } from '../session/slot'
import { BottomSheet, SheetPresence } from '../ui'
import { sessionSupports } from '../version'
import { armedChipText } from '../../lib/alertWords'

/**
 * The session's bell on the phone (spec 2026-12-21-armed-alert-design § 1,
 * § Phone; canvas `Feature - Armed alert` 81f): the 44 px bell in the
 * header, what still waits at the right end of the status row, and the
 * sheet either opens. The armed set is the Mac's; this only shows and
 * changes it (`useSessionAlert`).
 */

const useAlertSheet = create<{ sessionId: string | null }>(() => ({ sessionId: null }))

function openAlertSheet(sessionId: string): void {
  useAlertSheet.setState({ sessionId })
}

function closeAlertSheet(): void {
  useAlertSheet.setState({ sessionId: null })
}

/**
 * Whether the phone offers this session's bell: a session Orbital runs, on a
 * Mac that serves armed alerts (`MAC_FEATURES.armedAlert`), with Labs on
 * there — the Mac sends `alert` only then.
 */
export function useOffersAlert(session: ApiSession): boolean {
  const shown = useOrbital((s) => armedAlertShown(s.settings, session.alert))
  return shown && !isReadOnly(session) && sessionSupports('armedAlert', session.id)
}

/**
 * The phone's question for the notification permission, asked when the user
 * arms something here — never at launch, never when it rings. Asked once:
 * a refusal stands, arming still works (the Mac rings), and nothing nags.
 */
export function askOnArm(): void {
  void askForNotifications()
}

/** Arms or disarms one moment from the phone, asking for the permission when it arms. */
export function toggleFromPhone(alert: SessionAlertHook, moment: AlertMoment): void {
  if (!alert.isArmed(moment)) askOnArm()
  void alert.toggle(moment)
}


/** The checklist the session follows, when it follows one. */
export function useChecklist(sessionId: string): SessionHarness | null {
  return useHarness(sessionId).harness
}

/** 81f THE BELL: header row 1, between the title and ⋯. Filled while something is armed. */
export function AlertBell({ session }: SlotProps) {
  const offered = useOffersAlert(session)
  const { armed } = useSessionAlert(offered ? session.id : undefined)
  const open = useAlertSheet((s) => s.sessionId === session.id)
  if (!offered) return null
  const isArmed = armed.length > 0
  return (
    <button
      type="button"
      aria-label={isArmed ? 'Alert armed: change it' : 'Ring once when…'}
      aria-haspopup="dialog"
      onClick={() => openAlertSheet(session.id)}
      className={[
        // 81f: 44 px, 12 px corners; pressed fill while the sheet is open; full ink when armed.
        'grid h-11 w-11 shrink-0 place-items-center rounded-[12px]',
        open ? 'bg-line/14' : '',
        isArmed || open ? 'text-ink-100' : 'text-ink-200/82',
      ].join(' ')}
    >
      <BellGlyph armed={isArmed} size={16} />
    </button>
  )
}

/** The narrowest the armed readout's words are still worth showing, in px. */
const READOUT_WORDS_MIN = 56

/**
 * 81f ARMED: what still waits, at the right end of the status row (where
 * "3 notes ›" sits), a 44 px target; only while something is armed.
 */
export function ArmedReadout({ session }: SlotProps) {
  const offered = useOffersAlert(session)
  const harness = useChecklist(session.id)
  const { armed } = useSessionAlert(offered ? session.id : undefined)
  // A row that also holds the checklist, the model and the mode leaves the
  // words a few pixels: two letters and an ellipsis say nothing, so below
  // `READOUT_WORDS_MIN` the bell stands alone. Measured, because what else
  // is in the row is not this component's to know.
  const wordsRef = useRef<HTMLSpanElement | null>(null)
  const [cramped, setCramped] = useState(false)
  const shown = offered && armed.length > 0
  useLayoutEffect(() => {
    const el = wordsRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const measure = () => setCramped(el.clientWidth < READOUT_WORDS_MIN && el.scrollWidth > el.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [shown])
  if (!shown) return null
  const words = armedChipText(armed, harness ? stepNumbersOf(harness.steps) : undefined)
  return (
    <button
      type="button"
      aria-label={`Alert armed: ${words}`}
      aria-haspopup="dialog"
      onClick={() => openAlertSheet(session.id)}
      className="flex h-11 min-w-0 shrink items-center"
    >
      {/* 81f: 36 px tall inside the row's 44, 12 px sides, 250 px at most. */}
      <span className="mr-0.5 flex h-9 min-w-0 max-w-[250px] items-center gap-[7px] rounded-[10px] px-3 fs-13 font-semibold text-ink-100">
        <span className="flex shrink-0">
          <BellGlyph armed size={12} />
        </span>
        {/* Once cramped it stays so until the readout is shown afresh. */}
        <span ref={wordsRef} className={`min-w-0 truncate ${cramped ? 'invisible w-0' : ''}`}>
          {words}
        </span>
        <span aria-hidden className="shrink-0 text-ink-900/60">
          ›
        </span>
      </span>
    </button>
  )
}

/** The session screen's bell sheet, while it is open for this session. */
export function AlertSheetHost({ session }: { session: ApiSession }) {
  const open = useAlertSheet((s) => s.sessionId === session.id)
  const offered = useOffersAlert(session)
  // Leaving the session closes it: coming back opens the transcript, not the sheet.
  useEffect(() => closeAlertSheet, [session.id])
  return <SheetPresence>{open && offered ? <AlertSheet session={session} /> : null}</SheetPresence>
}

/** Steps as the sheet numbers them: "01". */
const pad = (n: number) => String(n).padStart(2, '0')

/**
 * 81f THE SHEET: the Mobile next sheet with 52 px rows for "stops" and "the
 * checklist" and 44 px step rows, each with its 20 px bell column. A tap
 * toggles and the sheet stays until it is swiped down; "Don't ring" clears
 * the set. Without a checklist, the first row and a line on where the rest
 * come from. Done steps cannot be picked; the current one says "now".
 */
function AlertSheet({ session }: { session: ApiSession }) {
  const harness = useChecklist(session.id)
  const alert = useSessionAlert(session.id, harness?.steps)
  const total = harness?.steps.length ?? 0
  const stop: AlertMoment = { kind: 'stop' }
  const checklist: AlertMoment = { kind: 'checklist' }

  return (
    <BottomSheet label="Ring once when" onDismiss={closeAlertSheet} swipeToDismiss>
      {/* BottomSheet's `menu` variant pads its panel px-2.5; -mx-2.5 lets the footer's hairline run edge to edge. */}
      <div className="-mx-2.5 flex max-h-[calc(100dvh-120px)] flex-col">
        <div className="shrink-0 px-[18px] pb-2 pt-0.5 font-mono fs-10 tracking-[0.18em] text-ink-900/60">RING ONCE WHEN</div>
        <div data-sheet-scroll className="flex min-h-0 flex-col gap-0.5 overflow-y-auto overscroll-contain px-1.5">
          <MomentRow
            label="It stops working"
            desc="goes idle, needs input or ends"
            on={alert.isArmed(stop)}
            busy={alert.busy}
            onTap={() => toggleFromPhone(alert, stop)}
          />
          {harness && total > 0 && (
            <>
              <div className="px-3 pb-1 pt-2.5 font-mono fs-9.5 tracking-[0.16em] text-ink-900/45">IT FINISHES A STEP</div>
              {harness.steps.map((step, i) => {
                const status = harness.state[i]?.status ?? 'pending'
                const done = status === 'done'
                const now = status === 'active' || status === 'awaiting_approval'
                const moment: AlertMoment = { kind: 'step', stepId: step.id }
                const on = !done && alert.isArmed(moment)
                return (
                  <button
                    key={step.id}
                    type="button"
                    aria-pressed={on}
                    aria-label={done ? `Step ${i + 1}, already done` : `Ring once when step ${i + 1} is done`}
                    disabled={done || alert.busy}
                    onClick={() => toggleFromPhone(alert, moment)}
                    className={[
                      // 81f: 44 px rows; bell, marker, number, title, now/done.
                      'grid min-h-11 w-full grid-cols-[20px_10px_20px_minmax(0,1fr)_auto] items-center gap-2.5 rounded-[12px] px-3 py-0.5 text-left text-ink-100',
                      on ? 'bg-line/8' : '',
                    ].join(' ')}
                  >
                    <span className={['flex', done ? 'invisible' : '', on ? 'text-ink-100' : 'text-ink-900/60'].join(' ')}>
                      <BellGlyph armed={on} size={16} />
                    </span>
                    <StepMarker gate={step.mode === 'gate'} done={done} now={now} />
                    <span className="font-mono fs-11 text-ink-900/60">{pad(i + 1)}</span>
                    <span
                      className={[
                        'truncate fs-14',
                        done ? 'text-ink-900/45' : on || now ? 'text-ink-100' : 'text-ink-200/82',
                      ].join(' ')}
                    >
                      {step.title}
                    </span>
                    <span className="font-mono fs-10.5 text-ink-900/60">
                      {now ? <span className="text-accent">now</span> : done ? 'done' : null}
                    </span>
                  </button>
                )
              })}
              <Divider />
              <MomentRow
                label="It finishes the checklist"
                desc={`${harness.name} · rings after step ${pad(total)}`}
                on={alert.isArmed(checklist)}
                busy={alert.busy}
                onTap={() => toggleFromPhone(alert, checklist)}
              />
            </>
          )}
          {alert.armed.length > 0 && (
            <>
              <Divider />
              <button
                type="button"
                disabled={alert.busy}
                onClick={() => void alert.clear()}
                className="grid min-h-13 w-full grid-cols-[20px_minmax(0,1fr)] items-center gap-3 px-3 text-left text-ink-100"
              >
                <span className="grid place-items-center text-ink-900/60">
                  <CloseGlyph size="sheet" />
                </span>
                <span className="fs-15 font-semibold">Don’t ring</span>
              </button>
            </>
          )}
          {!harness && (
            <p className="py-1.5 pl-11 pr-3 fs-13 leading-[1.5] text-pretty text-ink-900/60">
              Steps and the checklist can be picked when the session follows a harness checklist.
            </p>
          )}
        </div>
        {/* Rings on the Mac and on every paired phone, so it names no device. */}
        <div className="mt-2 shrink-0 border-t border-line/10 px-[18px] pb-1 pt-2.5 font-mono fs-10.5 text-ink-900/45">
          each rings once, then clears
        </div>
      </div>
    </BottomSheet>
  )
}

/** 81f: a 52 px row — the 20 px bell column, the label over its mono line. */
function MomentRow({ label, desc, on, busy, onTap }: { label: string; desc: ReactNode; on: boolean; busy: boolean; onTap: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={busy}
      onClick={onTap}
      className={[
        'grid min-h-13 w-full grid-cols-[20px_minmax(0,1fr)] items-center gap-3 rounded-[12px] px-3 py-1.5 text-left text-ink-100',
        on ? 'bg-line/8' : '',
      ].join(' ')}
    >
      <span className={['flex', on ? 'text-ink-100' : 'text-ink-900/60'].join(' ')}>
        <BellGlyph armed={on} size={16} />
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="fs-15 font-semibold">{label}</span>
        <span className="truncate font-mono fs-11 text-ink-900/60">{desc}</span>
      </span>
    </button>
  )
}

function Divider() {
  return <div aria-hidden className="mx-3 my-1.5 h-px shrink-0 bg-line/10" />
}

/** 81f: an 8 px marker, ◆ for a gate; filled done or current, an outline otherwise. */
function StepMarker({ gate, done, now }: { gate: boolean; done: boolean; now: boolean }) {
  return (
    <span
      aria-hidden
      className={[
        'box-border block h-2 w-2 border-[1.4px]',
        gate ? 'rotate-45 rounded-[1.5px]' : 'rounded-full',
        done ? 'border-success bg-success' : now ? 'border-accent bg-accent' : 'border-ink-900/60 bg-transparent',
      ].join(' ')}
    />
  )
}

/**
 * 81f SESSION LIST: a third line in the session's row, the filled bell and
 * what still waits. No badge on the tab or the app icon.
 */
export function ArmedListLine({ session }: { session: ApiSession }) {
  const offered = useOffersAlert(session)
  const { armed } = useSessionAlert(offered ? session.id : undefined)
  if (!offered || armed.length === 0) return null
  return <ArmedListWords sessionId={session.id} armed={armed} />
}

/** Apart, so only an armed row reads its checklist to number the steps. */
function ArmedListWords({ sessionId, armed }: { sessionId: string; armed: AlertMoment[] }) {
  const harness = useChecklist(sessionId)
  return (
    <span className="flex min-w-0 items-center gap-1.5 fs-12.5 text-ink-200/82">
      <span className="flex shrink-0">
        <BellGlyph armed size={11} />
      </span>
      {/* 81f: "rings " and the chip's words. */}
      <span className="truncate">rings {armedChipText(armed, harness ? stepNumbersOf(harness.steps) : undefined)}</span>
    </span>
  )
}
