import { useEffect, useState } from 'react'
import {
  DICTATION_PAUSE_MS_MAX,
  DICTATION_PAUSE_MS_MIN,
  DICTATION_PAUSE_MS_STEP,
  DICTATION_SETTING,
  parseDictationSettings,
  type DictationAfter,
  type DictationEndsWith,
  type DictationLanguage,
  type DictationModel,
  type DictationStatus,
} from '@orbital/shared/dictation'
import { dictationApi } from '../../lib/dictation/api'
import { refreshDictationStatus, takeDictationStatus, useDictationStatus } from '../../lib/dictation/status'
import { Button } from '../../ui/Button'
import { Toggle } from '../../ui/Checkbox'
import { Segmented } from '../../ui/Segmented'
import { TextArea } from '../../ui/Input'
import { Row, RowTitle, SettingsInLink, useDeviceOnlyMark, useDraftSave, type PatchAndSet, type Settings } from '../settingsRows'
import { SEND_WINDOW_MS } from './useDictation'
import { MicGlyph } from './DictationControl'

/**
 * Dictation in Settings (artboard 83g; spec 2026-12-29-voice-dictation-design
 * → Turning it on, Settings): its switch in Labs, and while it is on its own
 * section. The switch, Language and Vocabulary are the group's; the model, its
 * choice, After speaking, Ends with and the pause are this Mac's — `Row`'s
 * `setting` marks those. Off the Mac the Labs row says dictation is for a Mac,
 * with no switch, and there is no section.
 */

/** What each model asks of the disk, as 83g words it. */
const MODEL_SIZE: Record<DictationModel, string> = { 'large-v3-turbo-q5_0': '0.6 GB', 'large-v3-turbo': '1.6 GB' }

const MB = 1024 * 1024

/** How often the section asks again while it has no status at all. */
const UNREAD_RETRY_MS = 2000

function got(status: DictationStatus): string {
  const { received, total } = status.assets
  return `${Math.round(received / MB)} of ${Math.round(total / MB)} MB`
}

/** 83g DOWNLOAD FAILED: plain words, no colour. */
function failure(status: DictationStatus): string {
  const at = got(status)
  switch (status.assets.error) {
    case 'checksum':
      return `The download didn’t finish: a file arrived damaged at ${at}.`
    case 'disk':
      return `The download didn’t finish: this Mac couldn’t write it at ${at}.`
    default:
      return `The download didn’t finish: the connection was lost at ${at}.`
  }
}

/** Why this machine has no dictation: a Mac it cannot run on is told what it needs. */
function unavailableWords(status: DictationStatus): string {
  return status.unavailableReason === 'not_apple_silicon' || status.unavailableReason === 'macos_too_old'
    ? 'Dictation needs a Mac with Apple silicon and macOS 13.3 or later. Turn it on from such a Mac in this group; phones can then dictate into sessions that run on it.'
    : 'Dictation works only on a Mac for now. Turn it on from a Mac in this group; phones can then dictate into sessions that run on it.'
}

/** Runs a dictation route and takes its answer; a failed call reads the status again instead. */
function act(call: () => Promise<DictationStatus>) {
  void call().then(takeDictationStatus, () => void refreshDictationStatus())
}

/** The model's state in a few words, for the Labs row; nothing to say once it is here. */
function modelState(status: DictationStatus): string | null {
  switch (status.assets.state) {
    case 'downloading':
      return `downloading the model · ${got(status)}`
    case 'failed':
      return 'the model didn’t download'
    case 'present':
      return null
    default:
      return 'no speech model on this Mac'
  }
}

export function DictationLabsRow({
  settings,
  patchAndSet,
  onOpenSettings,
}: {
  settings: Settings
  patchAndSet: PatchAndSet
  onOpenSettings: () => void
}) {
  const status = useDictationStatus(true)
  const s = parseDictationSettings(settings)
  // Nothing is said before the Mac has answered: an older server has no dictation at all.
  if (!status) return null

  const onMac = status.available
  const on = s.enabled
  const state = modelState(status)

  async function toggle(next: boolean) {
    if (!(await patchAndSet({ [DICTATION_SETTING.enabled]: next ? 'true' : 'false' }))) return
    // Turning it on downloads the model to this Mac; off keeps it on disk (83g TURNING IT OFF).
    if (next && status?.assets.state !== 'present') act(dictationApi.startDownload)
    else void refreshDictationStatus()
  }

  return (
    <Row
      labs
      title="Dictation"
      icon={
        <span className="flex text-ink-200/80">
          <MicGlyph />
        </span>
      }
      setting={DICTATION_SETTING.enabled}
      desc={
        onMac ? (
          <>
            A mic in the composer and in New session, here and on your phones. Speech is turned into text on your Mac,
            not by an online service.
            {!on && (
              <span className="mt-2 block font-mono fs-10.5 text-ink-500/80">
                Turning it on downloads about {MODEL_SIZE[s.model]} to this Mac, once.
              </span>
            )}
          </>
        ) : (
          unavailableWords(status)
        )
      }
    >
      {onMac && <Toggle aria-label="Dictation" checked={on} onChange={(checked) => void toggle(checked)} />}
      {/* The type of Views' state line (69f). */}
      {onMac && on && state && <span className="font-mono fs-11 text-ink-200/80">{state}</span>}
      {onMac && on && <SettingsInLink section="Dictation" onOpen={onOpenSettings} />}
    </Row>
  )
}

