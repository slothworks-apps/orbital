import { compareVersions } from '@orbital/shared/remote/version'
import { SERVER_UPDATE_VERSION } from '@orbital/shared/remote/serverUpdate'
import { useOrbital } from '../store/store'
import { useMobile, type DeviceView } from './state'
import { groupRef } from './transport/groupRef'

/** The phone's view of version compatibility lives in shared, beside the Mac's and the relay's. */
export { MIN_SERVER_VERSION, compareVersions, isSupportedServer } from '@orbital/shared/remote/version'

/**
 * What the phone uses that only a newer Mac serves, and the first Orbital
 * release on the Mac that serves it (adr `a-phone-feature-waits-for-the-mac-that-serves-it`).
 * `MIN_SERVER_VERSION` is the floor the whole app needs; a feature above it
 * goes here instead, and the phone leaves it out against an older Mac rather
 * than asking and waiting for an answer that never comes. Each device of the
 * group is judged by its own version.
 */
export const MAC_FEATURES = {
  /** Session media: `GET /api/sessions/:id/media` and `file_get` as `pdf` (spec 2026-10-09-session-media-design). */
  media: '0.26.0',
  /** New Session's missing-directory line and *Create and start*: `GET`/`POST /api/directory` (spec 2026-10-12-new-session-missing-directory-design). */
  directoryCheck: '0.29.0',
  /** Settings → Devices' version, update available, Update and updating per member: `GET`/`POST /api/server/update` (spec 2026-10-19-headless-server-design § The phone). */
  serverUpdate: SERVER_UPDATE_VERSION,
  /** `GET /api/limits` and `POST /api/limits/refresh` on the phone's allowlist: the Limits ring and screen (spec 2026-10-20-limit-suns-design § 5). */
  limitsRoutes: '0.34.0',
  /**
   * The `limits` topic to a paired device (spec 2026-10-20-limit-suns-design § 5). An older Mac drops the
   * subscription without a word; the Limits screen then reads on open and on Read again only.
   */
  limitsTopic: '0.37.0',
  /**
   * Log in from Orbital: the profile login routes and the `claude-dir-logins` topic, behind the
   * `manage` grant (spec 2026-10-21-log-in-from-orbital-design § 6). Against an older Mac the
   * lost-login notice has no Log in.
   */
  profileLogin: '0.40.0',
  /** Take over a session a terminal holds: `POST /api/sessions/:id/take-over` (spec 2026-10-21-take-over-terminal-session-design § The phone). */
  takeOver: '0.41.0',
  /**
   * A bare file name in a code span: `GET /api/files/find` on the phone's allowlist (spec
   * 2026-11-02-bare-file-names-and-path-menu-design § The phone). Against an older Mac the name
   * is drawn as plain text, as before.
   */
  findByName: '0.46.0',
  /**
   * Work in a worktree: New Session's WORKTREE group (`GET /api/worktree/options`, `POST
   * /api/worktree/fetch`, `worktree` on `POST /api/sessions`), the session's cleanup row and End's
   * "Also remove worktree" (`GET /api/sessions/:id/worktree`, `…/worktree/remove`, `…/worktree/keep`,
   * `removeWorktree` on End) (spec 2026-11-02-work-in-a-worktree-design § The phone). Against an
   * older Mac all three are left out.
   */
  worktreeLaunch: '0.47.0',
  /**
   * Start on a harness from New session: `harness` on `POST /api/sessions` and `GET
   * /api/sessions/harness-templates` (spec 2026-11-09-harness-from-new-session-design § Phone).
   * Against an older Mac, which would ignore the field and start a plain session, *With
   * harness…* is not offered.
   */
  harnessLaunch: '0.49.0',
  /**
   * The progress list: `progress` on the session (spec 2026-11-09-progress-list-design § Phone). An
   * older Mac never sends it; the header readout, its sheet and the session list's figure are
   * left out against one all the same.
   */
  progressList: '0.49.0',
  /**
   * Generated views (spec 2026-11-18-generated-views-design § Phone): the view payload route,
   * `file_get` as `view-data`, view items in the session's media (`?views=1`) and Settings →
   * Labs → Views with its CDN hosts. The phone draws a view's row whatever the Mac (an older
   * Mac has no tool, so no views); against one, it asks for none of these.
   */
  views: '0.50.0',
  /**
   * A tapped relay push opens its session: `GET /api/wake/:tag` (spec
   * 2026-11-26-push-tap-opens-the-session-design). Against an older Mac the tap opens the list,
   * as before.
   */
  wakeOpen: '0.52.0',
  /**
   * Fork and Hand off in the session sheet: `POST /api/sessions/:id/fork` (spec
   * 2026-11-29-fork-and-handoff-design § Phone). Against an older Mac neither is offered.
   */
  fork: '0.52.0',
  /**
   * Moving a session to another folder: the folder-missing choice and *Move to the main
   * checkout* (`GET …/relocation`, `POST …/relocate`, `POST …/move`; spec
   * 2026-12-08-move-a-session-to-another-folder-design § Phone). Against an older Mac a send to
   * a session whose folder is gone gets only a sentence, and the sheet offers no move.
   */
  relocate: '0.53.0',
  /**
   * Session notes: `noteCount` on the session, `GET …/notes`, `DELETE …/notes/:noteId` and
   * `POST …/notes/:noteId/restore` (spec 2026-12-12-session-notes-design § Phone). Against an
   * older Mac the status row offers no "notes ›" and no sheet opens (an older Mac has no note
   * tools, so no note rows are written).
   */
  sessionNotes: '0.55.0',
  /**
   * `#` mentions in the composer: the Mac explains them to its agent and `spawn_session` takes the
   * `tags` and `profile` a mention hands it (spec 2026-12-16-orbital-mentions-in-the-composer-design
   * § Phone). Against an older Mac the phone's composer opens no `#` list and tints no mention,
   * in the composer or the transcript; what is typed is sent as plain text.
   */
  orbitalMentions: '0.56.0',
  /**
   * Armed alerts: `alert` on the session, `PUT …/alert`, Allow and No on a proposal, the
   * `alert` event on the `sessions` topic and `ringSteps` on a template (spec
   * 2026-12-21-armed-alert-design § Phone). Against an older Mac the phone shows no bell, no
   * sheet, no step bells, no RINGS WHEN DONE block and no settings row.
   */
  armedAlert: '0.56.0',
  /**
   * A harness input is optional when its label says so, not only its hint. A Mac before this
   * reads the hint alone and refuses the launch with that input empty, so against it the phone
   * keeps such an input required.
   */
  optionalByLabel: '0.56.0',
  /**
   * Dictation on the phone: a recording as a `blob_put` of `DICTATION_MEDIA_TYPE` answered with
   * its text, and `GET /api/dictation`, `POST /api/dictation/warm` on the allowlist (spec
   * 2026-12-29-voice-dictation-design § Phone). An older Mac answers such a blob `not_image`;
   * against one the phone shows no mic.
   */
  dictation: '0.57.0',
  /**
   * Sessions on an agent beside Claude: `GET /api/providers`, and `provider` and `effort` on a
   * launch (spec 2026-12-29-codex-a-working-session-design § Phone). An older Mac drops both
   * words and starts Claude, so against it the phone offers no choice of agent.
   */
  providers: '0.57.0',
  /**
   * Crews: `crew` on a lead and `crewLeadId` on a member, and the crew's routes under the lead's
   * id (spec 2026-12-29-crew-design § Phone). Against an older Mac the phone shows no crew and
   * asks for none.
   */
  crew: '0.58.0',
  /**
   * Houston: `POST /api/command` on the allowlist, and `command` with a recording (spec
   * 2026-12-30-command-orbital-in-words-design § Phone). Against an older Mac the phone shows
   * no Houston at all.
   */
  houston: '0.59.0',
} as const

