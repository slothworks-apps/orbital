import { useEffect, useMemo, useRef, useState } from 'react'
import type { DeviceOption } from '../../lib/devices'
import { KindGlyph } from '../../ui/KindGlyph'
import { useShallow } from 'zustand/react/shallow'
import { api } from '../../lib/api'
import { tagColor, type OrbitalModel, type SessionDefaults } from '../../lib/types'
import { timeAgo } from '../../lib/format'
import { useClaudeDirCatalog, useHeldCardSource } from '../../lib/useClaudeDirModels'
import { modelByAnyId, modelNameForId } from '../../lib/models'
import { useNow } from '../../lib/useNow'
import { Composer, type ComposerControl } from '../../panels/Composer'
import { useAttachments } from '../../panels/useAttachments'
import type { SentAttachment } from '../../store/store'
import { useOrbital } from '../../store/store'
import { ModeCards } from '../../ui/ModeCards'
import { CLOCK_TICK_MS } from '../constants'
import { basename } from '../format'
import type { DirectoryRow } from '../../lib/directorySearch'
import { useDirectorySuggestions } from '../../lib/useDirectorySuggestions'
import { Marked } from '../../ui/Marked'
import {
  lastUsedOf, launchRequest, noSuchDirectory, offersHarness, prefillClaudeDir, preselectMode, preselectModel, startFailureLine,
} from '../newSession'
import { deviceAsleep, openingSettles, phoneDeviceOptions, phoneOpeningDevice, rememberDevice, rememberedDevice } from '../deviceList'
import { isMacAsleep, useMobile } from '../state'
import { BottomSheet, FieldLabel, MobileScreen, PrimaryButton, SecondaryButton, SheetPresence } from '../ui'
import { ClaudeDirPicker } from './ClaudeDirPicker'
import { NewSessionModel } from './NewSessionModel'
import { McpjsonSheet } from './McpjsonSheet'
import { PhotoButtons, SlashButton, attachPhoto } from './ComposerButtons'
import { MissingDirectorySheet } from './MissingDirectorySheet'
import { blocksLaunch, directoryLine, useDirectoryState } from '../../lib/useDirectoryState'
import { defaultSupports, deviceSupports, macSupports } from '../version'
import { useArmedAlertSetting } from '../alert/ArmedAlertSoundRow'
import { askOnArm } from '../alert/AlertSheet'
import { useWorktreeChoice } from '../../lib/useWorktreeChoice'
import { useLaunchAttempt } from '../../lib/useLaunchAttempt'
import { recentDirectories, worktreeLaunchError } from '../../lib/worktree'
import { NewSessionWorktree } from './NewSessionWorktree'
import { undecidedBeforeLaunch, type McpjsonAnswers, type McpjsonDecisions, type McpjsonServer } from '../../lib/mcpjson'
import { HarnessGlyph } from '../../ui/UtilityButton'
import { refreshQuestionSetting, useMacHarnessSetting } from '../questionSetting'
import { NewSessionHarness, useHarnessChoice } from './NewSessionHarness'
import { LOCAL_DEVICE } from '../../lib/devices'
import { DictationLine } from '../dictation/PhoneDictation'
import { usePhoneDictation } from '../dictation/usePhoneDictation'
import { DEFAULT_PROVIDER, providerNameOf, sessionHas, type Capability } from '@orbital/shared/providers'
import {
  BUILT_IN_MODES, effortFor, launchProvider, modeShapeOf, offeredProviders, openingMode, openingModel, providerById, providerCatalog, providerModel,
  providerModes,
} from '../../lib/providers'
import { dirsOfProvider } from '../../lib/claudeDirs'
import type { NewSessionPrefill } from '../../lib/setup'
import { useProviders } from '../../store/useProviders'
import { ProviderField } from '../../panels/ProviderField'
import { LoginCodeShown } from '../../panels/LoginNotice'
import { signingInTitle } from '../../lib/profileAccount'
import { useProfileAccount } from '../../store/useProfileAccount'
import { EffortLevels } from '../../ui/EffortLevels'
import { replacedByLaunch, useNewSessionPrefill } from '../../store/setupActions'

/** What was picked by hand for each provider, by its id. */
type Picks = Record<string, string>

function carriedPick(carried: NewSessionPrefill | null, value: string | null | undefined): Picks {
  return carried && value ? { [carried.provider]: value } : {}
}

const NO_MODELS: OrbitalModel[] = []
const NO_RECENT: string[] = []

/** The device sheet's ages are in minutes at the finest. */
const MINUTE_MS = 60_000

/**
 * 9d (spec § 6.4): a session started from the phone. Directory, mode, model
 * and a first prompt; nothing typed here outlives the screen.
 */