/** Settings → Dictation, listed only while its Labs switch is on and this Mac can dictate. */
export function DictationSection({ open, settings, patchAndSet }: { open: boolean; settings: Settings; patchAndSet: PatchAndSet }) {
  const status = useDictationStatus(true)
  const s = parseDictationSettings(settings)
  useEffect(() => {
    void refreshDictationStatus()
  }, [s.model])
  // A first read that failed (a server restarting) is tried again, or the section would stay empty.
  const unread = status === null
  useEffect(() => {
    if (!unread) return
    const timer = setInterval(() => void refreshDictationStatus(), UNREAD_RETRY_MS)
    return () => clearInterval(timer)
  }, [unread])
  if (!status?.available) return null
  return (
    <>
      <SpeechModel status={status} />
      {status.assets.state === 'present' && <DictationOptions open={open} settings={s} patchAndSet={patchAndSet} />}
    </>
  )
}

/** 83g's Speech model box: the download under way, failed, missing here, or on this Mac. */
function SpeechModel({ status }: { status: DictationStatus }) {
  const mark = useDeviceOnlyMark(DICTATION_SETTING.model)
  const { state, received, total } = status.assets
  const size = MODEL_SIZE[status.model]
  const line =
    state === 'downloading' ? (
      <>
        Model, speech detection and transcriber · <span className="font-mono fs-11">{got(status)}</span>
      </>
    ) : state === 'failed' ? (
      failure(status)
    ) : state === 'present' ? (
      'On this Mac.'
    ) : (
      `Not on this Mac, so you can’t dictate here yet. About ${size}.`
    )
  const action =
    state === 'downloading' ? (
      <Button variant="hairline" size="labs" onClick={() => act(dictationApi.cancelDownload)}>
        Stop
      </Button>
    ) : state === 'failed' ? (
      // 83g: Try again carries on from where it stopped.
      <Button variant="lit" size="labs" onClick={() => act(dictationApi.startDownload)}>
        Try again
      </Button>
    ) : state === 'present' ? (
      // 83g DELETE THE MODEL: frees the space here and leaves the switch on.
      <Button variant="hairline" size="labs" onClick={() => act(dictationApi.deleteModel)}>
        Delete the model
      </Button>
    ) : (
      <Button variant="lit" size="labs" onClick={() => act(dictationApi.startDownload)}>
        Download the model
      </Button>
    )
  return (
    <div className="mb-3 flex flex-col gap-[9px] rounded-[10px] border border-line/12 bg-space/45 px-3.5 py-3">
      <div className="flex items-center gap-3">
        <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
          {/* 83g SHARED OR HERE: the pill only while the group has another Mac. */}
          <RowTitle title="Speech model" mark={mark} />
          <span className="fs-12 leading-[1.5] text-ink-900/75 [text-wrap:pretty]">{line}</span>
        </span>
        <span className="flex-none">{action}</span>
      </div>
      {state === 'downloading' && (
        // 83g: the bar moves only as data arrives.
        <div className="h-[3px] overflow-hidden rounded-[2px] bg-line/12">
          <div
            className="h-full rounded-[2px] bg-ink-500/70"
            style={{ width: `${total > 0 ? Math.min(100, (received / total) * 100) : 0}%` }}
          />
        </div>
      )}
    </div>
  )
}