export type MacFeature = keyof typeof MAC_FEATURES

/** Whether a device running `version` serves `feature`. False before any hello: nothing is asked of a device not yet known. */
export function macSupports(feature: MacFeature, version: string | null): boolean {
  return version !== null && compareVersions(version, MAC_FEATURES[feature]) >= 0
}

/** Whether the device `deviceId` serves `feature`, by the version of its last hello. */
export function deviceSupports(
  feature: MacFeature,
  deviceId: string,
  devices: readonly DeviceView[] = useMobile.getState().devices,
): boolean {
  return macSupports(feature, devices.find((d) => d.id === deviceId)?.version ?? null)
}

/** Whether the device the app means when it means one (the default member) serves `feature`. */
export function defaultSupports(feature: MacFeature, macVersion: string | null = useMobile.getState().macVersion): boolean {
  return macSupports(feature, macVersion)
}

/** Whether any device of the group, or the default member, serves `feature`: something the phone shows once for all of them. */
export function anySupports(
  feature: MacFeature,
  devices: readonly Pick<DeviceView, 'version'>[] = useMobile.getState().devices,
  macVersion: string | null = useMobile.getState().macVersion,
): boolean {
  return devices.some((d) => macSupports(feature, d.version)) || macSupports(feature, macVersion)
}

/** Which device a session runs on: the one that listed it, else the one the session names; null when neither is known. */
export type OwnerOf = (sessionId: string) => string | null

const currentOwner: OwnerOf = (sessionId) =>
  groupRef.current?.federation.ownerOf(sessionId) ?? useOrbital.getState().sessions[sessionId]?.machine?.id ?? null

/**
 * Whether the device `sessionId` runs on serves `feature`. A session whose
 * device is not known yet, or no session, is judged by the default member.
 */
export function sessionSupports(feature: MacFeature, sessionId: string | null, ownerOf: OwnerOf = currentOwner): boolean {
  const owner = sessionId !== null ? ownerOf(sessionId) : null
  return owner !== null ? deviceSupports(feature, owner) : defaultSupports(feature)
}

/**
 * `sessionSupports`, but null while the version that decides is not known
 * yet — no hello from the session's device, or from the default member: a
 * surface that would say "that Mac needs an update" says neither yes nor no
 * until then.
 */
export function sessionServes(
  feature: MacFeature,
  sessionId: string | null,
  ownerOf: OwnerOf = currentOwner,
  devices: readonly DeviceView[] = useMobile.getState().devices,
  macVersion: string | null = useMobile.getState().macVersion,
): boolean | null {
  const owner = sessionId !== null ? ownerOf(sessionId) : null
  const version = owner !== null ? (devices.find((d) => d.id === owner)?.version ?? null) : macVersion
  return version === null ? null : macSupports(feature, version)
}
