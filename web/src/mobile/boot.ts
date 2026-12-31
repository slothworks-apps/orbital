import { TAGS_TOPIC } from '@orbital/shared/tags'
import { App } from '@capacitor/app'
import { ALONE_GRACE_MS } from '@orbital/shared/remote/groupClient'
import type { TunnelEvent } from '@orbital/shared/remote/tunnel'
import { configureApi } from '../lib/api'
import { configureImages } from '../lib/images'
import { isPdfPath } from '../lib/pathLinks'
import { hostsToReread } from '../lib/providers'
import { configurePdf } from '../lib/pdf'
import { configureSocket, getSocket } from '../lib/socket'
import { configureViewSource } from '../lib/views/source'
import { configureTranscriptPages, configureTranscriptPreviews, rereadProviders, rereadProvidersOf, useOrbital, type ErrorsEvent, type SessionsEvent } from '../store/store'
import { connect, recheckOnForeground } from './connect'
import { wireCache } from './cacheWriter'
import { markSummarized, wireEndedFold } from './endedFold'
import { keptRecording, pruneAfterResync } from './dictation/keptRecording'
import { refreshQuestionSetting } from './questionSetting'
import { PHONE_OUTPUT_TAIL_BYTES, PHONE_SUBAGENT_PAGE, TRANSCRIPT_PAGE_SIZE } from './constants'
import { fileCache } from './files/fileCache'
import { readPath } from './files/fileResolver'
import { makeNamedFileResolver, makePdfLoader, type ReadNamed } from './files/namedFiles'
import { installFileOpen } from './files/open'
import { makePhoneViewSource } from './files/viewSource'
import { forgetEverything } from './forget'
import { lockAtStart } from './lock'
import { recheckScreenLock } from './lockFlow'
import { seedNotifications, setActive, setRules, wireNotifications } from './notify'
import { wireArmedAlerts } from './alert/ring'
import { readNotificationsCache, readSessionsCache } from './platform/cache'
import { readCachedImage, writeCachedImage } from './platform/imageCache'
import { loadAppLock } from './platform/appLock'
import { readDeviceLock } from './platform/deviceLock'
import { loadGroup } from './platform/group'
import { loadOrCreateIdentity } from './platform/identity'
import { loadEnded, loadStandalone, loadUnpaired } from './platform/pairing'
import { goStandalone, standaloneRelay } from './standalone'
import { pairingFromGroup, type GroupRecord, type Pairing } from './platform/parse'
import { installNotificationChannels, installPushListeners, registerPush } from './platform/push'
import { dismissTopSheet, isGated, isPushedScreen, lockEnabled, openFromNotice, pairGoneFor, useMobile, type DeviceView } from './state'
import { clientRef } from './transport/clientRef'
import { groupRef, type GroupHandle } from './transport/groupRef'
import { makeImageResolver } from './transport/imageResolver'
import { makeTunnelFetch } from './transport/tunnelFetch'
import { TunnelSocket } from './transport/tunnelSocket'
import { anySupports, sessionSupports } from './version'
import { sessionForWake } from './wakeOpen'
import { configureTakeReport } from '../store/takeContextReport'
import { sessionOffline } from './deviceList'
import { rereadReturned, rereadSession } from './returned'
import { decideWhatsNew } from './WhatsNew'
import { makeTunnelUpload } from './transport/tunnelUpload'
import { applySystemTextScale } from './platform/textScale'

/**
 * A notification tapped to start the app arrives while boot is still
 * choosing a screen; it waits here and runs once boot has chosen one.
 */
let booted = false
let pendingOpen: (() => void) | null = null

function afterBoot(open: () => void): void {
  if (booted) open()
  else pendingOpen = open
}

/**
 * Wires the phone once, before the first render (spec § 3): the four seams
 * pointed at the tunnel, the hub topics the list needs, the cache, the app
 * lifecycle, notifications, and the paired Mac's link when there is one.
 */