export function NewSessionScreen() {
  const tags = useOrbital((s) => s.tags)
  const sessions = useOrbital((s) => s.sessions)
  const launchSession = useOrbital((s) => s.launchSession)
  const launchAttempt = useLaunchAttempt()
  const { allAsleep, macName, macVersion, link, rechecking, devices, members } = useMobile(
    useShallow((s) => ({
      allAsleep: isMacAsleep(s), macName: s.macName, macVersion: s.macVersion,
      link: s.link, rechecking: s.rechecking, devices: s.devices, members: s.members,
    })),
  )
  const goBack = useMobile((s) => s.goBack)
  const openSession = useMobile((s) => s.openSession)
  const now = useNow(true, CLOCK_TICK_MS)

  // Canvas 50j DEVICE PICKER: with two or more devices that host sessions,
  // the session runs on the one chosen here; with one, the screen is 9d's.
  // The sheet's "seen 2 h ago" says minutes at the finest: the options follow the minute, not each tick.
  const minute = Math.floor(now / MINUTE_MS) * MINUTE_MS
  const options = useMemo(
    () => phoneDeviceOptions({ link, rechecking, devices }, members, minute),
    [link, rechecking, devices, members, minute],
  )
  const several = devices.length >= 2
  /**
   * Start without a worktree (spec 2026-11-09-worktree-setup-in-background-design
   * § The phone): taken once, as the screen opens, from the session that
   * could not get its worktree — its device, directory, mode, model, Claude
   * directory, prompt and attachments, with Worktree off.
   */
  const [carried] = useState(() => {
    return useNewSessionPrefill.getState().prefill
  })
  /** A first prompt left for this open and nothing else (Houston's Start a session with this). */
  const [seeded] = useState(() => useNewSessionPrefill.getState().prompt)
  useEffect(() => useNewSessionPrefill.setState({ prefill: null, prompt: null }), [])
  const [remembered] = useState(rememberedDevice)
  const opening = phoneOpeningDevice(options, remembered)
  const settles = openingSettles({ link, rechecking, devices }, options, remembered)
  /** Chosen in the sheet, or held once settled; until then the opening device, which follows the devices as they come up. */
  const [pickedDevice, setPickedDevice] = useState<string | null>(
    carried && carried.device !== LOCAL_DEVICE ? carried.device : null,
  )
  const [deviceSheet, setDeviceSheet] = useState(false)
  // Held once settled, so a device waking or sleeping meanwhile does not move the form under the user.
  useEffect(() => {
    if (pickedDevice === null && opening !== null && settles) setPickedDevice(opening)
  }, [pickedDevice, opening, settles])
  /** The device every request about the new session names: the federation routes by it. */
  const machine = pickedDevice ?? opening
  const chosen = options.find((o) => o.id === machine)
  const mac = chosen?.name || macName || 'Your Mac'
  /**
   * Start waits: in a group, the chosen device cannot take the session now
   * (asleep, too old, linking); with one device, as 9d had it, it is asleep.
   */
  const asleep = several && chosen ? chosen.inert : allAsleep
  const chosenAsleep = several ? machine !== null && deviceAsleep({ link, rechecking, devices }, machine) : allAsleep

  /** `undefined` while the two reads run; `null` when the defaults could not be read. */
  const [defaults, setDefaults] = useState<SessionDefaults | null | undefined>(undefined)
  const [projects, setProjects] = useState<DirectoryRow[]>([])
  const [cwd, setCwd] = useState(carried?.cwd ?? '')
  /** The provider picked by hand; until then it follows the directory (canvas 84c "Preselected"). */
  const [pickedProvider, setPickedProvider] = useState<string | null>(carried?.provider ?? null)
  /**
   * What was picked by hand, per provider: each keeps its own through a look
   * at another. Modes and efforts hold across a change of device; a model
   * does not, and until one is picked the preselection follows the directory.
   */
  const [pickedModes, setPickedModes] = useState<Picks>(() => carriedPick(carried, carried?.permissionMode))
  const [pickedModels, setPickedModels] = useState<Picks>(() => carriedPick(carried, carried?.model))
  const [pickedEfforts, setPickedEfforts] = useState<Picks>(() => carriedPick(carried, carried?.effort))
  /** A Claude directory picked by hand; until then the Mac's prefill (`prefillClaudeDir`). */
  const [pickedDir, setPickedDir] = useState<number | null>(carried?.claudeDirId ?? null)
  const [prompt, setPrompt] = useState(carried?.prompt ?? seeded ?? '')
  const [pending, setPending] = useState(false)
  const [notFound, setNotFound] = useState(false)
  /** Any other refused Start, in words (provisional copy). */
  const [failure, setFailure] = useState<string | null>(null)
  const attachments = useAttachments(null)
  /** What a photo for the first prompt raised: a refused camera, a failed pick. */
  const [photoError, setPhotoError] = useState<string | null>(null)
  const composer = useRef<ComposerControl>(null)
  // Dictation into the First prompt (83j), transcribed by the device the session will run on; it never starts the session.
  const dictation = usePhoneDictation({ kind: 'first', machine, disabled: pending || asleep })
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const dirInput = useRef<HTMLInputElement>(null)
  /**
   * The field holds the device's last directory, filled in here, not a path
   * typed or picked: a change of device replaces it with that device's own.
   */
  const cwdPrefilled = useRef(carried === null)
  /** A carried model and Claude directory hold while the device is the one they were carried for. */
  const keepsCarried = useRef(carried !== null)
  // The carried attachments, as done chips: they are stored on the session's
  // Mac already, and only there — another device picked drops them.
  const adoptedRef = useRef(false)
  const carriedChips = useRef<string[]>([])
  useEffect(() => {
    if (!carried || adoptedRef.current) return
    adoptedRef.current = true
    carriedChips.current = attachments.adoptRefs(carried.attachments)
  }, [carried, attachments])
  /**
   * The `.mcp.json` question (spec 2026-10-08-mcpjson-approval-design; canvas
   * 47c/47d): the servers Start found undecided and the answers so far. Set,
   * it is a sheet over this form, which stays as it was underneath.
   */
  const [question, setQuestion] = useState<{ servers: McpjsonServer[]; answers: McpjsonAnswers } | null>(null)
  /**
   * Start found the directory missing (spec
   * 2026-10-12-new-session-missing-directory-design § 2): the path, `~`
   * expanded, that *Create and start* makes. Set, it is a sheet over the form.
   */
  const [missingDir, setMissingDir] = useState<string | null>(null)
  /**
   * An older Mac has no `/api/directory`; against it Start's `no_such_directory` is all there is.
   * The chosen device's version decides; with none known yet, the default member's.
   */
  const checksDir = machine !== null ? deviceSupports('directoryCheck', machine, devices) : defaultSupports('directoryCheck', macVersion)
  // The same for where the picker's sheet sends you to manage profiles.
  const profilesSection = machine !== null ? deviceSupports('profileLogin', machine, devices) : defaultSupports('profileLogin', macVersion)
  const dirState = useDirectoryState(cwd, checksDir && !asleep, machine ?? undefined)
  /**
   * The WORKTREE group (spec 2026-11-02-work-in-a-worktree-design § The
   * phone): only from a device that serves it, asked while the path is a
   * directory or not yet known to be anything else, as the desktop asks.
   */
  const servesWorktree = machine !== null ? deviceSupports('worktreeLaunch', machine, devices) : defaultSupports('worktreeLaunch', macVersion)
  const worktree = useWorktreeChoice(
    cwd,
    servesWorktree && !asleep && (dirState === null || dirState === 'directory'),
    machine ?? undefined,
    // Without a worktree, in the directory it was asked for.
    carried?.replaces != null && cwd.trim() === carried.cwd,
  )
  /**
   * *With harness…* (canvas 65d; spec 2026-11-09-harness-from-new-session-design
   * § Phone): while the chosen device accepts a harness on launch and the
   * Harness switch is not known to be off on it (`offersHarness`). Open, the
   * harness screen is pushed over this form, which stays as it was underneath.
   */
  const harnessVersion = machine !== null ? (devices.find((d) => d.id === machine)?.version ?? null) : macVersion
  const harnessOn = useMacHarnessSetting((s) => s.on)
  // In a group the settings read may come from another member (`GroupFederation.settingsSource`).
  const offersHarnessHere = offersHarness({ harnessOn, readFromChosen: !several, version: harnessVersion })
  // Start without a worktree of a harness launch opens on its harness.
  const [harnessOpen, setHarnessOpen] = useState(carried?.harness != null)
  const harnessShown = harnessOpen && offersHarnessHere

  // Canvas 84g: PROVIDER, once the device offers more than Claude; with one there is no field and nothing below differs.
  const known = useProviders(machine ?? undefined, false)
  const offered = useMemo(() => offeredProviders(known), [known])
  const picksProvider = offered.length > 1
  const project = projects.find((p) => p.cwd === cwd.trim())
  const lastProvider = project?.last?.provider ?? null
  const provider = launchProvider(offered, pickedProvider, lastProvider)
  const chosenProvider = providerById(provider, offered)
  const providerName = providerNameOf(provider, chosenProvider?.name)
  const has = (capability: Capability) => sessionHas({ capabilities: chosenProvider?.capabilities }, capability)
  const loadProviders = useOrbital((s) => s.loadProviders)
  /** The one that waits for a login, and its default profile: what Log in under PROVIDER is about (84g). */
  const signedOut = picksProvider ? offered.find((p) => p.status === 'not_logged_in')?.id : undefined
  const logIn = useProfileAccount(signedOut ? defaults?.defaultProfiles?.[signedOut] : undefined, machine ?? undefined)
  const signingIn = logIn.account?.state === 'signing_in' ? logIn.account : null

  const harness = useHarnessChoice(cwd, machine, harnessShown, carried?.harness, has('helperQueries'))
  // The Harness switch may have moved on the Mac since the app started.
  useEffect(() => refreshQuestionSetting(), [])
  // RINGS WHEN DONE (canvas `Feature - Armed alert` 81h): armed alerts on, on the chosen device.
  const ringsOffered = useArmedAlertSetting() && macSupports('armedAlert', harnessVersion)

  // The chosen device's defaults and recent directories (canvas 50j: they
  // follow the device); its Claude directory ids are its own, so a choice
  // made on another device is dropped with it.
  useEffect(() => {
    let current = true
    setDefaults(undefined)
    setProjects([])
    // A carried model and Claude directory hold until another device is picked.
    if (!keepsCarried.current) {
      setPickedDir(null)
      setPickedModels({})
    }
    // Another device's last directory means nothing here; one typed or picked stays.
    if (cwdPrefilled.current) setCwd('')
    // The providers with them, asked again (one may have signed in): the cards wait for all three, so none comes in above another.
    void Promise.allSettled([
      api.sessionDefaults(machine ?? undefined),
      api.listProjects(machine ?? undefined),
      loadProviders({ machine: machine ?? undefined, refresh: true }),
    ]).then(([d, p]) => {
      if (!current) return
      if (p.status === 'fulfilled') {
        // A worktree's directory shows as its repository, once (spec § The home of a worktree session).
        const recent = recentDirectories(p.value)
        setProjects(recent)
        // 1d AT REST: the field opens on the device's last directory, as the desktop's does.
        if (cwdPrefilled.current) setCwd(recent[0]?.cwd ?? '')
      }
      setDefaults(d.status === 'fulfilled' ? d.value : null)
    })
    return () => {
      current = false
    }
  }, [machine, loadProviders])

  const loaded = defaults !== undefined
  /** The provider's own profiles: they are only chosen between among those (canvas 84e). */
  const dirs = dirsOfProvider(defaults?.claudeDirs ?? [], provider)
  const choosesDir = dirs.length >= 2
  const prefill = choosesDir && defaults
    ? prefillClaudeDir({
        ...defaults, claudeDirs: dirs,
        // The two fields beside the lists are Claude's.
        ...(provider === DEFAULT_PROVIDER ? {} : { lastClaudeDir: defaults.lastProfiles?.[provider], defaultClaudeDir: defaults.defaultProfiles?.[provider] }),
      })
    : null
  const pickedHere = dirs.some((d) => d.id === pickedDir) ? pickedDir : null
  const claudeDirId = choosesDir ? (pickedHere ?? prefill?.id ?? null) : null
  /** 44d's hint beside the row: where the choice came from. */
  const claudeDirHint =
    pickedHere !== null && pickedHere !== prefill?.id ? 'changed' : prefill?.from === 'last' ? 'last launch' : 'default'
  /** The chosen directory's catalog and its recent models: each account has its own. Read again on every visit. */
  const ofProfile = provider === DEFAULT_PROVIDER
  const catalog = useClaudeDirCatalog(claudeDirId, ofProfile, machine ?? undefined, { refresh: true })
  /** Another provider lists its own models, and those are all there are. */
  const listed = providerCatalog(chosenProvider)
  const models = ofProfile ? catalog.models : (listed ?? NO_MODELS)

  const suggestions = useDirectorySuggestions(cwd, projects)
  const { rows, focused: dirFocused } = suggestions
  const listShown = dirFocused && rows.length > 0
  const used = lastUsedOf(provider, project, projects)
  const autoModel = !ofProfile
    ? openingModel(chosenProvider, defaults?.rememberModelPerProject ? used.here?.model : null, used.last?.model)
    : defaults
      ? preselectModel({ defaults, project, models })
      : (models[0]?.value ?? null)
  const pickedModel = pickedModels[provider] ?? null
  const setPickedModel = (next: string | null) => setPickedModels(({ [provider]: _dropped, ...others }) => (next === null ? others : { ...others, [provider]: next }))
  const model = pickedModel ?? autoModel
  /** The chosen model's own levels (canvas 84c EFFORT); none for one without, and for Claude's, which have none here. */
  const efforts = providerModel(chosenProvider, model)
  const effort = effortFor(efforts, pickedEfforts[provider] ?? used.last?.effort)
  const modes = providerModes(provider, chosenProvider) ?? BUILT_IN_MODES
  const mode =
    pickedModes[provider] ??
    (!ofProfile ? openingMode(modes, used.last?.permissionMode) : defaults ? preselectMode(defaults) : 'acceptEdits')
  /** What the cards are drawn from, held once a model is picked (`useHeldCardSource`). */
  const cardSource = useHeldCardSource(
    { models, recent: ofProfile ? catalog.recent : NO_RECENT, preselected: autoModel, standIn: ofProfile && catalog.standIn },
    `${machine ?? ''}|${ofProfile ? '' : provider}|${claudeDirId ?? ''}`,
    pickedModel !== null,
  )
  const lastModelHere = picksProvider ? used.here?.model : project?.lastModel
  /** Canvas 72d's hint beside MODEL. */
  const modelHint = !cwd.trim()
    ? undefined
    : lastModelHere
      ? `last used here: ${modelNameForId(lastModelHere, models)}`
      : picksProvider && project
        ? undefined
        : 'no sessions here yet'

  /** The tag dot of a session the phone holds in each directory (9d). */
  const hueByCwd = useMemo(() => {
    const hues = new Map<string, number>()
    for (const s of Object.values(sessions)) {
      if (machine !== null && s.machine && s.machine.id !== machine) continue
      const tag = tags.find((t) => t.id === s.tagIds[0])
      if (tag && !hues.has(s.cwd)) hues.set(s.cwd, tag.hue)
    }
    return hues
  }, [sessions, tags, machine])

  const editCwd = (next: string) => {
    setCwd(next)
    cwdPrefilled.current = false
    setNotFound(false)
    setFailure(null)
  }

  // An upload still in flight holds Start back: the launch sends only what has landed.
  const launchable =
    Boolean(cwd.trim()) && !pending && !asleep && !attachments.uploading && !blocksLaunch(dirState) && !worktree.blocked
  // On a harness the prompt is an optional note; the template and its inputs decide instead.
  const canStart = harnessShown ? launchable && harness.launch !== null : launchable && Boolean(prompt.trim())

  /**
   * Start: asks about the project's undecided `.mcp.json` servers first, when
   * it has any (47e "Trigger"); a project without starts as it always did.
   */
  const start = async () => {
    if (!canStart) return
    setPending(true)
    setFailure(null)
    if (checksDir) {
      // Asked again rather than read off the line, which may be stale. A
      // failed ask starts anyway: `requireDirectory` still refuses.
      const dir = await api.directoryState(cwd.trim(), machine ?? undefined).catch(() => null)
      if (dir && dir.state !== 'directory') {
        setPending(false)
        if (dir.state === 'missing') setMissingDir(dir.path)
        return
      }
    }
    // The answers go in Claude's configuration, so another provider's launch asks nothing.
    const servers = has('mcpConfig') ? await undecidedBeforeLaunch(cwd.trim(), claudeDirId ?? undefined, machine ?? undefined) : []
    if (servers.length > 0) {
      setPending(false)
      setQuestion({ servers, answers: {} })
      return
    }
    await launch()
  }

  /** *Create and start*: a directory just made has no `.mcp.json` to ask about. */
  const createAndStart = async () => {
    if (!missingDir) return
    setPending(true)
    try {
      await api.createDirectory(missingDir, machine ?? undefined)
    } catch (err) {
      setMissingDir(null)
      setFailure(startFailureLine(err, mac))
      setPending(false)
      return
    }
    setMissingDir(null)
    await launch()
  }

  const launch = async (mcpjson?: McpjsonDecisions) => {
    setPending(true)
    // Read off the chips, not taken out of the well: a refused directory
    // leaves them where they are, and the next Start sends them again.
    const images: SentAttachment[] = []
    const files: string[] = []
    for (const chip of attachments.items) {
      if (chip.state !== 'uploaded' || !chip.entry || chip.exiting) continue
      if ('ref' in chip.entry) images.push({ entry: chip.entry, name: chip.name, source: chip.source })
      else files.push(chip.entry.path)
    }
    try {
      const refs = images.map((image) => image.entry.ref)
      const plain = launchRequest({
        cwd, prompt, files, mode, model, effort, provider: picksProvider ? provider : undefined, claudeDirId, refs, mcpjson, machine, worktree: worktree.launch,
        harness: harnessShown ? (harness.launch ?? undefined) : undefined,
        progressList: carried?.progressList === true && keepsCarried.current && has('progressList'),
      })
      // 81h: the template's marked steps still lit go with the launch, and
      // the Mac arms them together with the harness (spec § 1).
      const rings = harnessShown && ringsOffered && plain.harness && harness.ringing.length > 0
      const body = rings ? { ...plain, ringSteps: [...harness.ringing] } : plain
      // Arming on this phone is when it asks whether it may notify.
      if (rings) askOnArm()
      // One id per attempt: Start pressed again after the tunnel gave up on a
      // slow worktree launch repeats it, and the Mac answers with the first
      // launch rather than making a second session and worktree.
      const sessionId = await launchSession({ ...body, sessionId: launchAttempt.idFor(body) }, images)
      launchAttempt.settle()
      // The session that could not get its worktree goes now this one runs.
      if (carried) replacedByLaunch(carried)
      // The next New session opens on it (canvas 50j).
      if (machine !== null) rememberDevice(machine)
      attachments.reset()
      openSession(sessionId)
    } catch (err) {
      // The refusal is said on the form, under its field or its Start.
      setQuestion(null)
      // A worktree the Mac could not make is said in the group, where it was chosen (63c A4).
      const refused = worktree.launch ? worktreeLaunchError(err) : null
      // Those two are said on the form under the field, so the harness screen steps back to it.
      if (refused || noSuchDirectory(err)) setHarnessOpen(false)
      // Said here, never through `reportError`: its `/api/errors` POST is not the phone's to make.
      if (refused) worktree.setLaunchError(refused.message || 'Orbital could not make the worktree.')
      else if (noSuchDirectory(err)) setNotFound(true)
      else setFailure(startFailureLine(err, mac))
      setPending(false)
    }
  }

  /** Whose commands are completed: with providers to choose from, a profile says which of them is asked. */
  const commandsDir = claudeDirId ?? (picksProvider ? (dirs[0]?.id ?? null) : null)
  const offersCommands = has('commands') && (!picksProvider || commandsDir !== null)

  const modeField = (
    <div className="flex flex-col gap-1.5">
      <FieldLabel>{modeShapeOf(modes.list) === 'dot' ? 'PERMISSION MODE' : `PERMISSIONS · ${providerName.toUpperCase()}`}</FieldLabel>
      <ModeCards
        modes={modes.list}
        value={mode}
        onChange={(next) => setPickedModes((all) => ({ ...all, [provider]: next }))}
        touch
      />
    </div>
  )

  const header = (
    <div className="flex h-13 items-center gap-1.5 px-1.5">
      <button
        type="button"
        aria-label="Close"
        onClick={() => goBack()}
        className="grid h-11 w-11 place-items-center fs-22 text-ink-200/85"
      >
        ×
      </button>
      <h1 className="flex-1 fs-17 font-bold">New session</h1>
      {/* Canvas 50j: with a DEVICE field the header names no device. */}
      {!several && (
        <span className="flex min-w-0 items-center gap-1.5 pr-3.5 font-mono fs-11 text-ink-900/70">
          <span
            aria-hidden
            className={[
              'block h-1.5 w-1.5 shrink-0 rounded-full',
              asleep ? 'border border-ink-600/60' : 'bg-accent',
            ].join(' ')}
          />
          <span className="truncate">{mac}</span>
        </span>
      )}
    </div>
  )

  const startLabel = chosenAsleep ? `Start · needs ${mac} awake` : several ? `Start on ${mac}` : 'Start session'
  // Canvas 65d START: the reason it cannot go is the button's label.
  const harnessStartLabel = harness.off
    ? `Harness is off on ${mac}`
    : (harness.block ?? (chosenAsleep ? `Start · needs ${mac} awake` : 'Start with harness'))

  const failureLine = failure && (
    <p role="alert" className="mt-2 text-center fs-13 text-[var(--state-input)]">
      {failure}
    </p>
  )

  const footer = (
    <div className="flex flex-col gap-2 border-t border-line/8 px-4 pb-1.5 pt-2.5">
      <PrimaryButton onClick={() => void start()} disabled={!canStart}>
        {startLabel}
      </PrimaryButton>
      {/* Canvas 65d: outlined, under Start session, which stays the filled one. */}
      {offersHarnessHere && (
        <SecondaryButton
          onClick={() => {
            setFailure(null)
            setHarnessOpen(true)
          }}
          disabled={!cwd.trim() || asleep || blocksLaunch(dirState)}
        >
          <span className="flex items-center gap-[9px]">
            <HarnessGlyph />
            With harness…
          </span>
        </SecondaryButton>
      )}
      {failureLine}
    </div>
  )

  const typed = suggestions.searching && cwd.trim() !== ''
  // 1d's hint beside DIRECTORY: only while the list is in play.
  const hint = !dirFocused
    ? ''
    : !typed
      ? several ? `on ${mac}` : 'ten most recent'
      : rows.length === 0 ? 'no match · used as typed' : `${rows.length} on ${mac}`
  const dirLine = notFound ? null : directoryLine(dirState, mac)
  const focusBorder = 'border-accent/55 shadow-[0_0_0_3px_color-mix(in_oklab,var(--color-accent)_10%,transparent)]'
  // An open list carries the field's accent down its sides (1d), so the field keeps it too.
  const fieldBorder = listShown
    ? focusBorder
    : notFound
      ? 'border-[oklch(70%_.14_25/.7)]'
      : dirLine
        ? 'border-warning/60'
        : dirFocused
          ? focusBorder
          : 'border-line/18'

  return (
    <>
    {harnessShown && (
      <NewSessionHarness
        choice={harness}
        cwd={cwd}
        mac={mac}
        prompt={prompt}
        setPrompt={setPrompt}
        startLabel={harnessStartLabel}
        canStart={canStart}
        onStart={() => void start()}
        onBack={() => {
          setFailure(null)
          setHarnessOpen(false)
        }}
        failure={failureLine}
        rings={ringsOffered}
      />
    )}
    {/* The form stays mounted under the harness screen, so ‹ finds it as it was. */}
    <div className={harnessShown ? 'hidden' : 'contents'}>
    <MobileScreen header={header} footer={footer}>
      <div className="flex flex-col gap-[18px] px-4 py-3.5">
        {several && (
          <div className="flex flex-col gap-2">
            <FieldLabel>DEVICE</FieldLabel>
            <DeviceField option={chosen ?? null} onOpen={() => setDeviceSheet(true)} />
          </div>
        )}
        {/* Relative and above the groups after it: the suggestion list hangs over them (1d). */}
        <div className="relative z-[2] flex flex-col gap-2">
          <FieldLabel hint={hint}>DIRECTORY</FieldLabel>
          <div className="relative">
            <div
              className={[
                'flex h-13 items-center gap-2 border bg-space/60 pl-3.5 pr-1.5',
                // 1d SAME LIST, OVER THE FORM: open, the field's lower corners go square
                // and its bottom border drops to the hairline the list continues from.
                listShown ? 'rounded-t-[14px] rounded-b-none border-b-line/10' : 'rounded-[14px]',
                fieldBorder,
              ].join(' ')}
            >
              <input
                ref={dirInput}
                aria-label="Directory"
                role="combobox"
                aria-expanded={listShown}
                aria-autocomplete="list"
                value={cwd}
                {...suggestions.inputProps}
                onChange={(e) => {
                  editCwd(e.target.value)
                  suggestions.type(e.target.value)
                }}
                placeholder="Search or type a path"
                inputMode="url"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                className="h-full min-w-0 flex-1 bg-transparent font-mono fs-13 text-ink-100 outline-none placeholder:text-ink-900/70"
              />
              {cwd && (
                <button
                  type="button"
                  aria-label="Clear"
                  // The field keeps its focus and its list: pointerdown for the
                  // engines that move focus there, mousedown for the rest.
                  onPointerDown={(e) => e.preventDefault()}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    editCwd('')
                    dirInput.current?.focus()
                  }}
                  className="grid h-11 w-11 shrink-0 place-items-center fs-18 text-ink-900/70"
                >
                  ×
                </button>
              )}
            </div>
            {listShown && (
              <div
                role="listbox"
                aria-label="Directories"
                className="absolute left-0 right-0 top-13 z-[5] overflow-hidden rounded-b-[14px] border border-t-0 border-accent/55 bg-panel-solid shadow-[0_0_0_3px_color-mix(in_oklab,var(--color-accent)_10%,transparent),0_16px_32px_color-mix(in_oklab,var(--color-shadow)_45%,transparent)] [clip-path:inset(0_-4px_-48px_-4px)]"
              >
                <div className="max-h-[364px] overflow-y-auto overscroll-contain">
                  {rows.map((m, i) => {
                    const hue = hueByCwd.get(m.row.cwd)
                    return (
                    <button
                      key={m.row.cwd}
                      type="button"
                      role="option"
                      aria-selected={m.row.cwd === cwd.trim()}
                      // The field must not blur before the tap lands: the list would be gone.
                      onPointerDown={(e) => e.preventDefault()}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        editCwd(m.row.cwd)
                        // 1d PICKED: the list and the keyboard go.
                        dirInput.current?.blur()
                      }}
                      className={[
                        'flex min-h-14 w-full items-center gap-3 px-3.5 py-2 text-left active:bg-line/12',
                        i > 0 ? 'border-t border-line/7' : '',
                      ].join(' ')}
                    >
                      {/* 9d's tag dot: which tag the phone's sessions in this directory wear. Not in 1d; kept so projects still read by colour. */}
                      <span
                        aria-hidden
                        className="block h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ background: hue !== undefined ? tagColor(hue) : 'var(--state-neutral)' }}
                      />
                      <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
                        <span className="truncate fs-14 font-bold text-ink-100">
                          <Marked text={m.name} marks={m.nameMarks} />
                        </span>
                        <span className="truncate font-mono fs-11 text-ink-900/65">
                          <Marked text={m.path} marks={m.pathMarks} bright />
                        </span>
                      </span>
                      {m.row.lastAt !== null && (
                        <span className="shrink-0 font-mono fs-10.5 text-ink-900/50">{timeAgo(m.row.lastAt, now)}</span>
                      )}
                    </button>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
          {notFound && (
            <p className="flex items-center gap-2 px-1 fs-12.5 text-danger-soft">
              <span aria-hidden className="font-mono fs-11">
                !
              </span>
              Directory not found on {mac}
            </p>
          )}
          {dirLine && (
            // Copy and colour provisional until the canvas draws the line.
            <p className="flex items-center gap-2 px-1 fs-12.5 text-warning">
              <span aria-hidden className="font-mono fs-11">
                !
              </span>
              {dirLine}
            </p>
          )}
        </div>

        {/* Canvas 63g: under DIRECTORY, only for a git repository on a Mac that serves it. */}
        {worktree.repo && <NewSessionWorktree choice={worktree} tags={tags} />}

        {/* The cards wait for the Mac's defaults, with nothing drawn in their place (calm). */}
        {loaded && (
          <>
            {/* Canvas 84g: above everything it decides. The label is the phone's own. */}
            {picksProvider && (
              <div className="flex flex-col gap-1.5">
                <FieldLabel>PROVIDER</FieldLabel>
                <ProviderField
                  // Another device's providers are its own, and so is why one cannot run.
                  key={machine}
                  providers={offered}
                  value={provider}
                  lastHere={lastProvider}
                  onChange={setPickedProvider}
                  onLogIn={logIn.refused === null ? logIn.actions.onLogIn : undefined}
                  signingIn={signingIn && (signedOut ?? null)}
                  signInNote={signingIn && `${signingInTitle(signingIn)}.`}
                  // With a code on screen its own Cancel is beside it.
                  onCancelLogIn={signingIn?.from === null && signingIn.code === null ? logIn.actions.onCancel : undefined}
                  logInProblem={logIn.error ?? (logIn.account?.state === 'signed_out' ? logIn.account.message : null)}
                  touch
                />
                {signingIn?.code && signingIn.page && logIn.actions.onCancel && (
                  <LoginCodeShown code={signingIn.code} url={signingIn.page} phone disabled={false} onCancel={logIn.actions.onCancel} />
                )}
              </div>
            )}
            {/* Canvas 44d: right under DIRECTORY and before the mode and the
                model, because the directory's account decides which models are
                offered. Only with two or more. */}
            {choosesDir && (
              <ClaudeDirPicker
                dirs={dirs}
                value={claudeDirId}
                hint={claudeDirHint}
                profilesSection={profilesSection}
                onChange={(id) => {
                  // A model picked from another account's catalog may not be in this one.
                  if (id !== claudeDirId) setPickedModel(null)
                  setPickedDir(id)
                }}
              />
            )}
            {!picksProvider && modeField}
            <NewSessionModel
              models={cardSource.models}
              recent={cardSource.recent}
              value={model}
              preselected={cardSource.preselected}
              defaultValue={modelByAnyId(defaults?.model, models)?.value ?? null}
              lastLine={modelHint}
              account={choosesDir ? (dirs.find((d) => d.id === claudeDirId)?.name ?? null) : null}
              claudeDirId={claudeDirId}
              machine={machine}
              mac={mac}
              ownList={ofProfile ? null : providerName}
              onChange={setPickedModel}
            />
            {efforts && effort !== null && (
              <div className="flex flex-col gap-1.5">
                <FieldLabel>EFFORT</FieldLabel>
                <EffortLevels
                  efforts={efforts.efforts}
                  value={effort}
                  onChange={(id) => setPickedEfforts((all) => ({ ...all, [provider]: id }))}
                  touch
                />
              </div>
            )}
            {/* 84g: the model and its effort come first where a provider is chosen. */}
            {picksProvider && modeField}
          </>
        )}

        <div className="flex flex-col gap-1.5">
          <FieldLabel>FIRST PROMPT</FieldLabel>
        <Composer
          aria-label="First prompt"
          sessionKey={{
            cwd: cwd.trim(),
            ...(commandsDir !== null ? { claudeDir: commandsDir } : {}),
            ...(machine !== null ? { machine } : {}),
          }}
          value={prompt}
          onChange={setPrompt}
          enter="newline"
          placement="below"
          variant="dialog"
          hint=""
          commandsOffered={offersCommands}
          placeholder={`What should ${providerName} do?`}
          attachments={attachments}
          control={composer}
          dictation={dictation?.mic.kind === 'none' ? undefined : dictation?.composer}
        />
        {dictation && <DictationLine d={dictation} below />}
        {/* The session composer's photos and slash (9b), under the field. */}
        <div className="flex items-center gap-0.5">
          <PhotoButtons
            disabled={pending || asleep}
            onPhoto={(source) => attachPhoto(source, attachments, () => mounted.current, setPhotoError)}
          />
          {offersCommands && (
            <SlashButton disabled={pending || asleep || !cwd.trim()} onSlash={() => composer.current?.startCommand()} />
          )}
        </div>
        {photoError && (
          <div role="alert" className="px-1 font-mono fs-11 text-[var(--state-input)]">
            {photoError}
          </div>
        )}
        </div>
      </div>
    </MobileScreen>
    </div>
    {/* Over either screen: Start asks these from the harness screen too. */}
      <SheetPresence>
        {deviceSheet && (
          <DeviceSheet
            options={options}
            value={machine}
            onPick={(id) => {
              keepsCarried.current = false
              if (id !== machine) {
                for (const chip of carriedChips.current) attachments.remove(chip)
                carriedChips.current = []
              }
              setPickedDevice(id)
              setDeviceSheet(false)
            }}
            onClose={() => setDeviceSheet(false)}
          />
        )}
      </SheetPresence>
      <SheetPresence>
        {missingDir && (
          <MissingDirectorySheet
            path={missingDir}
            project={basename(missingDir)}
            macName={mac}
            pending={pending}
            onCreate={() => void createAndStart()}
            onBack={() => setMissingDir(null)}
          />
        )}
      </SheetPresence>
      <SheetPresence>
        {question && (
          <McpjsonSheet
            servers={question.servers}
            answers={question.answers}
            project={basename(cwd.trim())}
            macName={chosen?.name || macName || 'your Mac'}
            pending={pending}
            onAnswer={(name, answer) => setQuestion((q) => (q ? { ...q, answers: { ...q.answers, [name]: answer } } : q))}
            onStart={(decisions) => void launch(decisions)}
            onBack={() => setQuestion(null)}
          />
        )}
      </SheetPresence>
    </>
  )
}

/** Canvas 50j DEVICE: the chosen device, a 56 px field that opens the sheet. */
function DeviceField({ option, onOpen }: { option: DeviceOption | null; onOpen: () => void }) {
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      onClick={onOpen}
      className="flex min-h-14 items-center gap-3 rounded-[14px] border border-line/18 bg-space/60 pl-3.5 pr-2.5 text-left"
    >
      <span className="flex text-ink-100">
        <KindGlyph kind={option?.kind ?? 'desktop'} untitled />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate fs-15 font-semibold text-ink-100">{option?.name ?? 'Choose a device'}</span>
        {option && <span className="truncate font-mono fs-10.5 text-ink-900/60">{option.sub}</span>}
      </span>
      <span aria-hidden className="grid h-11 w-8 shrink-0 place-items-center fs-10 text-ink-900/60">
        ▾
      </span>
    </button>
  )
}

/** Canvas 50j `Run it on`: every device; the inert ones carry their reason and take no tap. */
function DeviceSheet({
  options,
  value,
  onPick,
  onClose,
}: {
  options: DeviceOption[]
  value: string | null
  onPick: (id: string) => void
  onClose: () => void
}) {
  return (
    <BottomSheet label="Run it on" onDismiss={onClose} variant="device">
      <div className="flex flex-col gap-3 pb-2">
        <h2 className="fs-18 font-bold">Run it on</h2>
        <div role="radiogroup" aria-label="Device" className="overflow-hidden rounded-[14px] border border-line/12 bg-space/50">
          {options.map((o, i) => (
            <button
              key={o.id}
              type="button"
              role="radio"
              aria-checked={o.id === value}
              aria-disabled={o.inert}
              onClick={() => {
                if (!o.inert) onPick(o.id)
              }}
              className={[
                'flex min-h-14 w-full items-center gap-3 px-3.5 text-left',
                i > 0 ? 'border-t border-line/8' : '',
                o.inert ? 'cursor-default text-ink-900/50' : 'text-ink-100',
              ].join(' ')}
            >
              <span className="flex">
                <KindGlyph kind={o.kind} untitled />
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate fs-14.5 font-semibold">{o.name}</span>
                <span className="truncate font-mono fs-10.5 text-ink-900/60">{o.sub}</span>
              </span>
              <span aria-hidden className={['font-mono fs-13 text-accent', o.id === value ? '' : 'opacity-0'].join(' ')}>
                ✓
              </span>
            </button>
          ))}
        </div>
        <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
      </div>
    </BottomSheet>
  )
}
