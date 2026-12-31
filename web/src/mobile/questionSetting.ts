import { create } from 'zustand'
import { api } from '../lib/api'
import { ARMED_ALERTS_ENABLED_KEY } from '@orbital/shared/alerts'
import { DICTATION_SETTING } from '@orbital/shared/dictation'
import {
  FORK_ENABLED_KEY, SESSION_NOTES_ENABLED_KEY, VIEWS_ENABLED_KEY, armedAlertsEnabled, forkEnabled, harnessEnabled, sessionNotesEnabled,
  viewsEnabled,
} from '../lib/experimental'
import { CREW_ENABLED_KEY, crewEnabled } from '../lib/crew'
import { GALAXIES_ENABLED_KEY, galaxiesEnabled } from '../lib/galaxies'
import { HOUSTON_SETTING } from '@orbital/shared/houston'
import { useOrbital } from '../store/store'
import { channelSettingRead } from './update/channel'
import { defaultSupports, type MacFeature } from './version'

/** The Mac setting the question cards obey (spec 2026-10-21-question-card-go-back-design § Setting). */
const KEY = 'questions_review_before_send'

/**
 * The Harness switch as the last answered settings read had it, kept apart
 * from the phone's settings because absent there means off: here null means
 * not known — never read, or refused (a pairing without the settings grant).
 * New session hides *With harness…* only on a known off (`offersHarness`);
 * otherwise the template route says so itself (spec
 * 2026-11-09-harness-from-new-session-design § Phone).
 */
export const useMacHarnessSetting = create<{ on: boolean | null }>(() => ({ on: null }))

/**
 * A Labs switch into the phone's settings, as the Mac holds it, and only
 * when the Mac serves the feature: absent reads as off. `feature` is null
 * for one the phone asks no route for.
 */
function takeMacLabsSetting(key: string, feature: MacFeature | null, on: boolean): void {
  takeMacValue(key, on && (feature === null || defaultSupports(feature)) ? 'true' : undefined)
}

function takeMacValue(key: string, value: string | undefined): void {
  useOrbital.setState((state) => {
    if (state.settings[key] === value) return {}
    const next = { ...state.settings }
    if (value === undefined) delete next[key]
    else next[key] = value
    return { settings: next }
  })
}

/**
 * Labs → Views (spec 2026-11-18-generated-views-design § Phone), when the
 * Mac serves views (`MAC_FEATURES.views`): the session's media asks for view
 * items (`?views=1`) by `viewsEnabled` of these settings, as on the Mac.
 */
export function takeMacViewsSetting(on: boolean): void {
  takeMacLabsSetting(VIEWS_ENABLED_KEY, 'views', on)
}

/**
 * Labs → Fork and handoff (spec 2026-11-29-fork-and-handoff-design § Phone),
 * when the Mac serves the route (`MAC_FEATURES.fork`): the session sheet
 * offers Fork and Hand off by it.
 */
export function takeMacForkSetting(on: boolean): void {
  takeMacLabsSetting(FORK_ENABLED_KEY, 'fork', on)
}

/**
 * Labs → Session notes (spec 2026-12-12-session-notes-design § Phone), when
 * the Mac serves them (`MAC_FEATURES.sessionNotes`): the transcript's note
 * rows and the notes sheet follow it (`sessionNotesShown`).
 */
export function takeMacSessionNotesSetting(on: boolean): void {
  takeMacLabsSetting(SESSION_NOTES_ENABLED_KEY, 'sessionNotes', on)
}

/**
 * Labs → Armed alert (spec 2026-12-21-armed-alert-design § Phone), when the
 * Mac serves it (`MAC_FEATURES.armedAlert`): Settings' "Armed alert sound"
 * row and New session's RINGS WHEN DONE block follow it. The bell follows
 * the session's `alert` (`armedAlertShown`).
 */
export function takeMacArmedAlertsSetting(on: boolean): void {
  takeMacLabsSetting(ARMED_ALERTS_ENABLED_KEY, 'armedAlert', on)
}

