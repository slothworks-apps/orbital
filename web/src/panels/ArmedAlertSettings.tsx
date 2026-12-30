import { useEffect, useState } from 'react'
import { alertSounds, playAlertSound } from '../lib/desktop'
import { ARMED_ALERT_SOUND_KEY, ARMED_ALERTS_ENABLED_KEY, armedAlertsEnabled } from '../lib/experimental'
import { BellGlyph } from '../ui/BellGlyph'
import { Button } from '../ui/Button'
import { Toggle } from '../ui/Checkbox'
import { Select } from '../ui/Select'
import { Row, ScopeSection, SectionLabel, SettingsInLink } from './settingsRows'

/**
 * The armed alert in Settings (spec 2026-12-21-armed-alert-design § 8, § 11;
 * canvas `Feature - Armed alert` 81i): its Labs switch, and the ARMED ALERT
 * group at the end of Notifications while the switch is on.
 */

type Settings = Record<string, string | undefined>
type PatchAndSet = (patch: Record<string, string>) => Promise<boolean>

/** The sound the desktop plays when none is saved, or the saved one is gone (`MAC_ALERT_SOUND` in the desktop's platform traits). */
const DEFAULT_SOUND = 'Glass'

/** The bell before a row's title (81i): an outline, in the title's ink. */
const bell = <BellGlyph armed={false} size={13} />

/** 81i's Labs row. */
export function ArmedAlertLabsRow({
  settings,
  patchAndSet,
  onOpenSettings,
}: {
  settings: Settings
  patchAndSet: PatchAndSet
  onOpenSettings: () => void
}) {
  return (
    <Row
      labs
      title="Armed alert"
      icon={bell}
      setting={ARMED_ALERTS_ENABLED_KEY}
      desc="A bell on each session and on checklist steps: ring once when a session stops, a step is done, or the checklist is done. Templates can mark steps, and the agent can suggest a moment. Sessions Orbital starts only."
    >
      <Toggle
        aria-label="Armed alert"
        checked={armedAlertsEnabled(settings)}
        onChange={(checked) => void patchAndSet({ [ARMED_ALERTS_ENABLED_KEY]: checked ? 'true' : 'false' })}
      />
      {armedAlertsEnabled(settings) && <SettingsInLink section="Notifications" onOpen={onOpenSettings} />}
    </Row>
  )
}

/** The kicker's LABS tag (81i): the same hairline pill the notes panel carries. */
function LabsTag() {
  return (
    <span className="rounded-[4px] border border-line/14 px-1.5 py-px font-mono fs-9 tracking-[0.14em] text-ink-900/60">LABS</span>
  )
}

/**
 * Notifications → ARMED ALERT (81i). On the Mac's desktop app: a picker of
 * the system sounds and Play, which plays the picked one once; picking stays
 * silent. Elsewhere — Windows, Linux, a browser — one row says the system's
 * default notification sound plays, with nothing to pick.
 */
export function ArmedAlertSoundGroup({ settings, patchAndSet }: { settings: Settings; patchAndSet: PatchAndSet }) {
  const [sounds, setSounds] = useState<string[] | null>(null)
  useEffect(() => {
    let live = true
    void alertSounds().then((names) => {
      if (live) setSounds(names)
    })
    return () => {
      live = false
    }
  }, [])

  if (!armedAlertsEnabled(settings)) return null
  const label = (
    <span className="flex items-center gap-2">
      ARMED ALERT
      <LabsTag />
    </span>
  )

  if (!sounds) {
    return (
      <ScopeSection keys={[]}>
        <SectionLabel>{label}</SectionLabel>
        <Row
          title="Sound"
          icon={bell}
          desc="Plays the system’s default notification sound when an armed alert rings. It is set in the system’s sound settings; Orbital has no list to pick from here."
        >
          <span className="font-mono fs-10.5 text-ink-900/45">system default</span>
        </Row>
      </ScopeSection>
    )
  }

  return (
    <ScopeSection keys={[ARMED_ALERT_SOUND_KEY]}>
      <SectionLabel>{label}</SectionLabel>
      <Row
        title="Sound"
        icon={bell}
        setting={ARMED_ALERT_SOUND_KEY}
        desc="Plays once on this Mac when an armed alert rings: also in the foreground, in Focus and with Sound above off, since arming it was the ask. Only a session open in the active window stays quiet."
      >
        <SoundPicker sounds={sounds} saved={settings[ARMED_ALERT_SOUND_KEY] ?? ''} patchAndSet={patchAndSet} />
      </Row>
      <p className="border-t border-line/8 pt-3.5 font-mono fs-10.5 text-ink-900/45">
        macOS sounds · Play is the only way to hear one here: picking from the list stays silent
      </p>
    </ScopeSection>
  )
}

/** The saved sound when the Mac has it, else the default, else the first one listed. */
function shownSound(saved: string, sounds: readonly string[]): string {
  if (sounds.includes(saved)) return saved
  return sounds.includes(DEFAULT_SOUND) ? DEFAULT_SOUND : (sounds[0] ?? '')
}

function SoundPicker({ sounds, saved, patchAndSet }: { sounds: string[]; saved: string; patchAndSet: PatchAndSet }) {
  const [playing, setPlaying] = useState(false)
  const value = shownSound(saved, sounds)

  async function play() {
    setPlaying(true)
    try {
      await playAlertSound(value)
    } finally {
      setPlaying(false)
    }
  }

  return (
    <div className="flex items-center gap-2">
      <Select
        aria-label="Alert sound"
        font="sans"
        options={sounds.map((name) => ({ value: name, label: name }))}
        value={value}
        onChange={(name) => void patchAndSet({ [ARMED_ALERT_SOUND_KEY]: name })}
        className="w-[160px]"
      />
      {/* Not disabled while it plays: 81i keeps the button as it is, only its words change. */}
      <Button variant="outline-choice" size="sound-play" onClick={() => !playing && void play()}>
        {/* 81i: ▶ while ready, ■ while it plays; nothing else moves. */}
        {playing ? (
          <span aria-hidden className="block size-[7px] rounded-[1px] bg-current" />
        ) : (
          <span
            aria-hidden
            className="block h-0 w-0 border-y-[4.5px] border-l-[7px] border-y-transparent border-l-current"
          />
        )}
        {playing ? 'Playing' : 'Play'}
      </Button>
    </div>
  )
}
