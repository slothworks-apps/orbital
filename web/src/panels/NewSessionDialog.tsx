import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { DEFAULT_PROVIDER, providerNameOf, sessionHas, type Capability } from '@orbital/shared/providers'
import { repoOfWorktreeDir } from '@orbital/shared/worktree'
import { openSettingsSection, useOrbital } from '../store/store'
import { useProviders } from '../store/useProviders'
import {
  BUILT_IN_MODES, effortFor, lastLaunchKeys, lastUsedHere, modeShapeOf, offeredProviders, openingMode, openingModel, launchProvider,
  providerById, providerCatalog, providerModel, providerModes, type ModeShape,
} from '../lib/providers'
import { ProviderField } from './ProviderField'
import { SignInNote } from './SignInNote'
import { signingInTitle } from '../lib/profileAccount'
import { useProfileAccount } from '../store/useProfileAccount'
import { EffortLevels } from '../ui/EffortLevels'
import { api } from '../lib/api'
import { chordLabel, command, matches, pasteImageHint, shortcutLabel } from '../lib/keymap'
import { reportError, reportFailure } from '../lib/errors'
import { blocksLaunch, directoryLine, useDirectoryState } from '../lib/useDirectoryState'
import { shortenPath } from '../lib/format'
import { canChooseDirectory, pickDirectory, UNREACHABLE_FOLDER } from '../lib/desktop'
import { thisDevice } from '../lib/platform'
import { Dialog } from '../ui/Dialog'
import { useEscapeLayer } from '../ui/escapeLayer'
import { isDemo } from '../lib/demo'
import { Button } from '../ui/Button'
import { Input } from '../ui/Input'
import { Composer } from './Composer'
import { useDictation } from './dictation/useDictation'
import { useAttachments } from './useAttachments'
import { useImageDrop } from './useImageDrop'
import { promptWithFiles } from '../lib/attachedFiles'
import { Chip } from '../ui/Chip'
import { ModeCards } from '../ui/ModeCards'
import { ModelRow } from '../ui/ModelRow'
import { modelByValue, modelByAnyId } from '../lib/models'
import { dirsOfProvider, nextClaudeDir, profilePrefills, type ProfilePrefill } from '../lib/claudeDirs'
import { useClaudeDirMonograms } from '../ui/ClaudeDirMark'
import {
  CLAUDE_DIR_SEGMENTS_MAX,
  ClaudeDirHeaderControl,
  ClaudeDirSegments,
  claudeDirOriginHint,
  type ClaudeDirOrigin,
} from './ClaudeDirChoice'
import { useClaudeDirCatalog, useHeldCardSource } from '../lib/useClaudeDirModels'
import { permissionMode as permissionModeDescriptor } from '../lib/permissionModes'
import type { ApiSession, OrbitalModel, PermissionMode, Tag } from '../lib/types'
import {
  answerSummary,
  decisionsOf,
  questionTitle,
  undecidedBeforeLaunch,
  type McpjsonAnswers,
  type McpjsonDecisions,
  type McpjsonServer,
} from '../lib/mcpjson'
import { McpjsonIntro, McpjsonRows } from './McpjsonQuestion'
import { ProjectFileViewer } from './FileViewer'
import type { DirectoryRow } from '../lib/directorySearch'
import { DirectoryField } from './DirectoryField'
import { FolderChooser } from './FolderChooser'
import { FieldLabel } from './FieldLabel'
import {
  LOCAL_DEVICE, deviceChips, deviceOf, deviceOptions, localTagOf, openingDevice, showDeviceRow,
} from '../lib/devices'
import { Select } from '../ui/Select'
import { AutoHeight } from '../ui/AutoHeight'
import { Collapse } from '../ui/Collapse'
import { useNoticeSwap } from '../ui/useNoticeSwap'
import { NOTICE_FADE_MS } from '../ui/motion'
import { KindGlyph } from '../ui/KindGlyph'
import { useWorktreeChoice } from '../lib/useWorktreeChoice'
import { useLaunchAttempt } from '../lib/useLaunchAttempt'
import { recentDirectories, repoOfSession, worktreeLaunchError, worktreeSummary } from '../lib/worktree'
import { WorktreeGroup } from './WorktreeGroup'
import { harnessEnabled } from '../lib/experimental'
import { HarnessGlyph } from '../ui/UtilityButton'
import { HarnessStep, useLaunchHarness } from './NewSessionHarness'
import { CREW_STEP_GRID, CrewStep, useCrewChoice } from './NewSessionCrew'
import { crewEnabled } from '../lib/crew'
import { SwitchButton } from '../ui/Switch'
import { progressListEnabled } from '../lib/experimental'
import type { NewSessionPrefill } from '../lib/setup'
import { replacedByLaunch, useNewSessionPrefill } from '../store/setupActions'

const NO_RING_STEPS: string[] = []

/** The MODEL field as it stands for one provider. */
interface ModelPick {
  model: string | null
  overridden: boolean
  held: boolean
  scope: string | null
}
const NO_MODELS: OrbitalModel[] = []
const NO_PICK: ModelPick = { model: null, overridden: false, held: false, scope: null }

/** canvas 84c: what is said of the permissions where a sandbox decides, the reverse of Claude's. */
const MODES_NOTE: Record<ModeShape, string | null> = {
  dot: null,
  square: 'its sandbox decides, not each action',
}

export interface NewSessionDialogProps {
  open: boolean
  onClose: () => void
}

/** Delay before firing `previewRule` after cwd/mode settle — avoids a
 * request per keystroke while typing a path. */
const PREVIEW_DEBOUNCE_MS = 300

/** `modelScope` of a prefill's model, until it settles on the account the dialog lands on. */
const CARRIED_SCOPE = '\u0000carried'

/**
 * The device the last launch from this dialog went to (canvas 50g: the
 * DEVICE field defaults to it). Kept in this browser rather than in the
 * settings table: a device id means something only to the device reading it.
 */
const LAST_DEVICE_KEY = 'orbital.newSession.device'
/** Canvas 63a: the gap between a column's groups (`gap-[18px]`), which a folded WORKTREE takes back. */
const WORKTREE_GAP_PX = 18

function rememberedDevice(): string | null {
  try {
    return globalThis.localStorage?.getItem(LAST_DEVICE_KEY) ?? null
  } catch {
    return null
  }
}

function rememberDevice(id: string) {
  try {
    globalThis.localStorage?.setItem(LAST_DEVICE_KEY, id)
  } catch {
    // A lost default costs the next open its device, nothing else.
  }
}

/**
 * What the dialog opens with: the previous launch's choices, read back from
 * the settings table (`new_session_last_*`), falling back to the Settings
 * defaults until something has been launched. The model needs no key of its
 * own — it already follows the directory through `remember_model_per_project`.
 * See `docs/decisions/the-new-session-dialog-remembers-the-last-launch.md`.
 *
 * `bypassPermissions` is never carried over: a mode that never asks is picked
 * on purpose each time, not inherited from the last sandbox. The tag is only
 * stored when it was a manual pick, and belongs to the directory it was picked
 * for — anywhere else the rules decide. A launch in a worktree counts as one
 * in its repository.
 */
export function lastLaunch(settings: Record<string, string | undefined>): {
  cwd: string
  permissionMode: PermissionMode
  tag: { cwd: string; tagId: number } | null
} {
  const fallbackMode = (settings.default_permission_mode as PermissionMode) || 'acceptEdits'
  const storedMode = settings.new_session_last_mode as PermissionMode | undefined
  const lastCwd = repoOfWorktreeDir(settings.new_session_last_cwd || '')
  const tagId = Number(settings.new_session_last_tag)
  return {
    cwd: lastCwd || settings.default_project_dir || '',
    permissionMode:
      storedMode && storedMode !== 'bypassPermissions' && permissionModeDescriptor(storedMode)
        ? storedMode
        : fallbackMode,
    tag: lastCwd && settings.new_session_last_tag && Number.isInteger(tagId) ? { cwd: lastCwd, tagId } : null,
  }
}

/**
 * What an open starts from: `lastLaunch`, unless a planet is selected — then
 * that session's directory (its repository's, for one in a worktree) and its
 * tag (the first that still exists), so the new planet lands next to it. The mode stays the last launch's. The planet's
 * tag is not a hand pick (`pickedByHand` is false), so a launch does not store
 * it. A planet without a tag falls back to the remembered tag when the
 * directory is the same, and to the rules otherwise.
 */
export function openingLaunch(
  settings: Record<string, string | undefined>,
  selected: Pick<ApiSession, 'cwd' | 'workingDir' | 'git' | 'tagIds'> | null,
  tags: Array<{ id: number }>,
): {
  cwd: string
  permissionMode: PermissionMode
  tag: { cwd: string; tagId: number; pickedByHand: boolean } | null
} {
  const last = lastLaunch(settings)
  const cwd = selected?.cwd ? repoOfSession(selected) : last.cwd
  const planetTagId = selected?.cwd ? selected.tagIds.find((id) => tags.some((t) => t.id === id)) : undefined
  if (planetTagId != null) {
    return { cwd, permissionMode: last.permissionMode, tag: { cwd, tagId: planetTagId, pickedByHand: false } }
  }
  // A tag deleted since the launch is not preselected.
  const remembered =
    last.tag && last.tag.cwd === cwd && tags.some((t) => t.id === last.tag!.tagId)
      ? { ...last.tag, pickedByHand: true }
      : null
  return { cwd, permissionMode: last.permissionMode, tag: remembered }
}

/**
 * Stores a launch's choices for the next open. Fire-and-forget, like the
 * Settings panel's last section: a failed write costs the next open its
 * prefill and nothing else.
 */
function rememberLaunch(patch: Record<string, string>) {
  useOrbital.setState((state) => ({ settings: { ...state.settings, ...patch } }))
  void api.patchSettings(patch).catch(() => {})
}

