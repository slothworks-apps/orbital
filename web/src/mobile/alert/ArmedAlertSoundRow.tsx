import { Capacitor } from '@capacitor/core'
import { armedAlertsEnabled } from '../../lib/experimental'
import { useOrbital } from '../../store/store'
import { BellGlyph } from '../../ui/BellGlyph'
import { openPhoneNotificationSettings } from '../platform/notificationsTip'

/**
 * Whether Settings shows the armed alert's row: Labs → Armed alert on, on a
 * Mac that serves it (`takeMacArmedAlertsSetting` stores it only then).
 */
export function useArmedAlertSetting(): boolean {
  return useOrbital((s) => armedAlertsEnabled(s.settings))
}

/**
 * The last row of NOTIFICATIONS (canvas `Feature - Armed alert` 81i ANDROID,
 * IOS; spec 2026-12-21-armed-alert-design § 8). Android owns the sound per
 * channel, so the row opens Android's settings, where the "Armed alerts"
 * channel takes any sound; the shell opens this app's notification
 * settings, one tap above that channel. iOS lets an app pick no sound: an
 * info row, no chevron, not tappable.
 */
export function ArmedAlertSoundRow() {
  const android = Capacitor.getPlatform() === 'android'
  const body = (
    <>
      <span className="flex shrink-0 text-ink-100">
        <BellGlyph armed={false} size={16} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="fs-14 font-semibold">Armed alert sound</span>
        <span className="fs-11.5 leading-[1.4] text-ink-900/60">
          {android ? 'Set in Android · Armed alerts channel' : 'Plays the iPhone’s notification sound. iOS doesn’t let apps pick one.'}
        </span>
      </span>
    </>
  )
  // 81i: a 64 px row under the notification rows' hairline, 14 px sides.
  const row = 'flex min-h-16 w-full items-center gap-3 border-t border-line/8 px-3.5 py-2 text-left'
  if (!android) return <div className={row}>{body}</div>
  return (
    <button type="button" onClick={() => void openPhoneNotificationSettings()} className={row}>
      {body}
      <span aria-hidden className="shrink-0 fs-13 text-ink-900/60">
        ↗
      </span>
    </button>
  )
}