/**
 * Labs → Dictation (spec 2026-12-29-voice-dictation-design § Phone), when
 * the Mac transcribes for the phone (`MAC_FEATURES.dictation`): the mic and
 * Settings → Dictation follow it. Each session's own Mac is asked once more
 * whether it is ready (`dictation/status`).
 */
export function takeMacDictationSetting(on: boolean): void {
  takeMacLabsSetting(DICTATION_SETTING.enabled, 'dictation', on)
}

/**
 * Settings → Crew (spec 2026-12-29-crew-design § Phone), when the Mac serves
 * crews (`MAC_FEATURES.crew`): a session is asked for its crew before the Mac
 * has said that it leads one. A lead is known by its `crew` anyway.
 */
export function takeMacCrewSetting(on: boolean): void {
  takeMacLabsSetting(CREW_ENABLED_KEY, 'crew', on)
}

/**
 * Settings → Groups (spec 2026-12-29-galaxy-design): the list folds a group
 * into one row by it. No version to ask about: a Mac from before groups names
 * none on its sessions, and nothing of them is requested here.
 */
export function takeMacGalaxiesSetting(on: boolean): void {
  takeMacLabsSetting(GALAXIES_ENABLED_KEY, null, on)
}

/**
 * Labs → Houston (spec 2026-12-30-command-orbital-in-words-design § Phone),
 * when the Mac serves it (`MAC_FEATURES.houston`), with the two settings that
 * decide what waits for a tap and how it answers.
 */
export function takeMacHoustonSettings(settings: Record<string, string>): void {
  takeMacLabsSetting(HOUSTON_SETTING.enabled, 'houston', settings[HOUSTON_SETTING.enabled] === 'true')
  takeMacValue(HOUSTON_SETTING.startingWork, settings[HOUSTON_SETTING.startingWork])
  takeMacValue(HOUSTON_SETTING.radio, settings[HOUSTON_SETTING.radio])
}

/**
 * Reads the Mac's `questions_review_before_send` into the phone's settings.
 * The phone holds no settings of its own otherwise, so only this key is
 * taken. Best-effort: a Mac too old to have the key, or a pairing without
 * the settings grant, leaves it absent, and absent reads as on — the review
 * needs nothing from the Mac (the answer POST is unchanged). In a group the
 * read goes to a Mac that shares the group's settings, so every Mac's
 * question cards follow one value (`GroupFederation.settingsSource`).
 *
 * The same read carries the group's `update_channel`, which the phone's
 * updater follows (`update/channel.ts`); only an answered read counts, so
 * an offline start changes no channel, and a read from a member too old
 * to know the key changes none either. Settings → About says the channel
 * the phone applied, not this value (`useAppliedChannel`). It carries the
 * Harness switch too (`useMacHarnessSetting`), and Labs → Views
 * (`takeMacViewsSetting`).
 */
export function refreshQuestionSetting(): void {
  api
    .getSettings()
    .then((settings) => {
      channelSettingRead(settings)
      const on = harnessEnabled(settings)
      if (useMacHarnessSetting.getState().on !== on) useMacHarnessSetting.setState({ on })
      takeMacViewsSetting(viewsEnabled(settings))
      takeMacForkSetting(forkEnabled(settings))
      takeMacSessionNotesSetting(sessionNotesEnabled(settings))
      takeMacArmedAlertsSetting(armedAlertsEnabled(settings))
      takeMacDictationSetting(settings[DICTATION_SETTING.enabled] === 'true')
      takeMacCrewSetting(crewEnabled(settings))
      takeMacGalaxiesSetting(galaxiesEnabled(settings))
      takeMacHoustonSettings(settings)
      useOrbital.setState((state) => {
        if (state.settings[KEY] === settings[KEY]) return {}
        const next = { ...state.settings }
        if (settings[KEY] === undefined) delete next[KEY]
        else next[KEY] = settings[KEY]
        return { settings: next }
      })
    })
    .catch(() => {
      // Keep whatever was read last; absent reads as on.
    })
}
