import { HOUSTON_SETTING, parseHoustonSettings, type StartingWork } from '@orbital/shared/houston'
import { HoustonGlyph } from '../../houston/glyphs'
import { useDictationStatus } from '../../lib/dictation/status'
import { Toggle } from '../../ui/Checkbox'
import { Segmented } from '../../ui/Segmented'
import { Row, SectionLabel, SettingsInLink, type PatchAndSet, type Settings } from '../settingsRows'

/**
 * Houston in Settings (`Feature - Houston` 88i): its switch in Labs with what
 * leaves the devices and what does not, and while it is on its own section.
 * Its keys are the group's. The phone follows them, except that it always
 * listens as it opens.
 */

/** The line under the name, wherever it is introduced. */
const LINE = 'Say or type what you want, and Orbital does it.'

export function HoustonLabsRow({ settings, patchAndSet, onOpenSettings }: {
  settings: Settings
  patchAndSet: PatchAndSet
  onOpenSettings: () => void
}) {
  const { enabled } = parseHoustonSettings(settings)
  const transcribes = useDictationStatus(true)?.available === true
  return (
    <Row
      labs
      title="Houston"
      icon={<span className="flex text-ink-200/80"><HoustonGlyph size={15} /></span>}
      setting={HOUSTON_SETTING.enabled}
      desc={
        <>
          {LINE}
          <span className="mt-2 block">
            <b className="font-semibold text-ink-100">Sent to Claude:</b> the command, the names of your projects, tags and
            harnesses, and session titles. A command takes about 5,000 tokens of your Claude plan.
          </span>
          <span className="mt-1 block">
            <b className="font-semibold text-ink-100">Never leaves your devices:</b> the recording. Speaking needs Dictation,
            which turns speech into text on {transcribes ? 'your Mac' : 'a Mac; it works only there for now'}.
          </span>
        </>
      }
    >
      <Toggle
        aria-label="Houston"
        checked={enabled}
        onChange={(checked) => void patchAndSet({ [HOUSTON_SETTING.enabled]: checked ? 'true' : 'false' })}
      />
      {enabled && <SettingsInLink section="Houston" onOpen={onOpenSettings} />}
    </Row>
  )
}

/** Settings → Houston, listed only while its Labs switch is on. */
export function HoustonSection({ settings, patchAndSet }: { settings: Settings; patchAndSet: PatchAndSet }) {
  const { startingWork, radio, listensOnOpen } = parseHoustonSettings(settings)
  return (
    <>
      <SectionLabel first aside={LINE}>HOUSTON</SectionLabel>
      <Row
        title="Starting work"
        setting={HOUSTON_SETTING.startingWork}
        desc="For a new session and for a message to a session. What can’t be undone, and a list of steps, always waits for your click."
      >
        <Segmented<StartingWork>
          label="Starting work"
          size="row"
          options={[
            { value: 'ask', label: 'Ask first' },
            { value: 'run', label: 'Run when it is clear' },
          ]}
          value={startingWork}
          onChange={(value) => void patchAndSet({ [HOUSTON_SETTING.startingWork]: value })}
        />
        <span className="font-mono fs-10 leading-[1.6] text-ink-900/50">
          {startingWork === 'ask'
            ? 'a new session and a message wait for your click'
            : 'done at once when nothing had to be guessed; otherwise it asks'}
        </span>
      </Row>
      <Row
        title="Listen as it opens"
        setting={HOUSTON_SETTING.listensOnOpen}
        desc="Open Houston and speak; start typing and it stops listening. Off, it listens when you press the mic. Needs Dictation. The phone always listens as it opens."
      >
        <Toggle
          aria-label="Listen as it opens"
          checked={listensOnOpen}
          onChange={(checked) => void patchAndSet({ [HOUSTON_SETTING.listensOnOpen]: checked ? 'true' : 'false' })}
        />
      </Row>
      <Row
        title="Radio chatter"
        setting={HOUSTON_SETTING.radio}
        desc="Houston answers a little like mission control. What was done and what went wrong stays in plain words."
      >
        <Toggle
          aria-label="Radio chatter"
          checked={radio}
          onChange={(checked) => void patchAndSet({ [HOUSTON_SETTING.radio]: checked ? 'true' : 'false' })}
        />
      </Row>
    </>
  )
}
