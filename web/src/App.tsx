import { TAGS_TOPIC } from '@orbital/shared/tags'
import { useEffect, useState } from 'react'
import {
  useOrbital,
  parseDetailPanelWidth,
  parseSidebarWidth,
  resolvePanelPairWidths,
  PANEL_GUTTER_PX,
  openSettingsSection,
  statePullRequest,
} from './store/store'
import { useBranchStatusFocusRefresh } from './lib/useBranchStatusFocusRefresh'
import type { ErrorsEvent, RemoteEvent, SessionsEvent, SettingsEvent } from './store/store'
import { SETTINGS_TOPIC } from '@orbital/shared/sharedSettings'
import { reloadSharedTags } from './store/sharedTags'
import { getSocket } from './lib/socket'
import { useCommand } from './lib/commands'
import { notifyDesktopSettingsChanged, setDesktopOpenSession, setDesktopShortcutModifier, setMenuCommands } from './lib/desktop'
import { menuCommands, shortcutModifierOf } from './lib/keymap'
import { harnessEnabled, houstonEnabled, progressListEnabled, terminalEnabled } from './lib/experimental'
import { nextNeedingInput, sidebarOrder, stepSession } from './lib/sidebarOrder'
import { useViewportWidth } from './lib/useViewportWidth'
import { useTranscriptCheck } from './lib/useTranscriptCheck'
import { useBrowserBridge } from './lib/useBrowserBridge'
import { STATS_PATH } from './stats/route'
import type { ApiSession } from './lib/types'
import { GroupLayer } from './panels/GroupLayer'
import { escapeGroup } from './store/galaxies'
import { MapView } from './map/MapView'
import { Sidebar } from './panels/Sidebar'
import { SessionMenuHost } from './panels/SessionContextMenu'
import { SessionDialogs } from './panels/SessionDialogs'
import { DetailPanel } from './panels/DetailPanel'
import { StandingPanel } from './panels/standing/StandingPanel'
import { useStandingAgents } from './store/standing'
import { SubagentPanel } from './panels/SubagentPanel'
import { TaskOutputPanel } from './panels/TaskOutputPanel'
import { HarnessPanel } from './panels/HarnessPanel'
import { ProgressPanel } from './panels/ProgressPanel'
import { CrewPanel } from './panels/crew/CrewPanel'
import { NotesPanel } from './panels/NotesPanel'
import { NewSessionDialog } from './panels/NewSessionDialog'
import { Settings } from './panels/Settings'
import { ErrorLog } from './panels/ErrorLog'
import { AllTips } from './tips/AllTips'
import { CompactDialog } from './panels/CompactDialog'
import { ContextReportDialogHost } from './panels/contextReport/ContextReportDialog'
import { McpDialog } from './panels/McpDialog'
import { PairConfirmDialog } from './panels/PairConfirmDialog'
import { TerminalDock, TerminalSidePanel } from './terminal/TerminalFrames'
import { useSideSlotWidth, useTerminalHost, useTerminalPlacement } from './terminal/useTerminalHost'
import { dockExtent } from './terminal/layout'
import { useFeedbackNotice } from './ui/FeedbackNotice'
import { MapNoticeHost } from './ui/MapNoticeHost'
import { HoustonPanel } from './panels/houston/HoustonPanel'
import { useNotificationsTip } from './panels/NotificationsTip'
import { useGhTip } from './panels/GhTip'
import { useAutoCompactNotice } from './panels/AutoCompactNotice'
import { useAppUpdateNotice } from './panels/UpdateNotice'
import { useClaudeCodeUpdateNotice } from './panels/ClaudeCodeNotice'
import { useWhatsNewNotice } from './panels/WhatsNew'
import { ErrorBoundary } from './ui/ErrorBoundary'
import { EscapeBoundary, useEscapeLayer } from './ui/escapeLayer'
import {
  readNewSessionParam,
  readSettingsParam,
  useSessionUrl,
  withoutNewSessionParam,
  withoutSettingsParam,
} from './lib/sessionUrl'
import { WINDOW_DRAG_BAND_PX, useSidebarWindowButtons, useWindowBand } from './lib/windowChrome'