export async function boot(): Promise<void> {
  // First, before anything awaits: a cold start from a tap must find its listener (spec § 6.5).
  installPushListeners({
    openList: () => afterBoot(() => openFromNotice(() => useMobile.getState().go('list'))),
    openWake: (tag) => afterBoot(() => openFromNotice(() => {
      useMobile.getState().go('list')
      void sessionForWake(clientRef, tag, () => anySupports('wakeOpen')).then((id) => {
        // Only while the list the tap opened is still what the user looks at.
        if (id && useMobile.getState().screen === 'list') useMobile.getState().openSession(id)
      })
    })),
    openSession: (id) => afterBoot(() => openFromNotice(() => useMobile.getState().openSession(id))),
  })
  void installNotificationChannels()
  wireNotifications()
  // Armed alerts that ring while the phone is connected (spec 2026-12-21-armed-alert-design § 6).
  wireArmedAlerts()
  configureTranscriptPages(TRANSCRIPT_PAGE_SIZE)
  configureTranscriptPreviews(false)
  applySystemTextScale()
  configureApi({
    fetch: makeTunnelFetch(clientRef),
    upload: makeTunnelUpload(clientRef),
    // Each answer must fit one relay frame (spec 2026-10-05-mobile-next § 3).
    subagentPageSize: PHONE_SUBAGENT_PAGE,
    taskOutputMaxBytes: PHONE_OUTPUT_TAIL_BYTES,
    crewMemberPageSize: TRANSCRIPT_PAGE_SIZE,
    crewBrief: true,
  })
  configureSocket({ WebSocketImpl: () => new TunnelSocket(clientRef) as unknown as WebSocket })
  // Named files — reply thumbnails, the gallery's agent items, PDFs — come over `file_get`.
  const readNamed: ReadNamed = (req) => readPath({ client: clientRef, cache: fileCache }, req)
  // Each session's own device decides; a reply's files belong to the session open on screen.
  const servesPdf = (sessionId: string | null) => sessionSupports('media', sessionId)
  configureImages({
    resolve: makeImageResolver(clientRef, { read: readCachedImage, write: writeCachedImage }),
    resolvePath: makeNamedFileResolver(readNamed),
    canShowPath: (path) => !isPdfPath(path) || servesPdf(useOrbital.getState().ui.selectedId ?? useMobile.getState().sessionId),
  })
  configurePdf({ load: makePdfLoader(readNamed, undefined, servesPdf) })
  // The Mac asleep is a failure of the report taken from the read-out (canvas 71e).
  configureTakeReport({
    asleep: (sessionId) => sessionOffline(useMobile.getState(), useOrbital.getState().sessions[sessionId]?.machine?.id ?? null),
  })
  // A generated view's payload over REST, its data copy over `file_get` (spec 2026-11-18-generated-views-design § Phone).
  configureViewSource(
    makePhoneViewSource({
      files: { client: clientRef, cache: fileCache },
      serves: (sessionId) => sessionSupports('views', sessionId),
    }),
  )
  installFileOpen()
  clientRef.on(onClientEvent)
  wireSocket()
  wireSelection()
  wireProviders()
  wireReturns()
  wireCache()
  wireEndedFold()
  await installLifecycle()

  // The device lock is read before the first screen: without a screen lock
  // 9s stands in front of everything, pairing included.
  const [record, unpaired, ended, standalone, cached, rules, appLock, device] = await Promise.all([
    loadGroup(), loadUnpaired(), loadEnded(), loadStandalone(), readSessionsCache(), readNotificationsCache(), loadAppLock(),
    readDeviceLock(),
  ])
  // WHAT'S NEW: a phone that was in use before this launch was updated, not installed afresh.
  decideWhatsNew(record !== null || unpaired !== null || ended !== null || standalone !== null)
    .catch((err: unknown) => console.warn('[mobile] could not read what’s new', err))
  const pairing = record ? await groupPairing(record) : null
  if (rules) setRules(rules.value)
  if (cached) {
    useOrbital.getState().seatSessions(cached.value.sessions, cached.value.tags)
    useMobile.setState({ asOf: cached.asOf })
  }
  useMobile.setState({
    pairing,
    unpaired: unpaired !== null,
    macName: pairing?.macName ?? unpaired?.macName ?? null,
    // The group's ending is told under THIS PHONE (canvas 50n) until OK.
    groupEnded: pairing ? null : ended,
    // Standalone after a group's ending, the phone opens on its standalone page (canvas 50m/50n).
    screen: unpaired ? 'unpaired' : pairing ? 'list' : ended || standalone ? 'settings' : 'pairing',
    appLock,
    screenLock: !device.secure,
    lockLabel: device.label,
    lock: lockAtStart(lockEnabled({ appLock, pairing })),
  })
  booted = true
  const open = pendingOpen
  pendingOpen = null
  // Standalone after the group's ending: back on its relay while the notice is up (canvas 50n).
  if (!pairing && !unpaired && standalone) {
    goStandalone(standalone).catch((err: unknown) => console.warn('[mobile] could not stay on the relay', err))
  }
  if (!pairing || unpaired) return
  // Only a paired phone has sessions to open; behind 9s or 9t the tap waits (`openFromNotice`).
  open?.()
  try {
    if (record) await connect(record)
  } finally {
    // Whatever connect met: the client keeps the token for the link the next connect builds.
    void registerPush()
  }
}

