import { useState } from 'react'
import { ARMED_ALERT_SOUND_KEY, type AlertMoment } from '@orbital/shared/alerts'
import { armedChipText, armedTooltip, bellTooltip } from '../lib/alertWords'
import type { ApiSession, SessionHarness } from '../lib/types'
import { useSessionAlert, type SessionAlertHook } from '../lib/useSessionAlert'
import { useOrbital } from '../store/store'
import { BellGlyph } from '../ui/BellGlyph'
import { MENU_SEPARATOR, MenuButton, type MenuEntry } from '../ui/Menu'
import { Tooltip } from '../ui/Tooltip'
import { CloseGlyph, UtilityButton } from '../ui/UtilityButton'
import { useSessionHarness } from './HarnessPill'
import { Marker } from './harness/parts'
import { pad2, stepKind } from './harness/model'

/**
 * The session's armed alert on the Mac (spec 2026-12-21-armed-alert-design,
 * canvas `Feature - Armed alert` 81b–81d): the strip's bell, the state row's
 * chip, the menu both open, and the bells on a running checklist's steps.
 * All of them read and change the one set the session carries
 * (`useSessionAlert`); none keeps a copy of its own.
 */

/** 81c: the menu's width. */
export const ALERT_MENU_PX = 376
/** 81c: "A checklist longer than about ten steps scrolls inside the menu." */
const ALERT_MENU_MAX_ROWS = 14

/** The session's harness when it follows one, for the step rows and the step numbers. */
function useChecklist(session: Pick<ApiSession, 'id' | 'source'>): SessionHarness | null {
  const harness = useSessionHarness(session)
  return harness && harness.removedAt === null && harness.steps.length > 0 ? harness : null
}

/** The bell, the chip and the step bells all share this: the hook over the session's checklist. */
export function useSessionBell(session: Pick<ApiSession, 'id' | 'source'>): { alert: SessionAlertHook; harness: SessionHarness | null } {
  const harness = useChecklist(session)
  const alert = useSessionAlert(session.id, harness?.steps)
  return { alert, harness }
}

/** One switch row of 81c: the bell column and the label over its mono line. */
function OptionBody({ on, label, desc }: { on: boolean; label: string; desc: string }) {
  return (
    <span className="grid grid-cols-[20px_minmax(0,1fr)] items-start gap-2">
      <span className={['pt-0.5', on ? 'text-ink-100' : 'text-ink-900/60'].join(' ')}>
        <BellGlyph armed={on} size={12} />
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="fs-13 font-semibold text-ink-100">{label}</span>
        <span className="truncate font-mono fs-10.5 text-ink-900/60">{desc}</span>
      </span>
    </span>
  )
}

/**
 * The menu's rows (81c): when it stops, each step of the checklist, the
 * whole checklist, and Don't ring once anything is armed. Every row is a
 * switch and leaves the menu open; a done step is there but cannot be
 * picked. Without a checklist, only the first row and the line saying where
 * the others come from.
 */