/**
 * The app's single WebSocket connection, taken at module level so it's created
 * once per page load — NOT inside the component, where React 18
 * `StrictMode`'s dev-only mount→cleanup→mount cycle would otherwise have to be
 * guarded against spinning up a second socket. `OrbitalSocket.subscribe` is
 * refcounted and idempotent-safe to call repeatedly (each effect below
 * subscribes on mount and unsubscribes via its returned cleanup), so
 * `StrictMode` double-invoking those effects is harmless on its own —
 * this only needs to be a singleton to avoid a second live connection.
 *
 * The connection itself now lives in `lib/socket`, because the store launches
 * sessions and has to subscribe before its own request goes out.
 */
const socket = getSocket()

/**
 * App shell (final integration task): mounts the full-bleed `SpaceMap`,
 * the docked `Sidebar`/`DetailPanel`/`SubagentPanel`, the three dialogs
 * that don't own their own trigger+render site (`NewSessionDialog`/
 * `Settings`, and `SessionDialogs` — `StopDialog` is rendered by
 * `DetailPanel` itself, so it is deliberately NOT repeated here), the one place every
 * message shows (`MapNoticeHost`, the replies included) and the WS status
 * banner. Owns the data lifecycle
 * (`loadInitial` + the `sessions`/`session:<id>` WS subscriptions) and the
 * keymap commands no panel owns (the dialogs, the pages and the session
 * cycling), plus `Esc` — `Sidebar`, `SpaceMap` and the detail panel register
 * their own.
 */
