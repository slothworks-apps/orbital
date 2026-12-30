import { useState, type ReactNode } from 'react'
import { api } from '../lib/api'
import { reportError } from '../lib/errors'
import { limitSettings, limitWaitCopy } from '../lib/limits'
import type { LimitWait } from '../lib/types'
import { LIMITS_PATH, limitsPathFor } from '../limits/route'
import { sessionProfile } from '../limits/usedUp'
import { openSettingsSection, useOrbital } from '../store/store'
import { useProviderMark } from '../store/useProviders'
import { QueuedBubble } from '../ui/QueuedBubble'

/** The one action of a transcript notice: the wait's Cancel and Undo, and the Stop hook's Cancel. */
export function NoticeAction({ onClick, disabled, children }: { onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="cursor-pointer rounded-[7px] border border-line/18 bg-transparent px-[11px] py-[5px] fs-12 font-semibold text-ink-200/90 transition-[background-color,border-color] duration-[160ms] ease-[ease] hover:border-line/30 hover:bg-line/10 disabled:cursor-default"
    >
      {children}
    </button>
  )
}

/**
 * The transcript's last row while a session waits for a plan limit to reset
 * (spec 2026-10-03-usage-limits-design § 1; canvas `Feature - Plan limits`
 * 31b, 31d "TRANSCRIPT NOTICE — FOUR STATES, ONE ROW"). Three of the four
 * states live here — auto on with Cancel, auto off with the reset time and
 * links, cancelled with Undo; the fourth is the `limit_reset` divider the
 * server writes when the wait fires.
 *
 * Cancel and Undo change nothing locally: the server republishes the
 * session, and the row redraws from its `limitWait`.
 *
 * Messages written during the wait are queued by the server and listed
 * under the row until the reset sends them.
 */
export function LimitWaitNotice({ sessionId, wait, hue }: { sessionId: string; wait: LimitWait; hue: number }) {
  const settings = useOrbital((s) => s.settings)
  const session = useOrbital((s) => s.sessions[sessionId])
  // Said once sessions run on more than one provider: each has its own windows.
  const provider = useProviderMark(session)
  const profile = sessionProfile(session)
  const copy = limitWaitCopy(wait, limitSettings(settings))
  const [busy, setBusy] = useState(false)

  const act = () => {
    if (busy || !copy.action) return
    setBusy(true)
    const call = copy.action === 'cancel' ? api.cancelLimitWait(sessionId) : api.undoLimitWait(sessionId)
    call
      .catch((err: unknown) =>
        reportError(err, copy.action === 'cancel' ? 'Could not cancel the auto-continue' : 'Could not undo the cancel'),
      )
      .finally(() => setBusy(false))
  }

  return (
    <div data-limit-wait className="flex flex-col gap-2.5">
      <div className="flex flex-col gap-2 rounded-[9px] border border-line/16 bg-space/50 px-3.5 py-3">
        <div className="flex items-center gap-2.5">
          <span
            aria-hidden
            className="block h-2 w-2 flex-none rounded-full border-[1.5px] border-solid border-ink-400/75"
          />
          <span className="min-w-0 flex-1 fs-13 font-semibold text-ink-100">{copy.title}</span>
          {copy.action && (
            <NoticeAction onClick={act} disabled={busy}>
              {copy.action === 'cancel' ? 'Cancel' : 'Undo'}
            </NoticeAction>
          )}
        </div>
        <div className="pl-[18px] font-mono fs-10.5 leading-[1.6] text-ink-900/65 [text-wrap:pretty]">
          {provider ? `${provider} · ${copy.sub}` : copy.sub}
        </div>
        <div className="flex gap-3.5 pl-[18px] font-mono fs-10.5">
          <a href={provider && profile ? limitsPathFor(profile) : LIMITS_PATH} className="text-sky no-underline hover:text-sky-soft">
            limits ›
          </a>
          {copy.showSettings && (
            <button
              type="button"
              onClick={() => openSettingsSection('sessions')}
              className="cursor-pointer border-0 bg-transparent p-0 font-mono fs-10.5 text-sky hover:text-sky-soft"
            >
              settings ›
            </button>
          )}
        </div>
      </div>
      {wait.queued.map((text, i) => (
        // A message written during the wait, held by the server until the
        // reset: the user's bubble, dashed, because it has not gone out yet.
        <QueuedBubble key={i} kind="limit" surface="panel" text={text} caption="queued · sent at the reset" hue={hue} />
      ))}
    </div>
  )
}