/**
 * The stored group as "this phone is in a group" (`pairingFromGroup`). The
 * fingerprint needs this phone's key; a key that cannot be read now leaves
 * it empty rather than the phone out of its group.
 */
async function groupPairing(record: GroupRecord): Promise<Pairing | null> {
  try {
    return pairingFromGroup(record, (await loadOrCreateIdentity()).publicKey)
  } catch (err) {
    console.warn('[mobile] could not read this phone\'s key', err)
    const first = record.group.paired.at(0)
    if (!first) return null
    return {
      relay: record.relay, mac: first.id, macName: first.name, fingerprint: '', pairedAt: first.pairedAt,
      ...(record.relaySecret !== undefined ? { relaySecret: record.relaySecret } : {}),
    }
  }
}

function onClientEvent(event: TunnelEvent): void {
  // Read before `apply`, which clears the pairing when the pair is gone.
  const handle = groupRef.current
  const grouped = handle?.group.inGroup() ?? false
  const gone = pairGoneFor(event, useMobile.getState().pairing, grouped)
  // The primary dissolved the group or removed this phone: standalone, told under THIS PHONE (canvas 50n), not 9h.
  const ended = gone && event.type === 'unpaired' ? handle?.group.ended() ?? null : null
  if (ended) {
    const pairing = useMobile.getState().pairing
    forgetEverything({ unpaired: false, ended })
      // Standalone, it stays on its relay with its key (canvas 50n): online, and able to show its code.
      .then(() => (pairing ? goStandalone(standaloneRelay(pairing)) : undefined))
      .catch((err: unknown) => console.warn('[mobile] could not forget the group', err))
    return
  }
  useMobile.getState().apply(event, grouped)
  if (gone) {
    // Deleted on first contact, then 9h (spec § 4).
    forgetEverything({ unpaired: true }).catch((err: unknown) => console.warn('[mobile] could not forget the pair', err))
    return
  }
  if (handle && grouped && event.type === 'relay_error' && event.code === 'bad_secret') unreachableAfterGrace(handle)
  if (event.type === 'hub') refetchDropped(event.frame)
}

/**
 * A grouped phone's relay refused its secret and stopped its link: nothing
 * more will come from the relay to say whether a member reaches it. As
 * after `pairs_lost`, the unreachable card comes `ALONE_GRACE_MS` later —
 * its Pair again is how a new secret arrives — unless the group was
 * forgotten or replaced meanwhile, or a channel is up after all.
 */
function unreachableAfterGrace(handle: GroupHandle): void {
  setTimeout(() => {
    if (groupRef.current !== handle || clientRef.ready) return
    useMobile.setState({ unreachable: true })
  }, ALONE_GRACE_MS)
}

/** A hub frame too large for one relay frame arrives as `dropped` (parent § 7): read that session's page again. */
function refetchDropped(frame: unknown): void {
  const f = frame as { topic?: unknown; event?: unknown } | null
  if (f?.event !== 'dropped' || typeof f.topic !== 'string' || !f.topic.startsWith('session:')) return
  const id = f.topic.slice('session:'.length)
  useOrbital.getState().reloadTranscript(id).catch((err: unknown) => console.warn('[mobile] could not reload a dropped transcript', err))
}

