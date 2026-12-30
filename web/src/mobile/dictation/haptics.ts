import { Haptics, ImpactStyle } from '@capacitor/haptics'
import { usePhoneDictationSettings } from './settings'

/**
 * One short tap of the haptic engine when a recording starts and when it
 * ends, so dictation can be used without looking (artboard 83d HAPTICS;
 * spec 2026-12-29-voice-dictation-design § Phone). The only vibration in
 * Orbital, and always the user's own action that causes it; Settings →
 * Dictation → Vibration turns it off.
 */
export function micTap(): void {
  if (!usePhoneDictationSettings.getState().vibrate) return
  // A phone without the engine, or the plugin missing from an older shell: nothing to feel.
  Haptics.impact({ style: ImpactStyle.Light }).catch(() => {})
}