export function alertMenuEntries(alert: SessionAlertHook, harness: SessionHarness | null): MenuEntry[] {
  const { isArmed, toggle, clear, armed, steps } = alert
  const toggles = (moment: AlertMoment) => () => void toggle(moment)
  const stop: AlertMoment = { kind: 'stop' }
  const entries: MenuEntry[] = [
    {
      key: 'stop',
      label: 'It stops working',
      size: 'option',
      lit: isArmed(stop),
      keepsOpen: true,
      body: <OptionBody on={isArmed(stop)} label="It stops working" desc="goes idle, needs input or ends" />,
      onSelect: toggles(stop),
    },
  ]
  if (harness) {
    entries.push({ heading: 'It finishes a step', ruled: true })
    harness.steps.forEach((step, i) => {
      const state = harness.state[i] ?? { status: 'pending' as const }
      const done = state.status === 'done'
      const now = state.status === 'active' || state.status === 'awaiting_approval'
      const moment: AlertMoment = { kind: 'step', stepId: step.id }
      const on = isArmed(moment)
      entries.push({
        key: `step:${step.id}`,
        label: step.title,
        size: 'dense',
        lit: on,
        disabled: done,
        keepsOpen: true,
        body: (
          // 81c's step row: bell, marker, number, title, and "now" or "done".
          <span
            title={done ? 'Already done' : on ? 'Armed · click to stop it ringing' : `Ring once when step ${i + 1} is done`}
            className="grid grid-cols-[20px_12px_20px_minmax(0,1fr)_auto] items-center gap-1.5"
          >
            <span className={[done ? 'invisible' : '', on ? 'text-ink-100' : 'text-ink-900/60'].join(' ')}>
              <BellGlyph armed={on} size={11} />
            </span>
            <span className="grid place-items-center">
              <Marker kind={stepKind(step, state, harness)} gate={step.mode === 'gate'} size={7} />
            </span>
            <span className="font-mono fs-10 text-ink-900/60">{pad2(i + 1)}</span>
            <span className={['truncate fs-12', done ? 'text-ink-900/45' : on || now ? 'text-ink-100' : 'text-ink-500/82'].join(' ')}>
              {step.title}
            </span>
            <span className="font-mono fs-9.5 tracking-[.06em] text-ink-900/60">
              {now ? <span className="text-accent">now</span> : done ? 'done' : null}
            </span>
          </span>
        ),
        onSelect: done ? () => {} : toggles(moment),
      })
    })
    entries.push(MENU_SEPARATOR)
    const all: AlertMoment = { kind: 'checklist' }
    entries.push({
      key: 'checklist',
      label: 'It finishes the checklist',
      size: 'option',
      lit: isArmed(all),
      keepsOpen: true,
      body: (
        <OptionBody
          on={isArmed(all)}
          label="It finishes the checklist"
          desc={`${harness.name} · rings after step ${pad2(harness.steps.length)}`}
        />
      ),
      onSelect: toggles(all),
    })
  }
  if (armed.length > 0) {
    entries.push(MENU_SEPARATOR, {
      key: 'clear',
      label: 'Don’t ring',
      size: 'option',
      body: (
        <span className="grid grid-cols-[20px_minmax(0,1fr)] items-center gap-2">
          <span className="grid place-items-center text-ink-900/60">
            <CloseGlyph />
          </span>
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="shrink-0 fs-13 font-semibold text-ink-100">Don’t ring</span>
            <span className="truncate font-mono fs-10 text-ink-900/45">clears {armedChipText(armed, steps)}</span>
          </span>
        </span>
      ),
      onSelect: () => void clear(),
    })
  }
  if (!harness) {
    entries.push({ note: 'Steps and the checklist can be picked when the session follows a harness checklist.', prose: true })
  }
  return entries
}

/** 81c's line under the rows, outside their scroll. */
const MENU_FOOTER = (
  <div className="mt-1 border-t border-line/8 px-3 pt-2 pb-1 font-mono fs-9.5 text-ink-900/45">
    each rings once and clears · the others stay armed
  </div>
)

/** 81c's head: what the menu is, and the Mac's sound at its right end. */
function useMenuHead(): MenuEntry {
  const sound = useOrbital((s) => s.settings[ARMED_ALERT_SOUND_KEY])
  return { heading: 'Ring once when', detail: `sound · ${sound || 'default'}` }
}

/**
 * The strip's bell (81b, THE BUTTON): a strip button like the others,
 * first in the session group. An outline at rest, filled while anything is
 * armed; it opens the menu.
 */
export function AlertBellButton({
  session, delayMs, onOpenChange,
}: { session: Pick<ApiSession, 'id' | 'source'>; delayMs: number; onOpenChange?: (open: boolean) => void }) {
  const { alert, harness } = useSessionBell(session)
  const head = useMenuHead()
  const lit = alert.armed.length > 0
  return (
    <MenuButton
      aria-label="Armed alert"
      entries={[head, ...alertMenuEntries(alert, harness)]}
      widthPx={ALERT_MENU_PX}
      maxRows={ALERT_MENU_MAX_ROWS}
      align="right"
      footer={MENU_FOOTER}
      onOpenChange={onOpenChange}
      renderTrigger={(props, open) => (
        <Tooltip variant="name" title={bellTooltip(alert.armed, alert.steps)} align="right" delayMs={delayMs} suppressed={open}>
          <UtilityButton aria-label="Armed alert" open={open} lit={lit} {...props}>
            <BellGlyph armed={lit} />
          </UtilityButton>
        </Tooltip>
      )}
    />
  )
}