export default function App() {
  const loadInitial = useOrbital((s) => s.loadInitial)
  const queueSessionsEvent = useOrbital((s) => s.queueSessionsEvent)
  const applyErrorsEvent = useOrbital((s) => s.applyErrorsEvent)
  const applyRemoteEvent = useOrbital((s) => s.applyRemoteEvent)
  const applySettingsEvent = useOrbital((s) => s.applySettingsEvent)
  const refreshRemote = useOrbital((s) => s.refreshRemote)
  const setWsStatus = useOrbital((s) => s.setWsStatus)
  const setDialog = useOrbital((s) => s.setDialog)
  const selectedId = useOrbital((s) => s.ui.selectedId)
  const dialog = useOrbital((s) => s.ui.dialog)
  const wsStatus = useOrbital((s) => s.ui.wsStatus)
  const sidebarCollapsed = useOrbital((s) => s.ui.sidebarCollapsed)

  // The desktop window's chrome (spec: 2026-09-24-main-window-chrome-design):
  // the band that drags the window, and the traffic lights following the
  // sidebar. Nothing in a browser or in full screen.
  const windowBand = useWindowBand()
  useSidebarWindowButtons(sidebarCollapsed)
  // The one-time notifications tip, the first of the map's notices (spec
  // 2026-10-08-notifications-off-by-default-design § 3).
  useNotificationsTip()
  // The one-time gh tip, on a launch where gh is not installed (spec
  // 2026-10-20-report-to-github-design § Telling people about gh).
  useGhTip()
  // Said once: Claude Code compacts sooner now, Orbital keeps the full window
  // (spec 2026-12-30-auto-compact-window-design).
  useAutoCompactNotice()
  // The desktop app's update prompt, the toast's UPDATE kind (canvas
  // `Feature - App update`). Nothing outside the desktop app.
  useAppUpdateNotice()
  // A newer Claude Code than the one the server runs, the toast's CLAUDE CODE
  // kind (spec 2026-12-29-claude-code-update-notice-design).
  useClaudeCodeUpdateNotice()
  // WHAT'S NEW after the version changed, the toast's changelog kind (spec
  // 2026-10-19-whats-new-design).
  useWhatsNewNotice()
  // The pull requests beside DONE, whether or not a session is open.
  useBranchStatusFocusRefresh(useOrbital((s) => statePullRequest(s.settings)))
  // The reply to what the user just did, ahead of every notice.
  useFeedbackNotice()

  // The desktop menu is built from the keymap, and the main window is the
  // one that sends it (spec: 2026-09-23-shortcuts-design § 5); `App` never
  // mounts in a detached window. Sending it again (StrictMode, a hot update)
  // only rebuilds the same menu. The commands come back through the
  // `onCommand` listener in `main.tsx`.
  // Sent again when an Experimental switch moves, so a feature switched off
  // takes its menu row with it.
  const harnessOn = useOrbital((s) => harnessEnabled(s.settings))
  const terminalOn = useOrbital((s) => terminalEnabled(s.settings))
  const progressOn = useOrbital((s) => progressListEnabled(s.settings))
  const houstonOn = useOrbital((s) => houstonEnabled(s.settings))
  // Off the Mac the accelerators follow the Shortcut modifier, so a change
  // of it rebuilds the menu too, and main learns it for the terminal's keys
  // and the Edit menu. `main.tsx` has already set the keymap's mode.
  const shortcutModifier = useOrbital((s) => shortcutModifierOf(s.settings))
  useEffect(() => {
    setDesktopShortcutModifier(shortcutModifier)
    setMenuCommands(menuCommands(useOrbital.getState().settings, { mode: shortcutModifier }))
  }, [harnessOn, terminalOn, progressOn, houstonOn, shortcutModifier])

  // Task 8 (spec § 8 "Layout"): with the subagent panel open, it docks at
  // the right edge and the detail panel is pushed left to make room —
  // "map → session → agent". `DetailPanel`/`SpaceMap` each resolve the
  // PANEL WIDTHS themselves (they need the resolved detail width for its
  // own `<Panel>` and for the map's follow inset respectively); this is the
  // one additional site the brief calls out by name — the WRAPPER's own
  // `right` offset, which used to be the static `right-4` below and now has
  // to make room for the subagent panel sitting to its right. `subagentWidthPx`
  // stays 0 (no offset added) whenever the subagent panel is closed, which
  // is what keeps this a no-op in the regression case (requirement 1).
  //
  // The terminal's side panel takes the same slot (canvas `Feature -
  // Terminal` 48b), at its own width; `useSideSlotWidth` says who holds it.
  const slotWidthPx = useSideSlotWidth()
  const subagentPanelOpen = slotWidthPx > 0
  const viewportWidth = useViewportWidth()
  const rawDetailPanelWidth = useOrbital((s) => parseDetailPanelWidth(s.settings, viewportWidth))
  const pairWidths = subagentPanelOpen
    ? resolvePanelPairWidths(rawDetailPanelWidth, slotWidthPx, viewportWidth)
    : { detailWidthPx: rawDetailPanelWidth, subagentWidthPx: 0 }
  const subagentWidthPx = pairWidths.subagentWidthPx
  const detailPanelRightPx = subagentPanelOpen
    ? PANEL_GUTTER_PX + subagentWidthPx + PANEL_GUTTER_PX
    : PANEL_GUTTER_PX

  // The user's own shells (spec 2026-10-05-embedded-terminal-design): the
  // selected session's, in the dock under the map (48a) or the side slot
  // (48b). Nothing at all while the experimental switch is off.
  useTerminalHost(selectedId, { mainWindow: true })
  const terminal = useTerminalPlacement(selectedId)
  const sidebarWidthPx = useOrbital((s) => parseSidebarWidth(s.settings, viewportWidth))
  const dock = dockExtent({
    sidebarCollapsed,
    sidebarWidthPx,
    detailRightPx: detailPanelRightPx,
    detailWidthPx: pairWidths.detailWidthPx,
  })

  // Initial REST snapshot (sessions/tags/rules/settings) — once per mount.
  // The flag gates `useSessionUrl`'s restore: `loadInitial` replaces the whole
  // sessions map, so a session fetched by id before it lands would be dropped.
  // Set on failure too — a restore against an empty store still works (it
  // fetches the one session it needs), and a URL that silently stopped
  // restoring after one bad request would be worse.
  const [initialLoadSettled, setInitialLoadSettled] = useState(false)
  useEffect(() => {
    void loadInitial().finally(() => setInitialLoadSettled(true))
  }, [loadInitial])

  useSessionUrl(initialLoadSettled)
  useStandingAgents()

  // `/?new=1` — the stats empty state's CTA, which had to cross a page load to
  // reach this dialog (see `lib/sessionUrl`). The parameter is stripped as the
  // dialog opens, so closing it and refreshing does not reopen it. Runs before
  // `useSessionUrl`'s mirror can push a URL, because that mirror waits for the
  // initial load and this does not.
  useEffect(() => {
    if (!readNewSessionParam()) return
    window.history.replaceState(null, '', withoutNewSessionParam())
    setDialog('new')
  }, [setDialog])

  // `/?settings=<section>` — the limits page's way into Settings → Sessions
  // (see `lib/sessionUrl`). It waits for the initial load, which replaces the
  // settings the section is written into.
  useEffect(() => {
    if (!initialLoadSettled) return
    const section = readSettingsParam()
    if (!section) return
    window.history.replaceState(null, '', withoutSettingsParam())
    openSettingsSection(section)
  }, [initialLoadSettled])

  useCommand('global.new-session', () => setDialog('new'))
  useCommand('global.settings', () => setDialog('settings'))
  useCommand('global.errors', () => setDialog('errors'))
  // `App` only ever mounts on the map (`main.tsx` branches every other page
  // away before it), so `global.map` has nothing to do here — `PageBar`
  // serves it on the pages that are not the map. Stats is a page load, and
  // under an open dialog that would throw away whatever it holds (the
  // new-session draft), so it waits for the dialog to close.
  const noDialog = dialog === null
  useCommand('global.stats', () => window.location.assign(STATS_PATH), noDialog)

  // Cycling reads the store at the moment of the key rather than subscribing
  // to it: the order is the sidebar's, which changes on every session event,
  // and nothing here renders from it. They stand down under an open dialog:
  // Stop, Clear and End act on the selected session, so moving the selection
  // behind one would retarget its confirm onto a session nobody looked at.
  const select = useOrbital((s) => s.select)
  const cycleTo = (pick: (order: ApiSession[], selectedId: string | null) => string | null) => {
    const state = useOrbital.getState()
    const id = pick(sidebarOrder(state), state.ui.selectedId)
    if (id != null) void select(id)
  }
  useCommand('global.next-session', () => cycleTo((order, at) => stepSession(order, at, 1)), noDialog)
  useCommand(
    'global.previous-session',
    () => cycleTo((order, at) => stepSession(order, at, -1)),
    noDialog
  )
  useCommand('global.next-needs-input', () => cycleTo(nextNeedingInput), noDialog)

  // `sessions` topic feeds the sidebar/map for the app's whole lifetime.
  useEffect(() => {
    return socket.subscribe('sessions', (msg: SessionsEvent) => queueSessionsEvent(msg))
  }, [queueSessionsEvent])

  // `tags` topic: the tag list changed somewhere — another window, the phone,
  // an agent — so read it again (spec 2026-10-25-tag-toggles-and-order-design § Sync).
  useEffect(() => {
    return socket.subscribe(TAGS_TOPIC, () => void useOrbital.getState().refreshTags())
  }, [])

  // `errors` topic — the shared error log, subscribed for the app's whole
  // lifetime exactly like `sessions`, with the returned unsubscribe as this
  // effect's cleanup.
  useEffect(() => {
    return socket.subscribe('errors', (msg: ErrorsEvent) => applyErrorsEvent(msg))
  }, [applyErrorsEvent])

  // WS connection status -> store, surfaced below as the reconnect banner.
  // `onStatusChange` invokes its callback immediately with the current
  // status, so this also seeds `ui.wsStatus` correctly on first mount.
  // Returned unsubscribe is used as this effect's cleanup — without it,
  // StrictMode's dev-only double mount/cleanup/mount (or any real remount
  // over the page's lifetime) would register a second callback forever.
  //
  // Every open (the first connect and each reconnect) also re-reads the
  // mobile remote's status: a reconnect can have missed a pairing request or
  // a device change on the `remote` topic below, and the first open is its
  // initial fetch. Folded into this one registration rather than a second.
  useEffect(() => {
    return socket.onStatusChange((status) => {
      setWsStatus(status)
      if (status === 'open') void refreshRemote()
    })
  }, [setWsStatus, refreshRemote])

  // `remote` topic — the mobile remote's status, for the app's whole lifetime
  // because a pairing request must reach the user wherever they are (spec
  // 2026-10-01-settings-mobile-design § 1).
  useEffect(() => {
    return socket.subscribe('remote', (msg: RemoteEvent) => applyRemoteEvent(msg))
  }, [applyRemoteEvent])

  // `settings` topic — shared values another member of the group changed
  // (spec 2026-10-24-group-shared-settings-design). The desktop's main
  // process is told as after a save here: it sees no topic, and re-reads.
  useEffect(() => {
    return socket.subscribe(SETTINGS_TOPIC, (msg: SettingsEvent) => {
      if (msg.event === 'tags') void reloadSharedTags()
      else if (applySettingsEvent(msg)) notifyDesktopSettingsChanged()
    })
  }, [applySettingsEvent])

  // The selected session's `session:<id>` topic is the store's (`select`).
  useTranscriptCheck(selectedId)
  // Browser events reach the session open here when this window was focused last.
  useBrowserBridge({ isMainWindow: true })
  // The session the panel shows, for the desktop's armed alert: a ring for it
  // stays quiet while this window has focus (spec 2026-12-21-armed-alert-design
  // § 6). A dialog over the map covers the panel, so it shows none then.
  const panelSessionId = dialog === null ? selectedId : null
  useEffect(() => setDesktopOpenSession(panelSessionId), [panelSessionId])
  useEffect(() => () => setDesktopOpenSession(null), [])

  // App is the OUTERMOST escape layer — always registered, so it only ever
  // sees the key when nothing is open above it (see `ui/escapeLayer`). Any
  // open dialog or panel registers later and therefore outranks it, which is
  // why this no longer needs to check `ui.dialog` itself.
  useEscapeLayer(true, () => {
    if (escapeGroup(selectedId !== null)) return
    useOrbital.setState((s) => (s.ui.selectedId ? { ui: { ...s.ui, selectedId: null } } : s))
  })

  return (
    // Everything the shell renders sits one layer in from App's own, so any
    // panel or dialog outranks it for Escape.
    <EscapeBoundary>
    {/* Right-click on a planet, a Desk card or a sidebar row opens the
        session's context menu — here, and not in the website's demos. */}
    <SessionMenuHost>
    <div className="relative h-screen w-screen overflow-hidden bg-space">
      <div className="absolute inset-0">
        <ErrorBoundary label="Space map">
          <MapView />
        </ErrorBoundary>
      </div>

      {/* The window's top band (canvas `Feature - Main window chrome` 24a,
          24g). The hint is a gradient that marks it: over the map and its
          labels (`z-[5]`), under the HUD (`z-[6]`) and the panels, and faded
          out where there is no band. The band itself is a transparent element
          that drags the window; it sits above the HUD so a drag starting in
          it never reaches the map, and FIRST among the chrome in the DOM, so
          every no-drag box after it (`theme.css`, `.orbital-window-band`) is
          cut out of it. Double-clicking it zooms, as macOS does for a title
          bar. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 z-[5] transition-opacity duration-200 ease-[ease]"
        style={{
          height: WINDOW_DRAG_BAND_PX,
          background: 'linear-gradient(180deg, color-mix(in oklab, var(--color-space) 55%, transparent), color-mix(in oklab, var(--color-space) 0%, transparent))',
          opacity: windowBand ? 1 : 0,
        }}
      />
      {windowBand && (
        <div
          aria-hidden
          className="orbital-window-band absolute inset-x-0 top-0 z-[7]"
          style={{ height: WINDOW_DRAG_BAND_PX }}
        />
      )}
      {/* After the band, which its bar's controls are cut out of. */}
      <ErrorBoundary label="Groups">
        <GroupLayer />
      </ErrorBoundary>
      {/* Docked panels inset 16px from the viewport edge, per the export's
          `left:16px;top:16px;bottom:16px` on both 1a's sidebar and 1b's
          detail panel. */}
      {/* One boundary per docked surface, not one around the shell: a panel
          that throws should cost that panel, leaving the other two — and with
          them the session list and the map — readable. See
          `docs/fixes/hmr-of-a-half-written-file-kills-the-open-ui.md`. */}
      <div className="absolute inset-y-4 left-4 z-10">
        <ErrorBoundary label="Sidebar">
          <Sidebar />
        </ErrorBoundary>
      </div>

      {/* `right` eases on the same 420ms curve `Panel.tsx` already animates
          this panel's WIDTH on, and `SpaceMap`'s own right-anchored overlays
          ease on (fix round 1, finding 2) — before this, the width eased in
          while the wrapper's position snapped in one frame. No drag
          exemption is needed the way `SpaceMap`'s `overlayTransition` drops
          its own transition mid-drag: THIS offset never changes while the
          detail panel is being dragged, only when the subagent panel opens
          or closes. */}
      <div
        className="absolute inset-y-4 z-10 transition-[right] duration-[420ms] ease-[cubic-bezier(.2,.8,.2,1)]"
        style={{ right: detailPanelRightPx }}
      >
        <ErrorBoundary label="Detail panel">
          <DetailPanel />
        </ErrorBoundary>
      </div>

      {/* A standing agent takes the detail panel's place: no session is selected while one is open. */}
      <div className="absolute inset-y-4 right-4 z-10">
        <ErrorBoundary label="Standing agent">
          <StandingPanel widthPx={rawDetailPanelWidth} />
        </ErrorBoundary>
      </div>

      {/* Subagent panel: always mounted, like `DetailPanel` above — it
          renders nothing of its own the moment `store.subagentPanel` is
          null (task 7), so there is no open/close gate to duplicate here.
          Docks at the SAME 16px edge inset the detail panel used alone;
          it is the detail panel that moves to make room, not this one. */}
      <div className="absolute inset-y-4 right-4 z-10">
        <ErrorBoundary label="Subagent panel">
          <SubagentPanel widthPx={subagentWidthPx} />
        </ErrorBoundary>
        <ErrorBoundary label="Task output">
          <TaskOutputPanel widthPx={subagentWidthPx} />
        </ErrorBoundary>
        <ErrorBoundary label="Harness">
          <HarnessPanel widthPx={subagentWidthPx} />
        </ErrorBoundary>
        <ErrorBoundary label="Progress list">
          <ProgressPanel widthPx={subagentWidthPx} />
        </ErrorBoundary>
        <ErrorBoundary label="Notes">
          <NotesPanel widthPx={subagentWidthPx} />
        </ErrorBoundary>
        <ErrorBoundary label="Crew">
          <CrewPanel widthPx={subagentWidthPx} />
        </ErrorBoundary>
        {terminal.sideOnScreen && selectedId && (
          <ErrorBoundary label="Terminal">
            <TerminalSidePanel sessionId={selectedId} widthPx={subagentWidthPx} />
          </ErrorBoundary>
        )}
      </div>

      {/* The terminal's dock (48a): under the map, between the sidebar and
          the detail panel, ending where the side slot's panel begins. */}
      {terminal.shown && terminal.placement === 'dock' && selectedId && (
        <ErrorBoundary label="Terminal">
          <TerminalDock sessionId={selectedId} leftPx={dock.leftPx} rightPx={dock.rightPx} />
        </ErrorBoundary>
      )}

      {/* One message at a time at the top centre of the map, over every map
          theme (canvas `Feature - Notifications off` 1a). */}
      <MapNoticeHost />
      {houstonOn && (
        <ErrorBoundary label="Houston">
          <HoustonPanel />
        </ErrorBoundary>
      )}

      {wsStatus !== 'open' && (
        <div className="pointer-events-none absolute inset-x-0 top-0 z-40 flex justify-center pt-3">
          <span
            role="status"
            className="pointer-events-auto rounded-full border border-line/14 bg-panel/88 px-3 py-1 font-mono fs-11 tracking-[0.1em] text-ink-100 backdrop-blur-md"
          >
            reconnecting…
          </span>
        </div>
      )}

      {/* Dialog layer: NewSessionDialog/Settings each already render as
          fixed, full-viewport overlays (z-50) regardless of where they sit
          in the tree, so grouping them here is enough to act as a "portal
          layer" without a literal ReactDOM.createPortal — consistent with
          how Dialog/Settings implement their own overlay today. Tags & rules
          is not here because it is no longer a dialog: it is a section of
          Settings. StopDialog is intentionally absent too — DetailPanel
          owns and renders it itself. Take over, Clear and End are here
          because the context menu opens them for sessions the panel is not
          showing. */}
      <NewSessionDialog open={dialog === 'new'} onClose={() => setDialog(null)} />
      <Settings open={dialog === 'settings'} onClose={() => setDialog(null)} />
      <ErrorLog open={dialog === 'errors'} onClose={() => setDialog(null)} />
      {/* From the tips card beside the map's column (spec 2026-11-16-tips-design). */}
      <AllTips open={dialog === 'tips'} onClose={() => setDialog(null)} />
      <SessionDialogs />
      {/* A `/compact` past running subagents, from the composer or the map's badge. */}
      <CompactDialog />
      <ContextReportDialogHost />
      {/* `/mcp` from the composer (spec 2026-10-01-mcp-servers-in-the-session-design). */}
      <McpDialog />
      {/* A phone asking to pair (spec 2026-10-01-settings-mobile-design § 4). */}
      <PairConfirmDialog />

      {/* The way into the error log lives in SpaceMap's HUD now — an icon
          with the unseen count as its badge, riding the zoom column. */}
    </div>
    </SessionMenuHost>
    </EscapeBoundary>
  )
}
