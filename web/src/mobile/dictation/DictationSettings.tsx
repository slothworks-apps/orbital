import { useEffect } from 'react'
import {
  DICTATION_PAUSE_MS_MAX, DICTATION_PAUSE_MS_MIN, DICTATION_PAUSE_MS_STEP, DICTATION_SETTING,
} from '@orbital/shared/dictation'
import { useOrbital } from '../../store/store'
import { Button } from '../../ui/Button'
import { Segmented } from '../../ui/Segmented'
import { CARD, SectionLabel, Toggle } from '../ui'
import { loadPhoneDictationSettings, setPhoneDictationSettings, usePhoneDictationSettings } from './settings'

/**
 * Settings → DICTATION on the phone (artboard 83f): this phone's own After
 * speaking, Ends with, pause length and vibration. There while the group's
 * Labs switch is on, even if the session's Mac has no model yet; the
 * language and the vocabulary are set on the Mac.
 */
export function DictationSettings() {
  const on = useOrbital((s) => s.settings[DICTATION_SETTING.enabled] === 'true')
  const s = usePhoneDictationSettings()
  useEffect(() => {
    void loadPhoneDictationSettings()
  }, [])
  if (!on) return null

  const row = 'border-t border-line/8'
  return (
    <>
      <SectionLabel>DICTATION</SectionLabel>
      <div className={CARD}>
        <div className="flex flex-col gap-2.5 px-3.5 pb-3.5 pt-[13px]">
          <span className="fs-14 font-semibold">After speaking</span>
          <Segmented
            label="After speaking"
            size="steps-touch"
            value={s.after}
            options={[
              { value: 'insert', label: 'Into the composer' },
              { value: 'send', label: 'Send when done' },
            ]}
            onChange={(after) => setPhoneDictationSettings({ after })}
          />
        </div>
        <div className={`flex flex-col gap-2.5 px-3.5 pb-3.5 pt-[13px] ${row}`}>
          <span className="fs-14 font-semibold">Ends with</span>
          <Segmented
            label="Ends with"
            size="steps-touch"
            value={s.endsWith}
            options={[
              { value: 'tap', label: 'A tap' },
              { value: 'pause', label: 'A pause' },
            ]}
            onChange={(endsWith) => setPhoneDictationSettings({ endsWith })}
          />
        </div>
        {s.endsWith === 'pause' && (
          <div className={`flex min-h-15 items-center px-3.5 ${row}`}>
            <span className="flex-1 fs-14 font-semibold">Pause length</span>
            <div className="flex items-center gap-1">
              <Button
                variant="outline-quiet"
                size="icon-touch"
                aria-label="Shorter"
                disabled={s.pauseMs <= DICTATION_PAUSE_MS_MIN}
                onClick={() => setPhoneDictationSettings({ pauseMs: Math.max(DICTATION_PAUSE_MS_MIN, s.pauseMs - DICTATION_PAUSE_MS_STEP) })}
              >
                −
              </Button>
              <span className="min-w-13 text-center font-mono fs-13">{(s.pauseMs / 1000).toFixed(1)} s</span>
              <Button
                variant="outline-quiet"
                size="icon-touch"
                aria-label="Longer"
                disabled={s.pauseMs >= DICTATION_PAUSE_MS_MAX}
                onClick={() => setPhoneDictationSettings({ pauseMs: Math.min(DICTATION_PAUSE_MS_MAX, s.pauseMs + DICTATION_PAUSE_MS_STEP) })}
              >
                +
              </Button>
            </div>
          </div>
        )}
        <div className={`flex min-h-15 items-center pl-3.5 pr-1.5 ${row}`}>
          <span className="flex-1 fs-14 font-semibold">Vibrate on start and end</span>
          <Toggle label="Vibrate on start and end" checked={s.vibrate} onChange={(vibrate) => setPhoneDictationSettings({ vibrate })} />
        </div>
      </div>
      <p className="px-1 pt-2 fs-12 leading-[1.5] text-ink-900/65">
        Just for this phone. Speech is turned into text on your Mac; language and vocabulary are set there.
      </p>
    </>
  )
}