/**
 * The state row's chip (81b, THE CHIP): while anything is armed, the filled
 * bell and what still waits, in words, cut at its width with the whole list
 * in its tooltip. It opens the same menu; ✕ clears the whole set.
 */
export function AlertChip({ session }: { session: Pick<ApiSession, 'id' | 'source'> }) {
  const { alert, harness } = useSessionBell(session)
  const head = useMenuHead()
  const [open, setOpen] = useState(false)
  if (!alert.shown || alert.armed.length === 0) return null
  return (
    // 81b: the subagent and task chips' 22 px box, at most 280 px, cut with …;
    // pressed while its menu is open. The clip is on the chip itself, and the
    // menu is portalled, so nothing hangs inside it (web/CLAUDE.md).
    <span
      data-alert-chip
      className={[
        'orbital-no-drag box-border flex h-[22px] min-w-0 max-w-[280px] items-center overflow-hidden rounded-md border border-line/16',
        open ? 'bg-line/14' : '',
      ].join(' ')}
    >
      <MenuButton
        aria-label="Armed alert"
        entries={[head, ...alertMenuEntries(alert, harness)]}
        widthPx={ALERT_MENU_PX}
        maxRows={ALERT_MENU_MAX_ROWS}
        align="left"
        footer={MENU_FOOTER}
        onOpenChange={setOpen}
        renderTrigger={(props) => (
          <button
            type="button"
            title={armedTooltip(alert.armed, alert.steps)}
            {...props}
            className="flex h-5 min-w-0 items-center gap-1.5 pr-[3px] pl-2 font-mono fs-10.5 text-ink-100 focus-visible:outline-none"
          >
            <BellGlyph armed size={10} />
            <span className="min-w-0 truncate">{armedChipText(alert.armed, alert.steps)}</span>
          </button>
        )}
      />
      <button
        type="button"
        aria-label="Don’t ring"
        title="Don’t ring · clears all"
        onClick={() => void alert.clear()}
        className="grid size-5 shrink-0 place-items-center text-ink-900/60 transition-colors hover:bg-line/8 hover:text-ink-100"
      >
        {/* 81b: a 7 px ✕. */}
        <span className="relative block size-[7px]">
          <span className="absolute left-1/2 top-0 -ml-[0.7px] block h-full w-[1.4px] rotate-45 rounded-[1px] bg-current" />
          <span className="absolute left-1/2 top-0 -ml-[0.7px] block h-full w-[1.4px] -rotate-45 rounded-[1px] bg-current" />
        </span>
      </button>
    </span>
  )
}

/**
 * A step's own bell on the running checklist (81d): at the right end of
 * the meta line, its 24 px target hanging over the line so the row keeps its
 * height. Armed, always shown; not armed, on the step's hover or focus; a
 * done step's is faint and does nothing. The step row is the `group/step`.
 */
export function StepAlertBell({
  number, armed, done, onToggle,
}: { number: number; armed: boolean; done: boolean; onToggle: () => void }) {
  const tip = done ? 'Already done' : armed ? `Rings once when step ${number} is done · click to cancel` : `Ring once when step ${number} is done`
  return (
    <button
      type="button"
      title={tip}
      aria-label={tip}
      aria-pressed={done ? undefined : armed}
      aria-disabled={done || undefined}
      onClick={done ? undefined : onToggle}
      className={[
        'absolute right-[-6px] bottom-[-5px] grid size-6 place-items-center rounded-md',
        'transition-opacity duration-[120ms] ease-[ease] focus-visible:outline-none',
        armed ? 'text-ink-100' : 'text-ink-900/60',
        done
          ? 'cursor-default opacity-0 group-hover/step:opacity-[0.32]'
          : armed
            ? 'cursor-pointer hover:bg-line/8'
            : [
                'pointer-events-none cursor-pointer opacity-0 hover:bg-line/8',
                'group-hover/step:pointer-events-auto group-hover/step:opacity-100',
                'group-focus-within/step:pointer-events-auto group-focus-within/step:opacity-100',
              ].join(' '),
      ].join(' ')}
    >
      <BellGlyph armed={armed} size={10} />
    </button>
  )
}
