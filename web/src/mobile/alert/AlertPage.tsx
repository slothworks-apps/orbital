import { momentKey, stepNumbersOf, type AlertMoment } from '@orbital/shared/alerts'
import { armedAlertShown } from '../../lib/experimental'
import { isReadOnly, type ApiSession, type SessionHarness } from '../../lib/types'
import { useSessionAlert, type SessionAlertHook } from '../../lib/useSessionAlert'
import { useOrbital } from '../../store/store'
import { BellGlyph } from '../../ui/BellGlyph'
import { useHarness } from '../harness/useHarness'
import { askForNotifications } from '../platform/push'
import type { SlotProps } from '../session/slot'
import { sentence } from '../details/facts'
import { Choice, Fact, HeadNote, SheetHead } from '../details/parts'
import { sessionSupports } from '../version'
import { armedChipText } from '../../lib/alertWords'

/**
 * The session's armed alert on the phone (spec 2026-12-21-armed-alert-design
 * § 1, § Phone): the Alert row of Session details and the page it opens
 * (canvas `Feature - Phone session header` 89c, 89d), and the line in the session list. The armed set is the
 * Mac's; this only shows and changes it (`useSessionAlert`).
 */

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

/** The Alert row: what still waits, in the chip's words. A Mac asleep keeps the words and loses the way to change them. */
export function AlertFact({ session, offline, onOpen }: SlotProps & { onOpen: () => void }) {
  const offered = useOffersAlert(session)
  const harness = useChecklist(session.id)
  const { armed } = useSessionAlert(offered ? session.id : undefined)
  if (!offered) return null
  const words = armedChipText(armed, harness ? stepNumbersOf(harness.steps) : undefined)
  return (
    <Fact name="Alert" onPress={offline ? undefined : onOpen}>
      {words ? sentence(words) : 'None'}
    </Fact>
  )
}

/**
 * 89d "Alert": what it may ring on, one row each, ticked while armed. A tap
 * toggles and the page stays, so several can be picked; unticking the last
 * one is how it is told not to ring. Steps already done are left out: they
 * cannot be waited for. Without a checklist, a line says where steps come from.
 */
export function AlertPage({ session, onBack, onClose }: { session: ApiSession; onBack: () => void; onClose: () => void }) {
  const harness = useChecklist(session.id)
  const alert = useSessionAlert(session.id, harness?.steps)
  const row = (moment: AlertMoment, label: string, sub?: string) => (
    <Choice
      key={momentKey(moment)}
      several
      label={label}
      sub={sub}
      on={alert.isArmed(moment)}
      disabled={alert.busy}
      onPress={() => toggleFromPhone(alert, moment)}
    />
  )

  return (
    <>
      {/* It rings on the Mac and on every paired phone, so it names no device. */}
      <SheetHead
        title="Ring once when"
        sub={<HeadNote>Pick any. Each rings once, then clears.</HeadNote>}
        onBack={onBack}
        onClose={onClose}
      />
      <div data-sheet-scroll className="min-h-0 overflow-y-auto overscroll-contain">
        {row({ kind: 'stop' }, 'It stops working', 'goes idle, needs input or ends')}
        {harness?.steps.map((step, i) => {
          const status = harness.state[i]?.status ?? 'pending'
          if (status === 'done') return null
          const now = status === 'active' || status === 'awaiting_approval'
          return row({ kind: 'step', stepId: step.id }, `It finishes step ${i + 1}`, now ? `now · ${step.title}` : step.title)
        })}
        {harness && harness.steps.length > 0 ? (
          row({ kind: 'checklist' }, 'It finishes the checklist', harness.name)
        ) : (
          <p className="px-[18px] py-1.5 fs-12 leading-[1.4] text-pretty text-ink-500/85">
            Steps and the checklist can be picked when the session follows a harness checklist.
          </p>
        )}
      </div>
    </>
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