function DictationOptions({
  open,
  settings: s,
  patchAndSet,
}: {
  open: boolean
  settings: ReturnType<typeof parseDictationSettings>
  patchAndSet: PatchAndSet
}) {
  const pauseS = (ms: number) => `${(ms / 1000).toFixed(1)} s`
  return (
    <>
      <Row
        title="Model"
        setting={DICTATION_SETTING.model}
        desc={
          s.model === 'large-v3-turbo-q5_0'
            ? `About ${MODEL_SIZE['large-v3-turbo-q5_0']}. Fast, and enough for most speech.`
            : `About ${MODEL_SIZE['large-v3-turbo']}, a second download. A little better with names and mixed languages.`
        }
      >
        <Segmented<DictationModel>
          label="Model"
          options={[
            { value: 'large-v3-turbo-q5_0', label: 'Turbo quantized' },
            { value: 'large-v3-turbo', label: 'Turbo full' },
          ]}
          value={s.model}
          onChange={(model) =>
            void patchAndSet({ [DICTATION_SETTING.model]: model }).then((ok) => {
              // The other model downloads to this Mac as soon as it is chosen.
              if (ok) act(dictationApi.startDownload)
            })
          }
        />
      </Row>
      <Row
        title="Language"
        setting={DICTATION_SETTING.language}
        desc="Auto hears the language in the first seconds; choose one if short messages come out in the wrong one."
      >
        <Segmented<DictationLanguage>
          label="Language"
          options={[
            { value: 'auto', label: 'Auto' },
            { value: 'cs', label: 'Czech' },
            { value: 'en', label: 'English' },
          ]}
          value={s.language}
          onChange={(language) => void patchAndSet({ [DICTATION_SETTING.language]: language })}
        />
      </Row>
      <Row title="After speaking" setting={DICTATION_SETTING.after} desc={`Send when done leaves about ${SEND_WINDOW_MS / 1000} s to cancel.`}>
        <Segmented<DictationAfter>
          label="After speaking"
          options={[
            { value: 'insert', label: 'Into the composer' },
            { value: 'send', label: 'Send when done' },
          ]}
          value={s.after}
          onChange={(after) => void patchAndSet({ [DICTATION_SETTING.after]: after })}
        />
      </Row>
      <Row title="Ends with" setting={DICTATION_SETTING.endsWith} desc="A pause counts only after you have said something.">
        <Segmented<DictationEndsWith>
          label="Ends with"
          options={[
            { value: 'tap', label: 'A tap' },
            { value: 'pause', label: 'A pause' },
          ]}
          value={s.endsWith}
          onChange={(endsWith) => void patchAndSet({ [DICTATION_SETTING.endsWith]: endsWith })}
        />
      </Row>
      {s.endsWith === 'pause' && (
        <Row
            title="Pause length"
          setting={DICTATION_SETTING.pauseMs}
          desc={`${(DICTATION_PAUSE_MS_MIN / 1000).toFixed(1)} to ${(DICTATION_PAUSE_MS_MAX / 1000).toFixed(1)} s.`}
        >
          {/* 83g: − value +, a step of DICTATION_PAUSE_MS_STEP each way. */}
          <div className="flex items-center gap-1">
            <Button
              variant="hairline"
              size="icon"
              aria-label="Shorter"
              disabled={s.pauseMs <= DICTATION_PAUSE_MS_MIN}
              onClick={() =>
                void patchAndSet({ [DICTATION_SETTING.pauseMs]: String(Math.max(DICTATION_PAUSE_MS_MIN, s.pauseMs - DICTATION_PAUSE_MS_STEP)) })
              }
            >
              −
            </Button>
            <span className="min-w-[52px] text-center font-mono fs-13 text-ink-100">{pauseS(s.pauseMs)}</span>
            <Button
              variant="hairline"
              size="icon"
              aria-label="Longer"
              disabled={s.pauseMs >= DICTATION_PAUSE_MS_MAX}
              onClick={() =>
                void patchAndSet({ [DICTATION_SETTING.pauseMs]: String(Math.min(DICTATION_PAUSE_MS_MAX, s.pauseMs + DICTATION_PAUSE_MS_STEP)) })
              }
            >
              +
            </Button>
          </div>
        </Row>
      )}
      <Vocabulary open={open} value={s.vocabulary} patchAndSet={patchAndSet} />
    </>
  )
}

/**
 * 83g: the words to expect, saved as typing pauses (`useDraftSave`, like the
 * dialog's other free-text fields): closing Settings or leaving the section
 * saves what was typed last.
 */
function Vocabulary({ open, value, patchAndSet }: { open: boolean; value: string; patchAndSet: PatchAndSet }) {
  const [draft, setDraft] = useState(value)
  const scheduleSave = useDraftSave(open)
  useEffect(() => {
    if (draft === value) return
    return scheduleSave(() => void patchAndSet({ [DICTATION_SETTING.vocabulary]: draft }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, open])
  return (
    <div className="flex flex-col gap-2 border-t border-line/8 pb-1.5 pt-3">
      <div className="fs-13 font-semibold text-ink-100">Vocabulary</div>
      <div className="fs-12 leading-[1.5] text-ink-900/75">
        Words to expect: names, commands, words in another language. Separate them with commas.
      </div>
      <TextArea
        font="mono"
        size="sm"
        rows={2}
        aria-label="Vocabulary"
        placeholder="For example: commit, pull request, merge, rebase, deploy, refactoring, TypeScript, GitHub…"
        spellCheck={false}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        className="resize-none"
      />
    </div>
  )
}