/**
 * Spawns a new session (artboard 1d). cwd is a plain text `Input`; in the
 * desktop app 1d's "Browse…" beside it opens the native folder picker. A
 * browser and the phone have no picker of their own, so they get no button.
 * The tag row auto-matches the cwd/mode against the tag-rule engine via
 * `previewRule`, debounced, and stays in sync with cwd/mode changes until
 * the user manually picks a different tag — after that, the manual choice
 * wins over any further auto-match. The MODEL group
 * (canvas 4b) mirrors that same manual-override pattern for the model pick.
 * Each open starts from the previous launch's choices, or from the selected
 * planet — see `openingLaunch`.
 */
export function NewSessionDialog({ open, onClose }: NewSessionDialogProps) {
  const settings = useOrbital(useShallow((s) => s.settings))
  const tags = useOrbital(useShallow((s) => s.tags))
  const rules = useOrbital(useShallow((s) => s.rules))
  const claudeDirs = useOrbital(useShallow((s) => s.claudeDirs))
  const defaultClaudeDir = useOrbital((s) => s.defaultClaudeDir)
  const lastClaudeDir = useOrbital((s) => s.lastClaudeDir)
  const defaultProfiles = useOrbital((s) => s.defaultProfiles)
  const lastProfiles = useOrbital((s) => s.lastProfiles)
  const select = useOrbital((s) => s.select)
  const selectedSession = useOrbital((s) => (s.ui.selectedId ? (s.sessions[s.ui.selectedId] ?? null) : null))
  /** The selected planet when it runs here: another device's Claude directory ids mean nothing on this one. */
  const localPlanet = selectedSession && !selectedSession.machine ? selectedSession : null
  const launchSession = useOrbital((s) => s.launchSession)
  // The roster only while the dialog is open: `remote` is replaced on every
  // status publish, and a closed dialog has no picker to keep current.
  const members = useOrbital((s) => (open ? s.remote?.group?.members : undefined))

  /**
   * Without a worktree's launch, taken at the open (spec
   * 2026-11-09-worktree-setup-in-background-design § Ways out): this open
   * starts from that session's settings instead, with Worktree off.
   */
  const pendingPrefill = useNewSessionPrefill((s) => s.prefill)
  const [prefill, setPrefill] = useState<NewSessionPrefill | null>(null)
  const [cwd, setCwd] = useState('')
  /** The mode Claude's sessions open on; another provider's is worked out from what it last ran with. */
  const [openedMode, setOpenedMode] = useState<PermissionMode>('acceptEdits')
  /** The provider picked by hand this time; null follows the folder (canvas 84c "Preselected"). */
  const [providerPick, setProviderPick] = useState<string | null>(null)
  /** Each provider's mode and effort picked by hand this time, and its model while another one is chosen. */
  const [modePicks, setModePicks] = useState<Record<string, string>>({})
  const [effortPicks, setEffortPicks] = useState<Record<string, string>>({})
  const [keptModels, setKeptModels] = useState<Record<string, ModelPick>>({})
  /** The provider `model` and the three beside it are for. */
  const [modelsProvider, setModelsProvider] = useState<string>(DEFAULT_PROVIDER)
  const [prompt, setPrompt] = useState('')
  const [tagId, setTagId] = useState<number | null>(null)
  const [manualOverride, setManualOverride] = useState(false)
  const [matchedTagId, setMatchedTagId] = useState<number | null>(null)
  /** + New tag's name field while it is open (canvas `Feature - Tag chips` 80c), and the tag it made this time. */
  const [newTagDraft, setNewTagDraft] = useState<string | null>(null)
  const [madeTagId, setMadeTagId] = useState<number | null>(null)
  const [matchedRuleId, setMatchedRuleId] = useState<number | null>(null)
  const [model, setModel] = useState<string | null>(null)
  /** Once the user picks a model, a later cwd change must not move it. */
  const [modelOverridden, setModelOverridden] = useState(false)
  /** A model was picked by hand in this open: the cards hold still from then on (`useHeldCardSource`). */
  const [cardsHeld, setCardsHeld] = useState(false)
  /**
   * The account (`catalogScope`) the chosen model was picked, validated or
   * carried under. `CARRIED_SCOPE` until a prefill's model has settled where
   * it landed.
   */
  const [modelScope, setModelScope] = useState<string | null>(null)
  /** Custom ID… holds text not taken yet (`ModelRow`'s `onPendingChange`): Launch waits for it. */
  const [customPending, setCustomPending] = useState(false)
  /**
   * The progress list switch as the user set it this time; null follows the
   * directory's last launch (canvas 67f "remembers the last choice per
   * directory, as the model does").
   */
  const [progressPick, setProgressPick] = useState<boolean | null>(null)
  const [projects, setProjects] = useState<DirectoryRow[]>([])
  /** The chosen member's own: whether it offers the progress list (its Labs setting), and each provider's default profile. */
  const [memberDefaults, setMemberDefaults] = useState<{ device: string; progressList: boolean; profiles: Record<string, number> } | null>(null)
  /** Where the session runs (canvas 50g): `LOCAL_DEVICE` or a member's id. */
  const [device, setDevice] = useState<string>(LOCAL_DEVICE)
  /** The folder chooser of another device is open over the fields (50g). */
  const [chooserOpen, setChooserOpen] = useState(false)
  const [pending, setPending] = useState(false)
  /**
   * Step 2, With a harness (spec 2026-11-09-harness-from-new-session-design;
   * canvas `Feature - New session harness` 65a): the body swaps in the same
   * window, and everything typed in either step stays.
   */
  const [withHarness, setWithHarness] = useState(false)
  const harnessOn = harnessEnabled(settings)
  /** Step 2 only while the Harness switch is on: turned off mid-dialog, step 1 is all there is. */
  const step2 = withHarness && harnessOn
  /** The other step 2, With crew (canvas `Feature - Crew` 86e). One of the two at a time: only one of them launches. */
  const [withCrew, setWithCrew] = useState(false)
  /**
   * The tag the dialog opened with and the directory it belongs to: the
   * previous launch's manual pick or the selected planet's tag.
   */
  const [rememberedTag, setRememberedTag] = useState<{ cwd: string; tagId: number; pickedByHand: boolean } | null>(
    null,
  )
  /** Each provider's profile picked by hand this time. */
  const [dirPicks, setDirPicks] = useState<Record<string, number>>({})
  /** What prefilled each as the dialog opened — the hint beside the label says so (canvas 44c). */
  const [openedDirs, setOpenedDirs] = useState<Record<string, ProfilePrefill>>({})
  /**
   * The `.mcp.json` question (spec 2026-10-08-mcpjson-approval-design; canvas
   * 47a/47b): the servers Launch found undecided and the answers so far. Set,
   * it takes the dialog's place; the form stays mounted underneath, so Back
   * finds every field as it was.
   */
  const [question, setQuestion] = useState<{ servers: McpjsonServer[]; answers: McpjsonAnswers } | null>(null)
  /**
   * Launch found the directory missing (spec
   * 2026-10-12-new-session-missing-directory-design § 2): the path, `~`
   * expanded, that *Create and launch* makes. Set, it takes the dialog's
   * place like the `.mcp.json` question does.
   */
  const [missingDir, setMissingDir] = useState<string | null>(null)
  /** The project file a question row's *View file* opened (canvas 2d). */
  const [viewing, setViewing] = useState<{ name: string; file: string } | null>(null)
  // Canvas 50g: the DEVICE field shows only once a second device can host
  // sessions; with one device the dialog is exactly as it was.
  const deviceRow = showDeviceRow(deviceChips(members))
  // Re-read on each open too, so `seen 2h ago` is not as old as the roster.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const options = useMemo(() => deviceOptions(members, Date.now()), [members, open])
  const remote = device !== LOCAL_DEVICE
  /** The `machine` every request about the new session names; absent for this device. */
  const machine = remote ? device : undefined
  const deviceName = options.find((o) => o.id === device)?.name ?? device
  const showDevice = deviceRow || remote
  // canvas 84c: the provider comes before what depends on it. With one to
  // choose there is no field, and nothing below differs.
  const known = useProviders(machine, open)
  const offered = useMemo(() => offeredProviders(known), [known])
  const here = useMemo(() => projects.find((p) => p.cwd === cwd.trim()), [projects, cwd])
  const picksProvider = offered.length > 1
  const lastProvider = here?.last?.provider ?? null
  const provider = useMemo(() => launchProvider(offered, providerPick, lastProvider), [offered, providerPick, lastProvider])
  const chosenProvider = useMemo(() => providerById(provider, offered), [provider, offered])
  const providerName = providerNameOf(provider, chosenProvider?.name)
  /** The one that waits for a login, and its profile, on the device the session is for. */
  const signedOut = offered.find((p) => p.status === 'not_logged_in')?.id
  const signedOutProfile = signedOut === undefined
    ? undefined
    : (remote ? (memberDefaults?.device === device ? memberDefaults.profiles : undefined) : defaultProfiles)?.[signedOut]
  const logIn = useProfileAccount(signedOutProfile, machine, open)
  const signingIn = logIn.account?.state === 'signing_in' ? logIn.account : null
  const loadProviders = useOrbital((s) => s.loadProviders)
  useEffect(() => {
    if (open) void loadProviders({ machine, refresh: true })
  }, [open, machine, loadProviders])
  const lastKeys = lastLaunchKeys(provider)
  const usedHere = useMemo(() => lastUsedHere(here, provider), [here, provider])
  const modes = useMemo(() => providerModes(provider, chosenProvider) ?? BUILT_IN_MODES, [provider, chosenProvider])
  const pickedMode = modePicks[provider]
  const lastMode = usedHere?.permissionMode ?? settings[lastKeys.mode]
  const permissionMode = useMemo(() => {
    if (modes.list.some((m) => m.id === pickedMode)) return pickedMode
    return provider === DEFAULT_PROVIDER ? openedMode : openingMode(modes, lastMode)
  }, [modes, pickedMode, provider, openedMode, lastMode])
  // Another device's profiles are its own: ids from here mean nothing there,
  // so the choice is offered for this device only.
  const dirsHere = useMemo(() => dirsOfProvider(claudeDirs, provider), [claudeDirs, provider])
  const choosesDir = dirsHere.length >= 2 && !remote
  const dirPrefills = useMemo(
    () => profilePrefills({
      dirs: claudeDirs,
      planet: localPlanet,
      last: lastClaudeDir === null ? lastProfiles : { ...lastProfiles, [DEFAULT_PROVIDER]: lastClaudeDir },
      fallback: defaultClaudeDir === null ? defaultProfiles : { ...defaultProfiles, [DEFAULT_PROVIDER]: defaultClaudeDir },
    }),
    [claudeDirs, localPlanet, lastClaudeDir, defaultClaudeDir, lastProfiles, defaultProfiles],
  )
  // A dialog opened before the list arrived (a reload with it in the URL) had nothing to open on.
  const openedDir = dirsHere.some((d) => d.id === openedDirs[provider]?.id) ? openedDirs[provider] : dirPrefills[provider]
  /**
   * The profile the session runs under (spec
   * 2026-10-04-multiple-claude-directories-design § 3). Only offered with two
   * or more of the provider's; null when the server named none.
   */
  const claudeDirId = dirsHere.find((d) => d.id === dirPicks[provider])?.id ?? openedDir?.id ?? null
  const setClaudeDirId = useCallback((id: number | null) => {
    if (id !== null) setDirPicks((picks) => ({ ...picks, [provider]: id }))
  }, [provider])
  const claudeDirMonograms = useClaudeDirMonograms()
  const claudeDirName = dirsHere.find((d) => d.id === claudeDirId)?.name ?? null
  const claudeDirOrigin: ClaudeDirOrigin = {
    from: openedDir?.from ?? 'default',
    planet: openedDir?.planet,
    changed: claudeDirId !== (openedDir?.id ?? null),
  }
  /**
   * The chosen directory's catalog and its recent models: each account has
   * its own; another device's default one's there. Read again on every open,
   * so a model a CLI update added shows without a reload.
   */
  const listed = useMemo(() => providerCatalog(chosenProvider), [chosenProvider])
  const ofProfile = provider === DEFAULT_PROVIDER
  const profileCatalog = useClaudeDirCatalog(remote ? null : claudeDirId, open && ofProfile, machine, { refresh: true })
  const catalog = useMemo(
    () => (ofProfile ? profileCatalog : { models: listed ?? NO_MODELS, recent: NO_RING_STEPS, standIn: false }),
    [ofProfile, profileCatalog, listed],
  )
  const models = catalog.models
  /** The account the catalog is this device's directory's, or another device's. */
  const catalogScope = `${machine ?? ''}|${ofProfile ? '' : provider}|${remote ? '' : (claudeDirId ?? '')}`
  // Each provider keeps its own model through a look at another one.
  if (modelsProvider !== provider) {
    const next = keptModels[provider] ?? NO_PICK
    setKeptModels({ ...keptModels, [modelsProvider]: { model, overridden: modelOverridden, held: cardsHeld, scope: modelScope } })
    setModelsProvider(provider)
    setModel(next.model)
    setModelOverridden(next.overridden)
    setCardsHeld(next.held)
    setModelScope(next.scope)
    setCustomPending(false)
  }
  const pickModel = (next: string) => {
    setModelOverridden(true)
    setCardsHeld(true)
    setModelScope(catalogScope)
    setModel(next)
  }
  // A prefill's model counts as taken under the account the dialog lands on with it.
  if (modelScope === CARRIED_SCOPE && modelsProvider === provider) setModelScope(catalogScope)
  /**
   * A model picked under another profile or device that this catalog does not
   * list: never launched unchecked. Once the catalog of the account now
   * chosen is in, it goes back to the preselection.
   */
  const modelUnchecked =
    modelOverridden && model !== null && !modelByValue(model, models) && modelScope !== null && modelScope !== CARRIED_SCOPE && modelScope !== catalogScope
  useEffect(() => {
    if (open && modelUnchecked && !catalog.standIn) setModelOverridden(false)
  }, [open, modelUnchecked, catalog.standIn])
  /** What holds Launch for the model: a custom ID typed and not taken, or a pick not checked under this account. */
  const modelBlocked = customPending || modelUnchecked

  useEffect(() => {
    if (!open || !remote) return
    let live = true
    api
      .sessionDefaults(device)
      .then((defaults) => {
        if (live) setMemberDefaults({ device, progressList: defaults.progressListEnabled === true, profiles: defaults.defaultProfiles ?? {} })
      })
      .catch(() => {
        // Unread, the member offers nothing: the session starts as it always did.
        if (live) setMemberDefaults({ device, progressList: false, profiles: {} })
      })
    return () => {
      live = false
    }
  }, [open, remote, device])

  /**
   * Asked for by name, as `canLeadCrew` does. Not for another device: its
   * templates are its own, and an id from here names another one there.
   */
  const crewOffered = crewEnabled(settings) && !remote && chosenProvider?.capabilities?.crew === true
  const crewStep = withCrew && crewOffered && !step2
  /** Step 1 is covered by either second step. */
  const behind = step2 || crewStep

  const has = (capability: Capability) => sessionHas({ capabilities: chosenProvider?.capabilities }, capability)

  const canBrowse = canChooseDirectory()
  /** Only the last request's projects land: switching device twice quickly must not show the first's. */
  const projectsTicket = useRef(0)
  /**
   * The chosen device's recent directories (canvas 50g RECENT PER DEVICE).
   * `fill` puts the most recent one into an empty field, or `fallback` when
   * the device has none.
   */
  const loadProjects = useCallback((id: string, fill: false | { fallback: string }) => {
    const ticket = ++projectsTicket.current
    api
      .listProjects(id === LOCAL_DEVICE ? undefined : id)
      .then((list) => {
        if (ticket !== projectsTicket.current) return
        setProjects(list)
        if (fill) setCwd((typed) => (typed.trim() ? typed : (list[0]?.cwd ?? fill.fallback)))
      })
      .catch(() => {
        // Recent-dirs chips are a convenience; the cwd input still works without them.
        if (ticket === projectsTicket.current && fill) setCwd((typed) => (typed.trim() ? typed : fill.fallback))
      })
  }, [])

  /**
   * The chips a Without a worktree prefill carried, and the device whose
   * store holds their refs: another device has no such images.
   */
  const carried = useRef<{ device: string; chips: string[] } | null>(null)
  const removeChip = useRef<(id: string) => void>(() => {})

  /** Switching device swaps the recent directories and resets the field to that device's last one (50g). */
  const switchDevice = useCallback(
    (id: string) => {
      if (carried.current && carried.current.device !== id) {
        for (const chip of carried.current.chips) removeChip.current(chip)
        carried.current = null
      }
      setDevice(id)
      setChooserOpen(false)
      setProjects([])
      setCwd('')
      // A model picked by hand was picked from the last device's catalog; the
      // next one's may not have it. Dropping the override re-runs the
      // preselection below, which sets the model and Other again — now and
      // once the device's own catalog lands.
      setModelOverridden(false)
      setCardsHeld(false)
      setKeptModels({})
      loadProjects(id, { fallback: id === LOCAL_DEVICE ? lastLaunch(settings).cwd : '' })
    },
    [loadProjects, settings],
  )
  const browse = useCallback(() => {
    pickDirectory(cwd)
      .then((pick) => {
        if (pick.kind === 'chosen') setCwd(pick.path)
        else if (pick.kind === 'unreachable') reportFailure(UNREACHABLE_FOLDER)
      })
      .catch((err: unknown) => reportError(err, 'Could not open the folder picker'))
  }, [cwd])

  // Image intake, the same pair the detail panel mounts (spec:
  // 2026-09-20-composer-design § Image intake; canvas 9d-D). `null` is the
  // session id: this dialog has none until Launch, so the bytes go through
  // `POST /api/attachments` instead — the same handler, one route up. The drop
  // TARGET is the dialog surface rather than the well, for 9c-1's reason ("a
  // 418 px well is too small a thing to aim at while holding a file"), so the
  // ref goes to `Dialog`.
  const attachments = useAttachments(null)
  removeChip.current = attachments.remove
  const { armed: dropArmed, ref: dropTargetRef } = useImageDrop((files, folders) =>
    attachments.accept(files, 'file', folders),
  )
  /** Stable across renders (`useAttachments` memoises it), so it can be an effect dep. */
  const resetAttachments = attachments.reset
  // Dictating the first prompt (canvas 83j): the composer's states, and it never
  // launches, whatever Send when done says. Closing the dialog stops it.
  // Labs ↗ opens Settings in this dialog's place: what was typed is kept for the next open.
  const keptPrompt = useRef<string | null>(null)
  const dictation = useDictation({
    scope: open ? 'open' : 'closed',
    mount: 'dialog',
    onLeave: () => {
      keptPrompt.current = prompt.trim() ? prompt : null
    },
  })

  const harness = useLaunchHarness({
    active: open && step2,
    cwd,
    machine,
    deviceName,
    hasNote: prompt.trim().length > 0,
    reviews: has('helperQueries'),
  })
  /** What a launch from step 2 adds to the body; step 1 never starts a checklist. */
  const harnessLaunch = step2 ? harness.launch : null
  /** The template's steps still lit to ring (81h), armed once the session exists. */
  const harnessRingSteps = harnessLaunch ? harness.ringSteps : NO_RING_STEPS
  const resetHarness = harness.reset
  const crew = useCrewChoice({ active: open && crewStep, cwd })
  const crewLaunch = crewStep ? crew.start : null
  const resetCrew = crew.reset
  /**
   * Seats a Without a worktree prefill over what the open reset to: the
   * session's directory, device, mode, model, tag and Claude directory, its
   * prompt with the queued messages, and their attachments as done chips;
   * a harness launch reopens on step 2 with its template and inputs, and the
   * progress list switch is as it was launched.
   * The choices count as made by hand, so no rule or remembered pick moves
   * them.
   */
  function applyPrefill(p: NewSessionPrefill) {
    const on = deviceRow || p.device === LOCAL_DEVICE ? p.device : LOCAL_DEVICE
    setDevice(on)
    setProjects([])
    loadProjects(on, false)
    setCwd(p.cwd)
    setProviderPick(p.provider)
    setModelsProvider(p.provider)
    setModePicks(p.permissionMode ? { [p.provider]: p.permissionMode } : {})
    setEffortPicks(p.effort !== null ? { [p.provider]: p.effort } : {})
    setPrompt(p.prompt)
    if (p.tagId !== null) {
      setRememberedTag({ cwd: p.cwd, tagId: p.tagId, pickedByHand: true })
      setTagId(p.tagId)
      setManualOverride(true)
    }
    if (p.model !== null) {
      setModel(p.model)
      setModelOverridden(true)
      setModelScope(CARRIED_SCOPE)
    }
    if (p.claudeDirId !== null) {
      const carriedDir: ProfilePrefill = { id: p.claudeDirId, from: 'planet', planet: p.title ?? '' }
      setOpenedDirs((opened) => ({ ...opened, [p.provider]: carriedDir }))
    }
    carried.current = { device: on, chips: attachments.adoptRefs(p.attachments) }
    if (p.progressList !== null) setProgressPick(p.progressList)
    if (p.harness) {
      setWithHarness(true)
      harness.seed(p.harness)
    }
  }

  // Reset + prefill from settings on the false -> true transition only (not
  // on every re-render while already open, which would clobber typing).
  const wasOpenRef = useRef(false)
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      const planetDevice = selectedSession?.cwd ? deviceOf(selectedSession) : undefined
      const startDevice = deviceRow ? openingDevice(options, rememberedDevice(), planetDevice) : LOCAL_DEVICE
      // The selected planet lends its directory only on its own device; the
      // last launch's directory is this device's.
      const planet = planetDevice === startDevice ? selectedSession : null
      const opening = openingLaunch(settings, planet, tags)
      const startCwd = planet || startDevice === LOCAL_DEVICE ? opening.cwd : ''
      setDevice(startDevice)
      carried.current = null
      setChooserOpen(false)
      setCwd(startCwd)
      setOpenedMode(opening.permissionMode)
      setProviderPick(null)
      setModePicks({})
      setEffortPicks({})
      setKeptModels({})
      setPrompt('')
      setRememberedTag(opening.tag)
      setTagId(opening.tag?.tagId ?? null)
      setManualOverride(false)
      setMatchedTagId(null)
      setMatchedRuleId(null)
      setNewTagDraft(null)
      setMadeTagId(null)
      setModel(null)
      setModelOverridden(false)
      setCardsHeld(false)
      setModelScope(null)
      setCustomPending(false)
      setProgressPick(null)
      setPending(false)
      setWithHarness(false)
      resetHarness()
      setWithCrew(false)
      resetCrew()
      setQuestion(null)
      setMissingDir(null)
      setViewing(null)
      setDirPicks({})
      setOpenedDirs(dirPrefills)
      setProjects([])
      // Another device without a planet to start from opens on its most recent directory.
      loadProjects(startDevice, startDevice !== LOCAL_DEVICE && !startCwd ? { fallback: '' } : false)
      setPrefill(pendingPrefill)
      if (pendingPrefill) applyPrefill(pendingPrefill)
      // A tip's prompt: only the text, over what the open reset to.
      const seededPrompt = useNewSessionPrefill.getState().prompt
      if (!pendingPrefill && seededPrompt) setPrompt(seededPrompt)
    }
    // The prefill is for one open: cancelling leaves both sessions as they were.
    if (!open && wasOpenRef.current) {
      setPrefill(null)
      // A prompt left for Labs ↗ is the next open's, the way a tip's is.
      useNewSessionPrefill.setState({ prefill: null, prompt: keptPrompt.current })
      keptPrompt.current = null
    }
    // Closing drops the chips and aborts whatever was still uploading — a
    // dialog that was dismissed is not a turn that will be sent. The chips a
    // LAUNCH took are already gone from the list by then, so a queued launch
    // waiting on its uploads is untouched by this.
    if (!open && wasOpenRef.current) resetAttachments()
    wasOpenRef.current = open
    // Settings, tags and the selected planet are read on the open transition only: a launch writes
    // its choices back while the dialog is closing, and that must not re-run
    // the reset.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, resetAttachments, resetHarness, resetCrew])

  // Preselection, in the order 4b describes: this project's last model when
  // the toggle allows it, otherwise the Settings default, otherwise the first
  // row the catalog offers (the default may name a model this install does
  // not have). A manual pick wins over all of it.
  const rememberPerProject = settings.remember_model_per_project !== 'false'
  const lastModelHere = (ofProfile ? here?.lastModel : usedHere?.model) ?? null
  // A terminal-launched session only ever has a `resolved_model` (`GET
  // /api/projects` returns it honestly, never the SDK `value`), so this has
  // to accept either kind of id — see `modelByAnyId`.
  const lastModelRow = modelByAnyId(lastModelHere, models)
  // The progress list (spec 2026-11-09-progress-list-design; canvas 67f):
  // offered only while the device the session runs on has it on in Labs —
  // this Mac's setting here, a member's own defaults there, where a build
  // without the field offers none — and on when this directory's last
  // session launched from here had it, unless switched now.
  const progressOffered = has('progressList') && (remote
    ? memberDefaults?.device === device && memberDefaults.progressList
    : progressListEnabled(settings))
  const lastProgressListHere = here?.lastProgressList === true
  const progressList = progressOffered && (progressPick ?? lastProgressListHere)
  //
  // An id no catalog row names — a model picked through Other that has run
  // here, or a custom Settings default — preselects Other holding that id
  // as a custom ID, already trusted: it has run or been validated before,
  // so it is not probed again.
  const preferredModel = ofProfile
    ? (rememberPerProject ? lastModelHere : null) || settings.default_model || null
    : openingModel(chosenProvider, rememberPerProject ? lastModelHere : null, settings[lastKeys.model])
  const defaultModel = ofProfile ? (settings.default_model ?? null) : openingModel(chosenProvider, null, null)
  const chosenModel = providerModel(chosenProvider, model)
  /** null for a model without levels, and for Claude, which has none here. */
  const wantedEffort = effortPicks[provider] ?? usedHere?.effort ?? settings[lastKeys.effort]
  const effort = useMemo(() => effortFor(chosenModel, wantedEffort), [chosenModel, wantedEffort])
  /** The model that keeps a card of its own (spec 2026-11-27-recent-model-cards-design): a planet's, else the preselection. */
  const preselectedModel = (prefill?.provider === provider ? prefill.model : null) ?? preferredModel
  /** Not seated yet: the pass that opens the dialog would put the preselection over the prefill's model. */
  const prefillWaits = pendingPrefill !== null && prefill !== pendingPrefill
  useEffect(() => {
    if (!open || prefillWaits || modelOverridden || models.length === 0) return
    const row = modelByAnyId(preferredModel, models)
    setModel(preferredModel && !row ? preferredModel : (row ?? models[0]).value)
  }, [open, prefillWaits, modelOverridden, models, preferredModel])

  /**
   * What the cards are drawn from, held once a model is picked by hand. The
   * row fades out and in when that changes under it — another profile,
   * another device, this open's fresh read bringing other recent models
   * (canvas 72c: "switching profile still fades the row out and in"). The
   * outgoing row keeps what it was drawn with.
   */
  const cardSource = useHeldCardSource(
    { models, recent: catalog.recent, preselected: preselectedModel, standIn: catalog.standIn },
    catalogScope,
    cardsHeld,
  )
  const catalogId = `${catalogScope}|${cardSource.models.map((m) => m.value).join(',')}|${cardSource.recent.join(',')}`
  const modelRow = useNoticeSwap(useMemo(() => ({ id: catalogId, ...cardSource }), [catalogId, cardSource]))
  const rowCatalog = modelRow.shown?.id === catalogId ? cardSource : (modelRow.shown ?? cardSource)

  // Debounced auto-match: re-preview whenever cwd or permission mode
  // changes, and (unless the user has manually overridden) adopt the match.
  useEffect(() => {
    if (!open || !cwd.trim()) {
      setMatchedTagId(null)
      setMatchedRuleId(null)
      return
    }
    let live = true
    const timer = setTimeout(() => {
      // Another device's rules decide its sessions' tags: its answer names its
      // own tag, read here as this device's tag of the same name, and its own
      // rule, which this device's list does not hold.
      const preview = machine
        ? Promise.all([api.previewRule({ cwd, title: '', permissionMode, machine }), api.listTags(machine)]).then(
            ([answer, theirs]) => ({ tagId: localTagOf(answer.tagId, theirs, tags), ruleId: null }),
          )
        : api.previewRule({ cwd, title: '', permissionMode })
      preview
        .then(({ tagId: matched, ruleId }) => {
          if (!live) return
          setMatchedTagId(matched)
          setMatchedRuleId(ruleId)
          if (manualOverride) return
          setTagId(rememberedTag?.cwd === cwd.trim() ? rememberedTag.tagId : matched)
        })
        .catch(() => {
          // Preview is best-effort; leave whatever tag selection stands.
        })
    }, PREVIEW_DEBOUNCE_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [open, cwd, permissionMode, manualOverride, rememberedTag, machine, tags])

  function handleSelectTag(id: number) {
    setManualOverride(true)
    setTagId((current) => (current === id ? current : id))
  }

  const dirState = useDirectoryState(cwd, open, machine)
  const dirLine = directoryLine(dirState, remote ? deviceName : thisDevice())
  // The WORKTREE group's repository and choice (canvas 63a). Asked while the
  // path is a directory or not yet known to be anything else.
  const worktree = useWorktreeChoice(
    cwd,
    open && (dirState === null || dirState === 'directory'),
    machine,
    // Without a worktree, in the directory it was asked for.
    prefill?.replaces != null && cwd.trim() === prefill.cwd,
  )
  const setWorktreeLaunchError = worktree.setLaunchError
  /** RECENT, with a worktree's directory shown as its repository, once. */
  const recent = useMemo(() => recentDirectories(projects), [projects])

  const launchAttempt = useLaunchAttempt()

  /** The launch itself, with the question's answers when it was asked. */
  const managesMcp = has('mcpConfig')
  const worktreeLaunch = worktree.launch
  const worktreeBlocked = worktree.blocked
  const launch = useCallback(async (mcpjson?: McpjsonDecisions) => {
    setPending(true)
    try {
      // The queued launch — the dialog's version of the panel's queued send
      // (spec § Send). The refs have to travel in the launch request itself, so
      // an upload still in flight is WAITED for rather than dropped:
      // `takeForSend` empties the well now and resolves with whatever landed. A
      // failed chip is not in the turn and stays behind, so this is skipped
      // entirely when nothing is armed.
      const { images, files } = attachments.armed
        ? await attachments.takeForSend()
        : { images: [], files: [] }
      const refs = images.map((image) => image.entry.ref)
      // Through the store, not `api.createSession` directly: the launch has to
      // subscribe to the new session's topic before its request goes out, and
      // the socket is the store's to reach.
      // See `docs/fixes/first-turn-can-outrun-the-ws-subscription.md`.
      const body = {
        cwd: cwd.trim(),
        prompt: promptWithFiles(prompt, files.map((file) => file.path)),
        permissionMode,
        tagId: tagId ?? undefined,
        model: model ?? undefined,
        // Unnamed, it is the profile's, as from a client that knows no other.
        ...(picksProvider ? { provider } : {}),
        ...(effort !== null ? { effort } : {}),
        // A directory gone between Launch's check and the spawn is refused,
        // not written as a session that never runs.
        requireDirectory: true,
        // Only when the choice was offered: with one directory nothing changes.
        ...(choosesDir && claudeDirId !== null ? { claudeDirId } : {}),
        // Omitted rather than sent empty: absent and `[]` mean the same thing to
        // the server, and every existing body assertion stays true.
        ...(refs.length > 0 ? { attachments: refs } : {}),
        ...(mcpjson ? { mcpjson } : {}),
        ...(machine ? { machine } : {}),
        ...(worktreeLaunch ? { worktree: worktreeLaunch } : {}),
        // Its kickoff is the first turn, the prompt appended to it as a note.
        ...(harnessLaunch ? { harness: harnessLaunch } : {}),
        ...(crewLaunch ? { crew: crewLaunch } : {}),
        // What is still lit of the template's marked steps (`Feature - Armed
        // alert` 81h), armed by the Mac together with the harness.
        ...(harnessLaunch && harnessRingSteps.length > 0 ? { ringSteps: [...harnessRingSteps] } : {}),
        // Sent on or off whenever the switch was offered: the server
        // remembers only a choice made here, per directory. A launch on a
        // harness has no list and leaves the remembered choice alone (spec
        // 2026-11-09-progress-list-design § Turning it on).
        ...(progressOffered && !harnessLaunch ? { progressList } : {}),
      }
      // One id per attempt: Launch pressed again on the same form after a
      // lost answer repeats it, and the server answers instead of launching twice.
      const sessionId = await launchSession({ ...body, sessionId: launchAttempt.idFor(body) }, images)
      launchAttempt.settle()
      // A tag is remembered only when it was the user's pick — this launch's,
      // or the previous one's left standing — never a rule's match or the
      // selected planet's tag.
      const pickedTag =
        tagId != null &&
        (manualOverride ||
          (rememberedTag?.pickedByHand && rememberedTag.cwd === cwd.trim() && rememberedTag.tagId === tagId))
      // The directory and its tag are this device's to remember: another
      // device's path would prefill a field that asks this one.
      const lastKeys = lastLaunchKeys(provider)
      rememberLaunch({
        [lastKeys.mode]: permissionMode,
        // Claude's model is remembered by its folder and its default is a setting.
        ...(!ofProfile && model ? { [lastKeys.model]: model } : {}),
        ...(effort !== null ? { [lastKeys.effort]: effort } : {}),
        ...(remote ? {} : { new_session_last_cwd: cwd.trim(), new_session_last_tag: pickedTag ? String(tagId) : '' }),
      })
      if (showDevice) rememberDevice(device)
      // The server stores the directory choice itself (the phone cannot write
      // settings); the store only learns it for the next open.
      if (choosesDir && claudeDirId !== null) {
        useOrbital.setState((s) => ({
          lastProfiles: { ...s.lastProfiles, [provider]: claudeDirId },
          ...(provider === DEFAULT_PROVIDER ? { lastClaudeDir: claudeDirId } : {}),
        }))
      }
      // The session that could not get its worktree goes now this one runs.
      if (prefill) replacedByLaunch(prefill)
      onClose()
      await select(sessionId)
    } catch (err) {
      // A worktree the server could not make is said where it was chosen
      // (63c A4), and the dialog stays as it was; anything else is reported.
      // From step 2 that group is hidden, so the dialog steps back to it, the
      // harness choice kept for the next With harness… (as the phone does).
      const refused = worktreeLaunch ? worktreeLaunchError(err) : null
      if (refused) {
        setQuestion(null)
        setMissingDir(null)
        setWithHarness(false)
        setWithCrew(false)
        setWorktreeLaunchError(refused.message || 'Orbital could not make the worktree.')
      } else reportError(err, 'Failed to launch session')
    } finally {
      setPending(false)
    }
  }, [cwd, prompt, permissionMode, tagId, manualOverride, rememberedTag, model, choosesDir, claudeDirId, onClose, select, launchSession, attachments, machine, remote, showDevice, device, worktreeLaunch, progressOffered, progressList, setWorktreeLaunchError, launchAttempt, harnessLaunch, harnessRingSteps, crewLaunch, prefill, picksProvider, provider, effort, ofProfile])

  /**
   * Launch: asks about the project's undecided `.mcp.json` servers first,
   * when it has any; a project without launches as it always did. Nothing
   * spawns until the question is answered (47e "Trigger").
   */
  const handleLaunch = useCallback(async () => {
    if (!cwd.trim() || pending || worktreeBlocked || modelBlocked) return
    // Step 2 launches with the harness or the crew, or not at all: a plain launch is step 1's.
    if ((step2 && !harnessLaunch) || (crewStep && !crewLaunch)) return
    setPending(true)
    setChooserOpen(false)
    // Asked again rather than read off the line: the field may have changed
    // since its answer, and a folder may have been made meanwhile. A failed
    // ask launches, and `requireDirectory` still refuses a missing directory.
    const dir = await api.directoryState(cwd.trim(), machine).catch(() => null)
    if (dir && dir.state !== 'directory') {
      setPending(false)
      if (dir.state === 'missing') setMissingDir(dir.path)
      return
    }
    // Asked for the provider that reads the answers.
    const servers = managesMcp
      ? await undecidedBeforeLaunch(
          cwd.trim(),
          choosesDir && claudeDirId !== null ? claudeDirId : undefined,
          machine,
        )
      : []
    if (servers.length > 0) {
      setPending(false)
      setQuestion({ servers, answers: {} })
      return
    }
    await launch()
  }, [cwd, pending, worktreeBlocked, modelBlocked, choosesDir, claudeDirId, launch, machine, step2, harnessLaunch, crewStep, crewLaunch, managesMcp])

  /**
   * *Create and launch*. A directory just made has no `.mcp.json` to ask
   * about, so the launch goes straight out.
   */
  const handleCreateAndLaunch = useCallback(async () => {
    if (!missingDir || pending) return
    setPending(true)
    try {
      await api.createDirectory(missingDir, machine)
    } catch (err) {
      setPending(false)
      reportError(err, 'Could not create the folder')
      return
    }
    setMissingDir(null)
    await launch()
  }, [missingDir, pending, launch, machine])

  const decisions = question ? decisionsOf(question.servers, question.answers) : null

  /** Start session: only once every server has an answer (47e). */
  const handleStart = useCallback(async () => {
    if (!decisions || pending) return
    await launch(decisions)
  }, [decisions, pending, launch])

  /** ← Back and esc: the launch is cancelled, the form is where it was (47e "Back / dismiss"). */
  const backToForm = useCallback(() => {
    setQuestion(null)
    setMissingDir(null)
    setViewing(null)
  }, [])

  // `composer.start` launches from anywhere in the dialog, and
  // `composer.next-claude-dir` steps to the next Claude directory in Settings
  // order, skipping missing ones (canvas 44f "Keyboard").
  useEffect(() => {
    if (!open) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (matches(command('composer.start').chords[0], e)) {
        e.preventDefault()
        void (missingDir ? handleCreateAndLaunch() : question ? handleStart() : handleLaunch())
      } else if (!question && !missingDir && !behind && choosesDir && matches(command('composer.next-claude-dir').chords[0], e)) {
        e.preventDefault()
        setClaudeDirId(nextClaudeDir(dirsHere, claudeDirId))
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [open, question, missingDir, handleLaunch, handleStart, handleCreateAndLaunch, choosesDir, dirsHere, claudeDirId, setClaudeDirId, behind])

  const matchedRule = matchedRuleId != null ? rules.find((r) => r.id === matchedRuleId) : undefined
  const showAutoCaption = !manualOverride && matchedTagId != null && tagId === matchedTagId
  // Canvas `Feature - Tag chips` 80c: while + New tag is a field the caption says what Enter does.
  const tagHint =
    newTagDraft != null
      ? existingTag(tags, newTagDraft)
        ? '· already a tag · Enter picks it'
        : '· Enter creates · esc cancels'
      : madeTagId != null && tagId === madeTagId
        ? '· new tag · no rules yet'
        : showAutoCaption
          ? `· auto-matched by rule${matchedRule ? ` ${matchedRule.pattern}` : ''}`
          : null
  const selectedTag = tagId != null ? tags.find((t) => t.id === tagId) : undefined
  const fallbackTag = tags.find((t) => t.is_default === 1)
  const footerTagName = (selectedTag ?? fallbackTag)?.name
  // What the launch would actually carry, which is what the footer promises: a
  // failed chip is not in the turn (it says so itself, on the chip), and a chip
  // mid-exit is already gone as far as the summary is concerned.
  const chipCount = attachments.items.filter((c) => c.state !== 'failed' && !c.exiting).length

  const modesNote = MODES_NOTE[modeShapeOf(modes.list)]
  const projectName = cwd.trim().replace(/\/+$/, '').split('/').pop() ?? ''

  /** The footer summary (canvas 4b): the session's shape, as the launch would carry it. */
  const launchCaption =
      // canvas 4b: unconditional summary line — `Sonnet 4.5 · acceptEdits · search-indexer`.
      // 9d-D puts the attachment count in front of it (`1 image · spawns a new
      // planet in WORK`): the footer is where the session's shape is
      // summarised, and what it is carrying is part of that shape. The count
      // leads because it is the part that just changed.
      // 63a: while a worktree error stands, the line says what Launch waits for.
      worktree.problems.some((p) => p.field !== 'launch') ? (
        'Fix the worktree line above to launch'
      ) : (
      <>
        {/* One template string, not JSX text: a trailing space before a
            newline is stripped by JSX, which would run the count straight
            into the model name. */}
        {chipCount > 0 && `${chipCount} image${chipCount === 1 ? '' : 's'} · `}
        {/* 84c: the provider leads, while there is one to choose. */}
        {picksProvider ? `${providerName} · ` : null}
        {modelByValue(model, models)?.shortVersion ?? model ?? 'default model'} ·{effort !== null ? ` ${effort} ·` : ''}{' '}
        {modes.list.find((m) => m.id === permissionMode)?.name ?? permissionMode}
        {/* 67f: the summary says whether the session starts with a list; one on a harness never does. */}
        {progressOffered && step2 ? ' · no progress list' : progressList ? ' · progress list' : null}
        {/* Spec § The footer summary: where the worktree comes from. */}
        {worktreeLaunch ? ` · ${worktreeSummary(worktree.branch, worktreeLaunch.base)}` : null}
        {/* 50g `gFoot`: the device, once there is a choice of one. */}
        {showDevice ? ` · on ${remote ? deviceName : 'this device'}` : null}
        {choosesDir && claudeDirName ? ` · under ${claudeDirName}` : null}
        {footerTagName ? <> · <span className="text-ink-300">{footerTagName.toUpperCase()}</span></> : null}
      </>
      )

  /**
   * Step 2's shell (canvas 65a): ‹ and esc go back to step 1, the header names
   * the directory, and the primary is Launch with harness. The summary says
   * what it waits for; once ready, the harness leads and step 1's shape follows.
   */
  const backToStepOne = () => setWithHarness(false)
  const harnessReady = !harness.blocked
  // What holds Launch with harness back in step 1, which step 2 hides: said
  // first, since only ‹ Back can fix it. Step 1's own wording where it has one.
  const stepOneBlock = blocksLaunch(dirState)
    ? `${dirLine ?? 'The directory is not a folder'} · fix it in ‹ Back to launch`
    : worktree.problems.some((p) => p.field !== 'launch')
      ? 'Fix the worktree line in ‹ Back to launch'
      : worktreeBlocked
        ? 'Fetching origin for the worktree…'
        : modelBlocked
          ? 'Take or clear the custom model ID in ‹ Back to launch'
          : null
  const harnessShell = step2
    ? {
        title: 'With a harness',
        eyebrow: 'LAUNCH · NEW SESSION',
        onClose: backToStepOne,
        headerLead: (
          <button
            type="button"
            onClick={backToStepOne}
            aria-label="Back to New session"
            className="grid size-8 shrink-0 place-items-center rounded-lg border border-line/14 fs-16 text-ink-500/80 transition-colors hover:border-line/30 hover:text-ink-100"
          >
            ‹
          </button>
        ),
        headerAction: (
          <span className="max-w-[320px] truncate font-mono fs-11 text-ink-900/60" title={cwd.trim()}>
            {shortenPath(cwd.trim())}
            {showDevice ? ` · ${remote ? deviceName : 'this device'}` : ''}
          </span>
        ),
        footerCaption: stepOneBlock ? (
          <span className="text-ink-200/88">{stepOneBlock}</span>
        ) : harnessReady ? (
          <>
            {`${harness.summary} · `}
            {launchCaption}
          </>
        ) : (
          // 65b BLOCKED, CALMLY: the brighter ink says what is missing; nothing is red.
          <span className="text-ink-200/88">{harness.summary}</span>
        ),
        footer: (
          <>
            <Button variant="ghost" size="lg" onClick={backToStepOne} disabled={pending}>
              ‹ Back
            </Button>
            <Button
              variant="primary"
              size="lg"
              onClick={() => void handleLaunch()}
              disabled={
                pending || !harnessReady || !cwd.trim() || blocksLaunch(dirState) || worktreeBlocked || modelBlocked
              }
            >
              Launch with harness <span className="font-mono fs-10 opacity-70">{shortcutLabel('composer.start')}</span>
            </Button>
          </>
        ),
      }
    : null

  /** 86e: ← Back and esc go to step 1, and the footer says what the crew is. */
  const leaveCrewStep = () => setWithCrew(false)
  const crewShell = crewStep
    ? {
        title: 'New session with a crew',
        eyebrow: 'LAUNCH · CREW',
        onClose: leaveCrewStep,
        headerAction: undefined,
        footerLead: (
          <Button variant="ghost" size="lg" onClick={leaveCrewStep} disabled={pending}>
            ← Back
          </Button>
        ),
        footerCaption: stepOneBlock ? <span className="text-ink-200/88">{stepOneBlock}</span> : crew.summary,
        footer: (
          <Button
            variant="primary"
            size="lg"
            onClick={() => void handleLaunch()}
            disabled={pending || !crewLaunch || !cwd.trim() || blocksLaunch(dirState) || worktreeBlocked || modelBlocked}
          >
            Launch with crew <span className="font-mono fs-10 opacity-70">{shortcutLabel('composer.start')}</span>
          </Button>
        ),
      }
    : null

  const ready = decisions !== null
  // The question swaps the dialog's content in the same shell (47a): the
  // header, the footer and the body change; the frame does not move.
  const questionShell = question
    ? {
        title: questionTitle(question.servers.length),
        // 47a: the launch's eyebrow, naming the project.
        eyebrow: `LAUNCH · ${projectName.toUpperCase()}`,
        onClose: backToForm,
        headerAction: undefined,
        headerLead: undefined,
        headerMeta: question.servers.length > 1 ? `${question.servers.length} servers` : undefined,
        lead: <McpjsonIntro count={question.servers.length} where={remote ? deviceName : undefined} />,
        bodyInset: 'list' as const,
        footerLead: (
          <Button variant="ghost" size="lg" onClick={backToForm}>
            ← Back
          </Button>
        ),
        footerCaption: answerSummary(question.servers, question.answers),
        footer: (
          <Button
            variant={ready ? 'primary' : 'primary-unready'}
            size="lg"
            aria-disabled={!ready || undefined}
            disabled={pending}
            onClick={() => void handleStart()}
          >
            Start session
            {/* 47a/47e: the keycap inside the button — a dark wash on the
                accent fill, a hairline on the outline. */}
            <span
              className={[
                'rounded-[5px] font-mono fs-13 font-medium tracking-[0.04em]',
                ready ? 'bg-space-deep/14 px-1.5 py-0.5' : 'border border-line/12 px-[5px] py-px',
              ].join(' ')}
            >
              {shortcutLabel('composer.start')}
            </span>
          </Button>
        ),
      }
    : null

  // The missing-directory question, in the same shell (spec
  // 2026-10-12-new-session-missing-directory-design § 2). Copy and layout
  // provisional until the canvas draws it.
  const missingDirShell = missingDir
    ? {
        title: 'Create this folder?',
        eyebrow: `LAUNCH · ${projectName.toUpperCase()}`,
        onClose: backToForm,
        headerAction: undefined,
        headerLead: undefined,
        footerLead: (
          <Button variant="ghost" size="lg" onClick={backToForm}>
            ← Back
          </Button>
        ),
        footerCaption: undefined,
        footer: (
          <Button variant="primary" size="lg" disabled={pending} onClick={() => void handleCreateAndLaunch()}>
            Create and launch <span className="font-mono fs-10 opacity-70">{shortcutLabel('composer.start')}</span>
          </Button>
        ),
      }
    : null

  return (
    <>
      <Dialog
        open={open}
        title="New session"
        eyebrow="LAUNCH"
        size="2xl"
        onClose={onClose}
        surfaceRef={dropTargetRef}
        dropArmed={dropArmed && !question && !missingDir}
        headerAction={
          choosesDir && dirsHere.length > CLAUDE_DIR_SEGMENTS_MAX ? (
            <ClaudeDirHeaderControl
              dirs={dirsHere}
              monograms={claudeDirMonograms}
              value={claudeDirId}
              defaultId={ofProfile ? defaultClaudeDir : (defaultProfiles[provider] ?? null)}
              origin={claudeDirOrigin}
              onChange={setClaudeDirId}
            />
          ) : undefined
        }
        footerCaption={launchCaption}
        footer={
          <>
            <Button variant="ghost" size="lg" onClick={onClose} disabled={pending}>
              Cancel
            </Button>
            {/* 65c: one outlined button, only while the Harness switch is on; never primary, no shortcut. */}
            {harnessOn && (
              <Button
                variant="ghost"
                size="lg"
                onClick={() => setWithHarness(true)}
                // The phone's rule: step 2 reads templates for a directory, so it needs one.
                disabled={pending || !cwd.trim() || blocksLaunch(dirState)}
              >
                <HarnessGlyph />
                With harness…
              </Button>
            )}
            {/* 86e: next to With harness…, and works the same way. */}
            {crewOffered && (
              <Button variant="ghost" size="lg" onClick={() => setWithCrew(true)} disabled={pending || !cwd.trim() || blocksLaunch(dirState)}>
                With crew…
              </Button>
            )}
            <Button
              variant="primary"
              size="lg"
              onClick={() => void handleLaunch()}
              disabled={pending || !cwd.trim() || blocksLaunch(dirState) || worktreeBlocked || modelBlocked}
            >
              Launch session <span className="font-mono fs-10 opacity-70">{shortcutLabel('composer.start')}</span>
            </Button>
          </>
        }
        {...harnessShell}
        {...crewShell}
        {...questionShell}
        {...missingDirShell}
      >
        {/* Hidden rather than unmounted while the question is up, so Back
            finds every field — the custom model's text included — as it was. */}
        <div hidden={question !== null || missingDir !== null} className="h-full">
          {/* 20px between field groups, 8px inside one (canvas 1d). */}
          <div className={crewStep ? `relative ${CREW_STEP_GRID}` : 'flex h-full flex-col gap-5'}>
            {/* Everything but FIRST PROMPT steps back to .35 while a drop is armed —
                9c-1's "the transcript drops to 35 % so nothing competes", read into
                this mount: the marker is the only lit thing, and the field it
                replaces is the only group that keeps its brightness. The groups are
                wrapped rather than dimmed one by one so the 20px rhythm survives. */}
            {/* Canvas 65a/65b: step 2 takes step 1's place. Step 1's columns stay
                laid out underneath, invisible and inert, so Back finds every field
                as it was. 65e: in step 1 the columns scroll on their own and FIRST
                PROMPT takes the height they leave; in step 2 the templates take it
                and the note keeps its three lines. The 4px inset keeps the fields'
                focus rings inside the scroll's clip. Step 2 clips rather than
                hides: a hidden box still scrolls, and it would keep step 1's
                scroll offset and slide the templates up out of view. */}
            <div
              className={[
                'min-h-0',
                // The crew's step is a grid with FIRST PROMPT in it, so step 1 leaves the flow, and must not take its clicks.
                crewStep
                  ? 'invisible absolute inset-0 overflow-clip'
                  : step2
                    ? 'relative flex-1 overflow-clip'
                    : 'relative -m-1 flex-[0_1_auto] overflow-y-auto p-1',
              ].join(' ')}
            >
            <div
              data-content-dim
              inert={behind || undefined}
              // Canvas 63a: two columns 28px apart — where the session runs on
              // the left, how it runs on the right — 18px between groups.
              className={[
                'grid grid-cols-2 items-start gap-7',
                dropArmed ? 'opacity-35' : '',
                behind ? 'invisible' : '',
              ].join(' ')}
            >
              <div className="flex min-w-0 flex-col gap-[18px]">
              {showDevice && (
                // Canvas 50g DEVICE FIRST: above the directory, which only
                // means something on a device.
                <div className="flex flex-col gap-2">
                  <FieldLabel>
                    <span id="new-session-device">DEVICE</span>
                    <span aria-hidden className="flex-1" />
                    <span className="tracking-[0.06em] text-ink-900/50">where the session runs</span>
                  </FieldLabel>
                  <Select
                    variant="device"
                    aria-labelledby="new-session-device"
                    className="w-full"
                    value={device}
                    onChange={switchDevice}
                    footer="PHONES DRIVE SESSIONS · THEY DON'T RUN THEM"
                    options={options.map((o) => ({
                      value: o.id,
                      label: o.label,
                      sub: o.sub,
                      inert: o.inert,
                      glyph: <KindGlyph kind={o.kind} untitled />,
                    }))}
                  />
                </div>
              )}

              {/* Relative and above the groups after it: the folder chooser hangs over them (50g). */}
              <div className="relative z-[2] flex flex-col gap-2">
                <FieldLabel htmlFor="new-session-cwd">
                  PROJECT DIRECTORY
                  {remote && <span className="tracking-[0.04em] text-ink-900/60">on {deviceName}</span>}
                </FieldLabel>
                <div className="flex gap-2">
                  <DirectoryField
                    id="new-session-cwd"
                    value={cwd}
                    onChange={setCwd}
                    projects={projects}
                    onFocus={() => setChooserOpen(false)}
                  />
                  {remote ? (
                    // Only this desktop has a system dialog; another device gets the chooser (50g).
                    <Button
                      variant="ghost"
                      size="field"
                      title={`Browses ${deviceName}’s folders`}
                      aria-expanded={chooserOpen}
                      onClick={() => setChooserOpen((o) => !o)}
                    >
                      Browse {deviceName}…
                    </Button>
                  ) : (
                    canBrowse && (
                      <Button variant="ghost" size="field" onClick={browse}>
                        Browse…
                      </Button>
                    )
                  )}
                </div>
                {dirLine && (
                  // Copy and colour provisional until the canvas draws the line.
                  <p className="flex items-center gap-2 px-0.5 fs-12 text-warning">
                    <span aria-hidden className="font-mono fs-11">!</span>
                    {dirLine}
                  </p>
                )}
                {recent.length > 0 && (
                  <div
                    className={['flex flex-wrap items-center gap-1.5', chooserOpen ? 'invisible' : ''].join(' ')}
                    role="group"
                    aria-label="Recent directories"
                  >
                    <span className="mr-0.5 shrink-0 font-mono fs-10 tracking-[0.08em] text-ink-900/50">
                      RECENT
                    </span>
                    {/* Recent paths are mono pills in 1d (3px/9px, 10.5px), not the
                        sans tag chips the TAG row uses — kept as plain buttons. */}
                    {recent.slice(0, 4).map(({ cwd: dir }) => (
                      <button
                        key={dir}
                        type="button"
                        title={dir}
                        data-active={dir === cwd}
                        onClick={() => setCwd(dir)}
                        className="rounded-full border border-line/14 px-[9px] py-[3px] font-mono fs-10.5 text-ink-500/75 transition-colors hover:border-accent/40 data-[active=true]:border-accent/50 data-[active=true]:text-ink-100"
                      >
                        {shortenPath(dir)}
                      </button>
                    ))}
                  </div>
                )}
                {chooserOpen && remote && (
                  <FolderChooser
                    // A fresh chooser per device: it opens where that device's field points.
                    key={device}
                    machine={device}
                    name={deviceName}
                    kind={options.find((o) => o.id === device)?.kind ?? 'headless'}
                    start={cwd}
                    recents={projects}
                    onChoose={(path) => {
                      setCwd(path)
                      setChooserOpen(false)
                    }}
                    onCancel={() => setChooserOpen(false)}
                  />
                )}
              </div>

              {/* Canvas 63a: WORKTREE under the directory it is about — only for a
                  git repository on the chosen device; nothing at all otherwise. The
                  answer lands after the dialog is up, so the group unfolds into its
                  room rather than shoving the dialog taller in one frame. */}
              <Collapse open={worktree.repo !== null} pull={-WORKTREE_GAP_PX} unclip>
                {worktree.repo && <WorktreeGroup choice={worktree} tags={tags} />}
              </Collapse>

              {/* Canvas 67f: under the worktree group, among how the session
                  starts; only while Settings → Labs has the progress list on. */}
              {progressOffered && (
                <div className="flex flex-col gap-2">
                  <FieldLabel>
                    PROGRESS LIST
                    <span aria-hidden className="flex-1" />
                    <span className="tracking-[0.06em] text-ink-900/50">Labs</span>
                  </FieldLabel>
                  <div className="flex gap-3 rounded-[9px] border border-line/18 bg-space/60 px-3 pt-[11px] pb-3">
                    <SwitchButton
                      on={progressList}
                      label="The agent keeps a progress list"
                      onChange={setProgressPick}
                      className="mt-0.5"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="fs-13 font-semibold text-ink-100">The agent keeps a progress list</div>
                      <div className="mt-[3px] fs-12 leading-[1.45] text-pretty text-ink-900/78">
                        What it is going to do and how far it has got. You only read it.
                      </div>
                    </div>
                  </div>
                </div>
              )}

              </div>

              <div className="flex min-w-0 flex-col gap-[18px]">
              {/* Canvas 84c: PROVIDER heads the column, above everything it decides. */}
              {picksProvider && (
                <ProviderField
                  // Another device's providers are its own, and so is why one cannot run.
                  key={device}
                  providers={offered}
                  value={provider}
                  lastHere={lastProvider}
                  onChange={setProviderPick}
                  onSettings={() => openSettingsSection('experimental', { persist: false })}
                  onLogIn={logIn.refused === null ? logIn.actions.onLogIn : undefined}
                  signingIn={signingIn && (signedOut ?? null)}
                  signInNote={signingIn && (
                    <>
                      {signingInTitle(signingIn)}. <SignInNote account={signingIn} onOpenPage={logIn.actions.onOpenPage} onUseCode={logIn.actions.onUseCode} />
                    </>
                  )}
                  onCancelLogIn={signingIn?.from === null ? logIn.actions.onCancel : undefined}
                  logInProblem={logIn.error ?? (logIn.account?.state === 'signed_out' ? logIn.account.message : null)}
                />
              )}

              {/* Canvas 63a: PROFILE comes right above the models
                  it decides (canvas 44c). Two or three profiles sit in the form; four
                  or more move to the header control. */}
              {choosesDir && dirsHere.length <= CLAUDE_DIR_SEGMENTS_MAX && (
                <div className="flex flex-col gap-2">
                  <FieldLabel>
                    <span className="shrink-0 whitespace-nowrap">PROFILE</span>
                    <span className="min-w-0 truncate tracking-[0.04em] text-ink-900/60">
                      · {claudeDirOriginHint(claudeDirOrigin)}
                    </span>
                    <span aria-hidden className="flex-1" />
                    {/* Plain text, never a keycap box: a box would read as a second mark (44f). */}
                    <span
                      title="Next profile — skips missing ones"
                      className="shrink-0 whitespace-nowrap tracking-[0.04em] text-ink-900/50"
                    >
                      {shortcutLabel('composer.next-claude-dir')} next
                    </span>
                  </FieldLabel>
                  <ClaudeDirSegments dirs={dirsHere} value={claudeDirId} onChange={setClaudeDirId} />
                </div>
              )}
              <div className="flex flex-col gap-2">
                <FieldLabel>
                  MODEL
                  {/* Another provider's list is the same in all of its profiles. */}
                  {ofProfile && choosesDir && claudeDirName && (
                    <span className="tracking-[0.04em] text-ink-900/60">· offered by {claudeDirName}’s account</span>
                  )}
                  <span aria-hidden className="flex-1" />
                  {rememberPerProject && lastModelRow && (
                    // canvas 4b: right-hand note, .06em tracking. Renders the
                    // matched row's shortVersion (never a raw id) and only when
                    // something actually matched — F1.
                    <span className="tracking-[0.06em] text-ink-900/50">
                      last used here: {lastModelRow.shortVersion}
                    </span>
                  )}
                </FieldLabel>
                {/* Bleeds 20px past the column so the selected card's glow is not
                    cut by the height transition's clip; the padding gives it back. */}
                <AutoHeight className="-m-5">
                  <div
                    // The outgoing row lists the old catalog: it must not take a pick while it fades.
                    inert={modelRow.shown?.id !== catalogId}
                    style={{ transitionDuration: `${NOTICE_FADE_MS}ms` }}
                    className={[
                      'p-5 transition-opacity ease-out motion-reduce:transition-none',
                      modelRow.visible ? 'opacity-100' : 'opacity-0',
                    ].join(' ')}
                  >
                    <ModelRow
                      models={rowCatalog.models}
                      recent={rowCatalog.recent}
                      preselected={rowCatalog.preselected}
                      defaultValue={defaultModel}
                      value={model}
                      onChange={pickModel}
                      onPendingChange={setCustomPending}
                      customIds={ofProfile}
                      wholeNames={!ofProfile}
                      claudeDir={choosesDir && claudeDirId !== null ? claudeDirId : undefined}
                    />
                  </div>
                </AutoHeight>
              </div>

              {/* Canvas 84c: the chosen model's own levels; nothing for one without. */}
              {chosenModel && effort !== null && (
                <div className="flex flex-col gap-2">
                  <FieldLabel>EFFORT</FieldLabel>
                  <EffortLevels
                    efforts={chosenModel.efforts}
                    value={effort}
                    onChange={(id) => setEffortPicks((all) => ({ ...all, [provider]: id }))}
                  />
                </div>
              )}

              <div className="flex flex-col gap-2">
                <FieldLabel>
                  {modesNote === null ? (
                    'PERMISSION MODE'
                  ) : (
                    <>
                      <span className="shrink-0 whitespace-nowrap">PERMISSIONS · {providerName.toUpperCase()}</span>
                      <span aria-hidden className="flex-1" />
                      <span className="min-w-0 truncate tracking-[0.04em] text-ink-900/55">{modesNote}</span>
                    </>
                  )}
                </FieldLabel>
                <ModeCards
                  modes={modes.list}
                  value={permissionMode}
                  onChange={(mode) => setModePicks((all) => ({ ...all, [provider]: mode }))}
                />
              </div>

              {/* Canvas 63a: TAG closes the how, under the permission mode. */}
              <div className="flex flex-col gap-2">
                <FieldLabel>
                  TAG
                  {tagHint && <span className="tracking-[0.04em] text-ink-900/60">{tagHint}</span>}
                </FieldLabel>
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Tag">
                  {tags.map((tag) => (
                    <Chip
                      key={tag.id}
                      size="field"
                      label={tag.name}
                      hue={tag.hue}
                      active={tagId === tag.id}
                      onClick={() => handleSelectTag(tag.id)}
                    />
                  ))}
                  {/* Not in the website's demo, whose fake server keeps no tags it did not start with. */}
                  {!isDemo() && <NewTagChip
                    draft={newTagDraft}
                    onDraft={setNewTagDraft}
                    tags={tags}
                    onPick={handleSelectTag}
                    onMade={(id) => {
                      setMadeTagId(id)
                      handleSelectTag(id)
                    }}
                  />}
                </div>
              </div>
              </div>

            </div>
            {step2 && (
              <div data-content-dim className={['absolute inset-0', dropArmed ? 'opacity-35' : ''].join(' ')}>
                <HarnessStep view={harness.view} remote={remote} deviceName={deviceName} />
              </div>
            )}
            </div>

            {crewStep && <CrewStep view={crew.view} leadMode={permissionMode} dim={dropArmed} />}

            <div className={['relative flex flex-col gap-2', step2 ? 'flex-none' : 'min-h-[150px] flex-[1_1_auto]'].join(' ')}>
              {step2 ? (
                // 65a: the same text, labelled as what it becomes — a note appended to step 1's kickoff.
                <FieldLabel htmlFor="new-session-prompt">
                  NOTE FOR STEP 1
                  <span className="tracking-[0.04em] text-ink-900/45">
                    · optional · appended to the harness’s first message
                  </span>
                </FieldLabel>
              ) : (
                <FieldLabel htmlFor="new-session-prompt">{crewStep ? 'FIRST PROMPT FOR THE LEAD' : 'FIRST PROMPT'}</FieldLabel>
              )}
              {/* The same control the detail panel mounts (canvas 9d), image intake
                  included (9d-D shows a chip in this very field). Four differences,
                  all props: ⏎ newlines here because a first prompt is written in
                  paragraphs and Start is two inches away; the popup opens BELOW,
                  since this field has room under it; completions resolve against the
                  chosen directory, which is the only thing the dialog has to teach
                  it; and the drop target is the dialog surface, which is why
                  `dropArmed` arrives from a hook mounted up there rather than here.
                  ⌘⏎ still launches from anywhere — the document listener above
                  handles it, and neither the composer nor its popup touches an
                  Enter carrying a modifier.

                  The uploads go through `POST /api/attachments`, the sessionless
                  door: this dialog's session does not exist until Launch, and the
                  refs travel in that same launch request. */}
              <Composer
                id="new-session-prompt"
                aria-label={step2 ? 'Note for step 1' : 'First prompt'}
                sessionKey={
                  machine
                    ? { cwd: cwd.trim(), machine }
                    : (choosesDir || !ofProfile) && claudeDirId !== null
                      ? { cwd: cwd.trim(), claudeDir: claudeDirId }
                      : { cwd: cwd.trim() }
                }
                value={prompt}
                onChange={setPrompt}
                enter="newline"
                placement="below"
                variant="dialog"
                // The list is a profile's: without one of the chosen provider's to name, it would be Claude's.
                commandsOffered={has('commands') && (ofProfile || (!remote && claudeDirId !== null))}
                hint={
                  step2
                    ? `${chordLabel('Enter')} newline · ${shortcutLabel('composer.start')} launch with harness${pasteImageHint()}`
                    : `${chordLabel('Enter')} newline · ${shortcutLabel('composer.start')} ${crewStep ? 'launch with crew' : 'start session'}${pasteImageHint()}`
                }
                placeholder={
                  step2 ? 'Optional. Anything to add to step 1, e.g. where to look first.' : 'What should this session do?'
                }
                attachments={attachments}
                dropArmed={dropArmed}
                dictation={dictation}
                fill={!step2}
              />
            </div>
          </div>
        </div>
        {missingDir && (
          <div className="flex flex-col gap-3">
            <p className="break-all rounded-[10px] border border-line/14 bg-space/50 px-3.5 py-3 font-mono fs-13 text-ink-100">
              {missingDir}
            </p>
            <p className="fs-13 leading-[1.5] text-ink-600/88">
              This folder doesn't exist yet. Orbital can create it, with any missing folders above it, and launch the
              session there — or go back and change the path.
            </p>
          </div>
        )}
        {question && (
          <McpjsonRows
            servers={question.servers}
            answers={question.answers}
            onAnswer={(name, answer) => setQuestion((q) => (q ? { ...q, answers: { ...q.answers, [name]: answer } } : q))}
            onViewFile={(server) => setViewing({ name: server.name, file: server.file })}
          />
        )}
      </Dialog>
      <ProjectFileViewer cwd={cwd.trim()} server={viewing} onClose={() => setViewing(null)} machine={machine} />
    </>
  )
}

/** The tag a typed name already names, in any case. */
function existingTag(tags: Tag[], name: string): Tag | undefined {
  const wanted = name.trim().toLowerCase()
  return wanted ? tags.find((t) => t.name.toLowerCase() === wanted) : undefined
}

/**
 * The TAG row's last chip (canvas `Feature - Tag chips` 80c, spec
 * 2026-10-25-tag-toggles-and-order-design § 3): + New tag turns into a name
 * field in place — the active chip with an empty dot, as tall as every chip
 * in the row. Enter creates the tag with the next free hue and picks it by
 * hand; a name that exists already, in any case, picks that tag. Escape,
 * leaving the field or an empty name backs out.
 */
function NewTagChip({ draft, onDraft, tags, onPick, onMade }: {
  draft: string | null
  onDraft: (draft: string | null) => void
  tags: Tag[]
  onPick: (id: number) => void
  onMade: (id: number) => void
}) {
  const createTag = useOrbital((s) => s.createTag)
  const [saving, setSaving] = useState(false)
  useEscapeLayer(draft != null, () => onDraft(null))

  if (draft == null) return <Chip size="field" muted label="+ New tag" onClick={() => onDraft('')} />

  async function commit(name: string) {
    const trimmed = name.trim()
    const existing = existingTag(tags, trimmed)
    if (!trimmed || existing) {
      if (existing) onPick(existing.id)
      onDraft(null)
      return
    }
    setSaving(true)
    try {
      onMade(await createTag(trimmed))
      onDraft(null)
    } catch (err) {
      reportError(err, 'Failed to create tag')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Chip
      size="field"
      active
      label="New tag name"
      input={
        <Input
          variant="chip"
          autoFocus
          spellCheck={false}
          aria-label="New tag name"
          placeholder="tag name"
          value={draft}
          disabled={saving}
          // 80c: the field grows with the name, never under eight characters.
          style={{ width: `${Math.max(8, draft.length + 1)}ch` }}
          onChange={(e) => onDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return
            e.preventDefault()
            void commit(draft)
          }}
          onBlur={() => {
            if (!saving) onDraft(null)
          }}
        />
      }
    />
  )
}
