/**
 * What the relay's push and the phone app agree on outside the frame: the
 * Android notification channel an armed alert is posted on. The phone
 * creates a channel with this id, with sound and vibration, and the relay
 * names it in the push for a wake carrying `FLAG_ALERT`
 * (spec 2026-12-21-armed-alert-design § Phone).
 */
export const ARMED_ALERT_CHANNEL_ID = 'armed_alert';
