import { Preferences } from '@capacitor/preferences'
import { create } from 'zustand'
import {
  DICTATION_SETTING, parseDictationSettings, type DictationAfter, type DictationEndsWith,
} from '@orbital/shared/dictation'

/**
 * This phone's own dictation settings (artboard 83f; spec
 * 2026-12-29-voice-dictation-design § Settings): what happens after
 * speaking, how a recording ends, the pause, and the vibration. Kept in
 * Preferences, never sent to a Mac; the switch, the language and the
 * vocabulary are the group's and live on the Mac.
 */
export type PhoneDictationSettings = {
  after: DictationAfter
  endsWith: DictationEndsWith
  pauseMs: number
  /** The haptic tap at the start and end of a recording (`micTap`). */
  vibrate: boolean
}

const PREF = 'orbital.dictation.settings'

/** Stored strings, read as the Mac reads its own (`parseDictationSettings`); anything unknown is the default. */
export function parsePhoneDictationSettings(raw: string | null): PhoneDictationSettings {
  let stored: Record<string, unknown> = {}
  try {
    const value: unknown = raw ? JSON.parse(raw) : {}
    if (value && typeof value === 'object') stored = value as Record<string, unknown>
  } catch {
    // Unreadable: the defaults.
  }
  const text = (key: string) => (typeof stored[key] === 'string' ? stored[key] : undefined)
  const { after, endsWith, pauseMs } = parseDictationSettings({
    [DICTATION_SETTING.after]: text(DICTATION_SETTING.after),
    [DICTATION_SETTING.endsWith]: text(DICTATION_SETTING.endsWith),
    [DICTATION_SETTING.pauseMs]: text(DICTATION_SETTING.pauseMs),
  })
  return { after, endsWith, pauseMs, vibrate: stored.vibrate !== false }
}

function serialize(s: PhoneDictationSettings): string {
  return JSON.stringify({
    [DICTATION_SETTING.after]: s.after,
    [DICTATION_SETTING.endsWith]: s.endsWith,
    [DICTATION_SETTING.pauseMs]: String(s.pauseMs),
    vibrate: s.vibrate,
  })
}

export const usePhoneDictationSettings = create<PhoneDictationSettings>(() => parsePhoneDictationSettings(null))

let loading: Promise<void> | null = null
/** A choice was made before the stored ones arrived: it was saved whole, and the read is stale. */
let changed = false

/** Reads them once per start; until then the defaults hold. */
export function loadPhoneDictationSettings(): Promise<void> {
  loading ??= Preferences.get({ key: PREF })
    .then(({ value }) => {
      if (!changed) usePhoneDictationSettings.setState(parsePhoneDictationSettings(value))
    })
    .catch(() => {})
  return loading
}

export function setPhoneDictationSettings(patch: Partial<PhoneDictationSettings>): void {
  changed = true
  usePhoneDictationSettings.setState(patch)
  void Preferences.set({ key: PREF, value: serialize(usePhoneDictationSettings.getState()) }).catch(() => {})
}
