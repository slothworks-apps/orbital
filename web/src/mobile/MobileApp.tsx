import { OrbitalMentionsServedContext, OrbitalRosterContext } from '../lib/useOrbitalCatalog'
import { Banner } from './Banner'
import { MemberScreen } from './crew/MemberScreen'
import { MembersScreen } from './crew/MembersScreen'
import { FileChoiceSheet } from './files/FileChoiceSheet'
import { PhoneHouston } from './houston/PhoneHouston'
import { JoinRequestSheet } from './JoinRequestSheet'
import { usePhoneMentionsServed, usePhoneRoster } from './mentionRoster'
import { ColoursScreen } from './screens/ColoursScreen'
import { FileScreen } from './screens/FileScreen'
import { LimitsScreen } from './screens/LimitsScreen'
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
import { useMobile } from './state'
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
      <div className="h-full bg-space font-sans text-ink-100">
        <ScreenLockScreen />
      </div>
    )
  }
  return (
    // The composer's `#` list reads the phone's devices, not the desktop's group status,
    // and is offered only for a Mac that serves it.
    <OrbitalRosterContext.Provider value={usePhoneRoster}>
    <OrbitalMentionsServedContext.Provider value={usePhoneMentionsServed}>
    <div className="h-full bg-space font-sans text-ink-100">
      {!locked && <Banner />}
      {screen === 'pairing' && <PairingScreen />}
      {screen === 'list' && <SessionListScreen />}
      {screen === 'session' && <SessionScreen />}
      {screen === 'subagent' && <SubagentScreen />}
      {screen === 'task' && <TaskScreen />}
      {screen === 'media' && <MediaScreen />}
      {screen === 'crew' && <MembersScreen />}
      {screen === 'member' && <MemberScreen />}
      {screen === 'file' && <FileScreen />}
      {screen === 'settings' && <SettingsScreen />}
      {screen === 'code' && <OwnCodeScreen />}
      {screen === 'colours' && <ColoursScreen />}
      {screen === 'new' && <NewSessionScreen />}
      {screen === 'limits' && <LimitsScreen />}
      {screen === 'unpaired' && <UnpairedScreen />}
      {screen === 'mismatch' && <MismatchScreen />}
      {/* A device asking to join through this phone's code, over whatever screen is up (canvas 50i). */}
      {!locked && <JoinRequestSheet />}
      {/* A bare file name's matches, over the transcript it was tapped in (canvas `Feature - Path menu glyphs` 1f). */}
      {!locked && <FileChoiceSheet />}
      {/* Houston, over the list or a session (canvas `Feature - Houston` 88g). */}
      {!locked && <PhoneHouston />}
      {locked && <LockScreen />}
      {restarting && <RestartFrame version={restarting} />}
    </div>
    </OrbitalMentionsServedContext.Provider>
    </OrbitalRosterContext.Provider>
  )
}