/** A Mac that is back, or updated, may run what it could not before, and the default member's list is one of theirs. */
function wireProviders(): void {
  const hosts = (devices: readonly DeviceView[]) => devices.map((d) => ({ id: d.id, up: d.ready, version: d.version }))
  useMobile.subscribe((state, previous) => {
    if (state.devices === previous.devices) return
    const before = hosts(previous.devices)
    const now = hosts(state.devices)
    rereadProvidersOf(before, now)
    if (hostsToReread(before, now).length > 0) rereadProviders(undefined)
  })
}

/** A Mac that comes back while another kept the tunnel up opens no socket, so `resync` does not run for it. */
function wireReturns(): void {
  useMobile.subscribe((state, previous) => {
    if (state.devices === previous.devices) return
    rereadReturned(previous.devices, state.devices).catch((err: unknown) =>
      console.warn('[mobile] could not read the open session of a returned Mac again', err),
    )
  })
}

/**
 * A screen pushed over a session keeps it selected (`keepsSelection`). Left
 * for the list by a tapped notice, say, nothing else would let go of it, and
 * its topic would keep coming over the relay.
 */
function wireSelection(): void {
  useMobile.subscribe((state, previous) => {
    if (!isPushedScreen(previous.screen) || isPushedScreen(state.screen) || state.screen === 'session') return
    useOrbital.setState((s) => (s.ui.selectedId ? { ui: { ...s.ui, selectedId: null } } : s))
  })
}

function wireSocket(): void {
  const socket = getSocket()
  socket.subscribe('sessions', (msg: SessionsEvent) => useOrbital.getState().queueSessionsEvent(msg))
  socket.subscribe('errors', (msg: ErrorsEvent) => useOrbital.getState().applyErrorsEvent(msg))
  // A Mac's tag list changed: read the (merged) list again. An older Mac never sends it.
  socket.subscribe(TAGS_TOPIC, () => void useOrbital.getState().refreshTags())
  // Every open is a new tunnel, and nothing said while it was down is replayed (parent § 4).
  socket.onStatusChange((status) => {
    if (status === 'open') void resync()
  })
}

/** The list and the open transcript, read again over the tunnel. */
export async function resync(): Promise<void> {
  try {
    const id = useOrbital.getState().ui.selectedId
    // The ENDED fold, once opened, is read again with the list: the seat
    // replaces the map, and the fold would close itself otherwise.
    const endedToo = useMobile.getState().endedLoaded
    // Read before the list: a device that comes up during the read was never asked for its sessions.
    const readyBefore = useMobile.getState().devices.map((d) => d.ready)
    const endedSummary = await useOrbital.getState().loadSessions({ endedToo })
    // The question card follows the Mac's review setting (canvas 9h PHONE).
    refreshQuestionSetting()
    if (!endedToo) markSummarized()
    // The Mac replays nothing on a new tunnel: its list is what the notifier knows from.
    seedNotifications(Object.values(useOrbital.getState().sessions))
    // No summary is a Mac that sent every session: nothing is left to read.
    useMobile.setState({ listedAt: Date.now(), endedSummary, endedLoaded: endedToo || endedSummary === null })
    // A recording kept for a session that is gone would rest the mic everywhere: dropped once
    // the list is known to be whole.
    pruneAfterResync(keptRecording, { endedToo, endedSummary, readyBefore, listed: useOrbital.getState() }).catch((err: unknown) =>
      console.warn('[mobile] could not drop the kept recording of a gone session', err),
    )
    if (id) await rereadSession(id)
  } catch {
    // The next open, or the next return to the foreground, tries again.
  }
}

async function installLifecycle(): Promise<void> {
  try {
    await App.addListener('appStateChange', ({ isActive }) => {
      setActive(isActive)
      if (!isActive) {
        // At once, before the system takes the app-switcher snapshot.
        useMobile.getState().leaveForeground()
        return
      }
      useMobile.getState().returnToForeground()
      applySystemTextScale()
      // Checked again on every return: 9s says so, and a lock set meanwhile lifts it.
      void recheckScreenLock()
      void recheckOnForeground()
    })
    await App.addListener('backButton', () => {
      // Behind 9s or 9t nothing underneath may be navigated: back leaves the app.
      if (isGated(useMobile.getState())) {
        void App.minimizeApp()
        return
      }
      if (dismissTopSheet()) return
      if (useMobile.getState().goBack() === 'exit') void App.minimizeApp()
    })
  } catch {
    // A desktop browser has no app lifecycle to listen to.
  }
}
