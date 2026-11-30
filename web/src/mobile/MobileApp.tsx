import { Banner } from './Banner'
import { JoinRequestSheet } from './JoinRequestSheet'
import { FileScreen } from './screens/FileScreen'
import { LockScreen } from './screens/LockScreen'
import { MediaScreen } from './screens/MediaScreen'
import { MismatchScreen } from './screens/MismatchScreen'
import { NewSessionScreen } from './screens/NewSessionScreen'
import { OwnCodeScreen } from './screens/OwnCodeScreen'
import { PairingScreen } from './screens/PairingScreen'
import { ScreenLockScreen } from './screens/ScreenLockScreen'
import { SessionListScreen } from './screens/SessionListScreen'
import { SessionScreen } from './screens/SessionScreen'
import { SettingsScreen } from './screens/SettingsScreen'
import { SubagentScreen } from './screens/SubagentScreen'
import { TaskScreen } from './screens/TaskScreen'
import { UnpairedScreen } from './screens/UnpairedScreen'
import { useMobile, type Screen } from './state'
import { useSyncExternalStore } from 'react'
import { RestartFrame } from './update/RestartFrame'
import { usePhoneUpdate } from './update/state'
import { usePhoneUpdateNotice } from './update/UpdateNotice'

/**
 * One screen at a time, chosen by in-memory state (spec § 5), behind two
 * gates (spec 2026-10-06-pairing-code-and-app-lock-design § 2, § 3). 9s
 * replaces everything: nothing underneath may start, the scanner least of
 * all. 9t stands over the screen, which stays mounted and is there again
 * on unlock; the banner, which names sessions, waits with it.
 */
export function MobileApp() {
  const screen = useMobile((s) => s.screen)
  const screenLock = useMobile((s) => s.screenLock)
  const locked = useMobile((s) => s.lock !== 'open')
  // The UPDATE notice waits in the queue; only the session list shows it.
  usePhoneUpdateNotice()
  const restarting = usePhoneUpdate((s) => (s.shown?.phase === 'restarting' ? s.shown.bundle.version : null))
  if (screenLock) {
    return (
      <div className="h-full bg-space font-sans text-text-bright">
        <ScreenLockScreen />
      </div>
    )
  }
  const wide = useWide()
  if (wide && SPLIT.has(screen)) {
    return (
      <div className="flex h-full bg-space font-sans text-text-bright">
        {!locked && <Banner />}
        <div className="h-full w-[380px] shrink-0 border-r border-white/10">
          <SessionListScreen />
        </div>
        <div className="h-full min-w-0 flex-1">
          {screen === 'list' && <EmptyDetail />}
          {screen === 'session' && <SessionScreen />}
          {screen === 'subagent' && <SubagentScreen />}
          {screen === 'task' && <TaskScreen />}
          {screen === 'media' && <MediaScreen />}
          {screen === 'file' && <FileScreen />}
          {screen === 'settings' && <SettingsScreen />}
          {screen === 'new' && <NewSessionScreen />}
        </div>
        {!locked && <JoinRequestSheet />}
        {locked && <LockScreen />}
        {restarting && <RestartFrame version={restarting} />}
      </div>
    )
  }
  return (
    <div className="h-full bg-space font-sans text-text-bright">
      {!locked && <Banner />}
      {screen === 'pairing' && <PairingScreen />}
      {screen === 'list' && <SessionListScreen />}
      {screen === 'session' && <SessionScreen />}
      {screen === 'subagent' && <SubagentScreen />}
      {screen === 'task' && <TaskScreen />}
      {screen === 'media' && <MediaScreen />}
      {screen === 'file' && <FileScreen />}
      {screen === 'settings' && <SettingsScreen />}
      {screen === 'code' && <OwnCodeScreen />}
      {screen === 'new' && <NewSessionScreen />}
      {screen === 'unpaired' && <UnpairedScreen />}
      {screen === 'mismatch' && <MismatchScreen />}
      {/* A device asking to join through this phone's code, over whatever screen is up (canvas 50i). */}
      {!locked && <JoinRequestSheet />}
      {locked && <LockScreen />}
      {restarting && <RestartFrame version={restarting} />}
    </div>
  )
}

// SPIKE: tablet split — the list stays on the left, the open screen fills the right.
const SPLIT = new Set<Screen>(['list', 'session', 'subagent', 'task', 'media', 'file', 'settings', 'new'])
const WIDE = '(min-width: 768px)'
function useWide(): boolean {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia(WIDE)
      m.addEventListener('change', cb)
      return () => m.removeEventListener('change', cb)
    },
    () => window.matchMedia(WIDE).matches,
  )
}

function EmptyDetail() {
  return (
    <div className="flex h-full items-center justify-center text-sm text-text-muted">Select a session</div>
  )
}
