import type { FiredAlert } from '@orbital/shared/alerts'
import { ARMED_ALERT_CHANNEL_ID } from '@orbital/shared/remote/push'
import { onFiredAlert } from '../../lib/alertEvents'
import { fnv1a } from '../../lib/hash'
import { appActive, notificationId, ringReplaces } from '../notify'
import { postLocalNotification, removeDeliveredNotification } from '../platform/localNotify'
import { useMobile } from '../state'

/**
 * An armed alert on a connected phone (spec 2026-12-21-armed-alert-design
 * § 6, ADR an-armed-alert-may-be-loud): the Mac decided it rang and used the
 * moment up; the phone plays it as one notification with sound. A phone
 * that is not connected hears it from the relay's push instead, on the same
 * Android channel; the two cannot double up (ADR
 * the-connected-phone-notifies-itself).
 */

/** What the decision needs to know about the phone right now. */
export interface RingContext {
  /** The app is in the foreground. */
  active: boolean
  /** The session on the phone's screen, if a session is. */
  viewing: string | null
  /** This ring was played already (a reconnect, a second socket). */
  played: boolean
}

/**
 * Whether the phone plays a ring. It does whatever the phone's ordinary
 * notification rows, Sound, "only in the background" and "quiet while you
 * are at the Mac" say — arming it was the ask. The one exception is the
 * session open on the screen of the app in front: the user is looking at it.
 */
export function shouldRing(alert: Pick<FiredAlert, 'sessionId'>, ctx: RingContext): boolean {
  if (ctx.played) return false
  return !(ctx.active && ctx.viewing === alert.sessionId)
}

/**
 * One shade row per session for its armed alerts, apart from the session's
 * ordinary one (`notificationId`): a later ring replaces the earlier. 31 bits
 * and never zero, as Android's ids are a Java `int`.
 */
export function alertNotificationId(sessionId: string): number {
  return (fnv1a(`alert:${sessionId}`) & 0x7fffffff) || 1
}

/** How many ring ids are remembered for the dedupe; far more than ever arrive between two reconnects. */
const PLAYED_KEPT = 64

const played: string[] = []
let wired = false

/** Listens to the store's rings once; safe to call again. */
export function wireArmedAlerts(): void {
  if (wired) return
  wired = true
  onFiredAlert((alert) => {
    const { screen, sessionId } = useMobile.getState()
    const seen = played.includes(alert.id)
    const ring = shouldRing(alert, { active: appActive(), viewing: screen === 'session' ? sessionId : null, played: seen })
    if (!seen) {
      played.push(alert.id)
      if (played.length > PLAYED_KEPT) played.shift()
    }
    if (!ring) return
    // The session's ordinary notification, posted just before, said the same.
    if (ringReplaces.rang(alert.sessionId, Date.now())) void removeDeliveredNotification(notificationId(alert.sessionId))
    void postLocalNotification({
      id: alertNotificationId(alert.sessionId),
      title: alert.title,
      body: alert.body,
      channelId: ARMED_ALERT_CHANNEL_ID,
      // iOS has no channels: this one notification plays the system's sound.
      sound: true,
      sessionId: alert.sessionId,
      // Asked when the user armed it; a refusal then means the Mac rings and this phone stays quiet.
      ask: false,
    })
  })
}
