import '@fontsource/manrope/latin-400.css'
import '@fontsource/manrope/latin-600.css'
import '@fontsource/jetbrains-mono/latin-400.css'
import './theme.css'
import { StrictMode, Suspense, lazy, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { dispatchFromMenu, installKeyListener } from './lib/commands'
import { hasDesktopBridge, initDesktopBridge, onCommand, onDesktopOpenStandingAgent, updateBridge } from './lib/desktop'
import { isMac } from './lib/platform'
import { useAppUpdate } from './store/appUpdate'
import { setWindowFullScreen } from './lib/windowChrome'
import { useOrbital } from './store/store'
import { openAgent } from './store/standing'
import { ErrorBoundary, resetErrorBoundaries } from './ui/ErrorBoundary'
import { Unauthorized } from './ui/Unauthorized'
import { useUnauthorized } from './lib/unauthorized'
import { parseStatsRoute } from './stats/route'
import { parseLimitsRoute } from './limits/route'
import { installTextMenu } from './ui/TextContextMenu'
import { parseSessionWindowRoute } from './lib/sessionWindowRoute'
import { parseWalkthroughRoute } from './walkthrough/route'
import { TEXT_SCALES_STORAGE_KEY, applyTextScales, rememberedTextScales, textScales } from './lib/textScale'
import {
  COLOUR_THEME_STORAGE_KEY,
  DEFAULT_COLOUR_THEME,
  applyColourTheme,
  macColourTheme,
  onSystemAppearanceChange,
  resolvedTokenHex,
  systemPrefersDark,
} from './lib/colourTheme'
import { setThemeBackground } from './lib/desktop'
import { onBroadcastSettings } from './lib/settingsBroadcast'
import {
  SHORTCUT_MODIFIER_STORAGE_KEY,
  rememberedShortcutModifier,
  setShortcutModifier,
  shortcutModifierOf,
} from './lib/keymap'

// Lazy on EVERY side of the route branch, because importing `App.tsx` is
// not free: it calls `getSocket()` at module scope (its once-per-page-load
// guarantee — see `lib/socket.ts`), so an eager import here would open the
// app's WebSocket underneath the server-free sandbox and the stats page.
const App = lazy(() => import('./App.tsx'))
const SandboxPage = lazy(() =>
  import('./sandbox/SandboxPage.tsx').then((m) => ({ default: m.SandboxPage }))
)
const ClusterSandboxPage = lazy(() =>
  import('./sandbox/ClusterSandboxPage.tsx').then((m) => ({ default: m.ClusterSandboxPage }))
)
const StatsPage = lazy(() => import('./stats/StatsPage.tsx').then((m) => ({ default: m.StatsPage })))
const LimitsPage = lazy(() => import('./limits/LimitsPage.tsx').then((m) => ({ default: m.LimitsPage })))
const SessionWindow = lazy(() =>
  import('./SessionWindow.tsx').then((m) => ({ default: m.SessionWindow }))
)
const WalkthroughPage = lazy(() =>
  import('./walkthrough/WalkthroughPage.tsx').then((m) => ({ default: m.WalkthroughPage }))
)

/**
 * Desktop half of "pinch belongs to the map" (the mobile half is the viewport
 * meta in `index.html`, which desktop browsers ignore).
 *
 * A trackpad pinch reaches the page as a `wheel` event with `ctrlKey` set, and
 * the browser zooms the document unless it is prevented. It has to be a manual
 * listener with `{ passive: false }`: React attaches `wheel` passively, and
 * `preventDefault()` inside a passive listener does nothing at all — which is
 * why the map's own `onWheel` could never have stopped this.
 *
 * Only the pinch is swallowed. Plain wheel scrolling still reaches panels, and
 * ⌘+/− keyboard zoom is untouched — pages cannot reliably intercept it, and
 * leaving it is the one way back if the meta tag ever becomes a problem.
 */
window.addEventListener(
  'wheel',
  (e) => {
    if (e.ctrlKey) e.preventDefault()
  },
  { passive: false }
)

/**
 * Dev only: let a hot update clear whatever the boundaries caught.
 *
 * Orbital is used to drive sessions that edit Orbital, so its own `web/src`
 * is hot-swapped mid-write and a component regularly arrives in a state that
 * parses but throws. The update after it is almost always valid again — this
 * is what lets the tab heal itself then, instead of sitting on the fallback
 * until someone presses ⌘R. See
 * `docs/fixes/hmr-of-a-half-written-file-kills-the-open-ui.md`.
 */
import.meta.hot?.on('vite:afterUpdate', resetErrorBoundaries)

/**
 * `/sandbox` swaps the whole app for the planet animation workbench. A real
 * path, unlike the session URL's query parameter (`lib/sessionUrl.ts`),
 * because the web app is only ever served by vite (the Fastify server hosts
 * no static files), and vite's default `appType: 'spa'` already rewrites
 * unknown paths to `index.html` in both `dev` and `preview`. If the bundle
 * ever moves behind another host, that host needs the same SPA fallback for
 * this route to survive a refresh. Branching here rather than inside `App`
 * keeps the sandbox free of App's side effects — no WebSocket, no store
 * loads.
 */
const sandbox = window.location.pathname === '/sandbox'
/**
 * `/sandbox/cluster` — the real space map over a fixed set of sessions, for
 * looking at how a settled cluster spaces its labels and pills;
 * `/sandbox/cluster/hole` adds a clump resting beside the hole's label;
 * `/sandbox/cluster/play` has buttons that make things happen, and grouping.
 * Same kind of branch as `/sandbox`, for the same reasons.
 */
const clusterSandbox =
  ['/sandbox/cluster', '/sandbox/cluster/hole', '/sandbox/cluster/play'].includes(window.location.pathname)

/**
 * `/session/<id>` — a detached session window, one more branch of the same
 * kind (spec: 2026-09-23-detached-session-windows-design).
 */
const sessionWindowId = parseSessionWindowRoute(window.location.pathname)

/**
 * Under Electron, clicking a notification asks the map to open that session,
 * and the main process pushes the list of detached sessions and whether the
 * window is full screen (which drops the window chrome, `lib/windowChrome`).
 * In a browser
 * there is no bridge and this does nothing. The store is a module singleton,
 * so it is ready here — the listeners only ever fire after the page has
 * loaded.
 *
 * Not in a detached window: it must never learn the detached list, or its own
 * `select` would be redirected to focusing itself.
 */
if (sessionWindowId === null) {
  onDesktopOpenStandingAgent(openAgent)
  initDesktopBridge({
    select: (id) => useOrbital.getState().select(id),
    setDetached: (ids) => useOrbital.getState().setDetached(ids),
    setFullScreen: setWindowFullScreen,
  })
}

/**
 * Text size (spec 2026-10-27-text-size-design). The root paints at the last
 * scales this origin applied, before any settings arrive; once a window has
 * its settings it applies theirs and remembers them, and every other window —
 * a detached session's, Stats, Limits, which never load settings — follows
 * through the `storage` event. A saved setting also reaches the other
 * windows' stores through the broadcast.
 */
const root = document.documentElement
applyTextScales(root, rememberedTextScales(localStorage.getItem(TEXT_SCALES_STORAGE_KEY)))
useOrbital.subscribe((state, prev) => {
  if (!state.settingsLoaded || state.settings === prev.settings) return
  const scales = textScales(state.settings)
  applyTextScales(root, scales)
  localStorage.setItem(TEXT_SCALES_STORAGE_KEY, JSON.stringify(scales))
})
window.addEventListener('storage', (event) => {
  if (event.key === TEXT_SCALES_STORAGE_KEY) applyTextScales(root, rememberedTextScales(event.newValue))
})

/** Colour theme, remembered and followed across windows the same way. */
applyColourTheme(root, localStorage.getItem(COLOUR_THEME_STORAGE_KEY) ?? DEFAULT_COLOUR_THEME)
function paintColourTheme(): void {
  const state = useOrbital.getState()
  if (!state.settingsLoaded) return
  const theme = macColourTheme(state.settings, systemPrefersDark())
  applyColourTheme(root, theme)
  localStorage.setItem(COLOUR_THEME_STORAGE_KEY, theme)
  // The panel's top stop, which a detached window paints before it loads.
  const background = resolvedTokenHex(root, 'raised')
  if (background) setThemeBackground(background)
}
useOrbital.subscribe((state, prev) => {
  if (state.settings !== prev.settings || state.settingsLoaded !== prev.settingsLoaded) paintColourTheme()
})
onSystemAppearanceChange(paintColourTheme)
window.addEventListener('storage', (event) => {
  if (event.key === COLOUR_THEME_STORAGE_KEY) applyColourTheme(root, event.newValue ?? DEFAULT_COLOUR_THEME)
})
onBroadcastSettings((patch) => useOrbital.setState((state) => ({ settings: { ...state.settings, ...patch } })))

/**
 * The Shortcut modifier off the Mac (spec 2026-12-12-windows-and-linux-desktop
 * -design § Shortcuts off the Mac), remembered and followed across windows
 * the way text size is, so a detached window reads keys the same way.
 */
if (hasDesktopBridge() && !isMac()) root.dataset.windowFrame = 'system'
setShortcutModifier(rememberedShortcutModifier(localStorage.getItem(SHORTCUT_MODIFIER_STORAGE_KEY)))
useOrbital.subscribe((state, prev) => {
  if (!state.settingsLoaded || state.settings === prev.settings) return
  const mode = shortcutModifierOf(state.settings)
  setShortcutModifier(mode)
  localStorage.setItem(SHORTCUT_MODIFIER_STORAGE_KEY, mode)
})
window.addEventListener('storage', (event) => {
  if (event.key === SHORTCUT_MODIFIER_STORAGE_KEY) setShortcutModifier(rememberedShortcutModifier(event.newValue))
})

/**
 * The desktop app's update (canvas `Feature - App update`): the map's
 * UPDATE notice and Settings › Updates read it, and both live in the main
 * window only. `?update-demo` swaps in a stand-in bridge for checking them
 * in a browser — only in a dev server or a build made with
 * `VITE_ORBITAL_UPDATE_DEMO=1`; a release build drops the branch and the
 * module with it (`lib/updateDemo`).
 */
if (
  (import.meta.env.DEV || import.meta.env.VITE_ORBITAL_UPDATE_DEMO === '1') &&
  new URLSearchParams(window.location.search).has('update-demo')
) {
  void import('./lib/updateDemo').then((demo) => demo.installUpdateDemo())
} else if (sessionWindowId === null) {
  const updates = updateBridge()
  if (updates) useAppUpdate.getState().connect(updates)
}

/**
 * `/stats` is the same kind of branch, for the same reasons, and it nests:
 * `parseStatsRoute` tells the dashboard from the per-session drilldown, so
 * the second screen is a prop on one page rather than a second branch here
 * (spec: 2026-09-20-session-stats-design § Web UI).
 */
const stats = parseStatsRoute(window.location.pathname)

/**
 * `/limits` — the plan's usage windows, one more branch of the same kind
 * (spec 2026-10-03-usage-limits-design § 2). `/limits/<account key>` is the
 * same page opened from that account's sun (spec 2026-10-20-limit-suns-design § 4).
 */
const limits = parseLimitsRoute(window.location.pathname)

/**
 * `/walkthrough/<id>` — the walkthrough page, one more branch of the same kind
 * (spec: 2026-09-23-walkthrough-design § The page).
 */
const walkthroughId = parseWalkthroughRoute(window.location.pathname)

/**
 * One call for every branch below: `App` and `SessionWindow` (the detached
 * session window) both mount from this same file, and installing ahead of
 * the branch — rather than inside each of them — is what keeps a second
 * mount (a hot update, say) from adding a second listener; `installKeyListener`
 * is a no-op past the first call anyway (spec: 2026-09-23-shortcuts-design § 4).
 */
installKeyListener()

/**
 * The context menu on selected text and in fields (spec
 * 2026-11-02-text-context-menu-design): one document listener for every
 * page, installed here for the key listener's reason.
 */
installTextMenu()

/**
 * The desktop menu's other half: a picked item (or its accelerator) arrives
 * here as a command id (spec: 2026-09-23-shortcuts-design § 5). It obeys
 * the key's dialog rule: while a dialog is open only a global command runs
 * (`dispatchFromMenu`). Here rather than in `App` and
 * `SessionWindow` for the same reason as the key listener — an effect runs
 * twice under StrictMode and again on a hot update, and each run would add
 * one more IPC listener, so one click would dispatch twice — and because
 * the main window's other pages (stats, walkthrough) have handlers too, e.g.
 * `PageBar`'s `global.map`. Main sends to the focused window, and Map to
 * the main window.
 */
onCommand((id) => {
  dispatchFromMenu(id)
})

/**
 * A page the server refused for lacking the API token shows one quiet screen
 * in place of every route, above the error boundary: whatever the refused
 * requests left half-loaded underneath is unmounted with it (spec
 * 2026-10-03-api-token-and-named-files-design).
 */
function AuthGate({ children }: { children: ReactNode }) {
  return useUnauthorized() ? <Unauthorized /> : children
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AuthGate>
      {/* Outermost net: App's own body (the WS wiring, the URL sync) throwing
          should still leave something on screen to reload from. */}
      <ErrorBoundary label="Orbital">
        <Suspense fallback={null}>
          {sandbox ? (
            <SandboxPage />
          ) : clusterSandbox ? (
            <ClusterSandboxPage />
          ) : stats ? (
            <StatsPage route={stats} />
          ) : limits ? (
            <LimitsPage account={limits.account} />
          ) : sessionWindowId !== null ? (
            <SessionWindow id={sessionWindowId} />
          ) : walkthroughId !== null ? (
            <WalkthroughPage id={walkthroughId} />
          ) : (
            <App />
          )}
        </Suspense>
      </ErrorBoundary>
    </AuthGate>
  </StrictMode>,
)
