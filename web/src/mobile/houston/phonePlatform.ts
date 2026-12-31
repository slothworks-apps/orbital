import { setHoustonPlatform, type HoustonDevice } from '../../houston/platform'
import { useNewSessionPrefill } from '../../store/setupActions'
import { useOrbital } from '../../store/store'
import { UNNAMED_MAC } from '../composer'
import { phoneDeviceOptions } from '../deviceList'
import { useMobile } from '../state'
import { groupRef } from '../transport/groupRef'

/** The devices that take a session now; the default member, which answers Houston, first. */
function devices(): HoustonDevice[] {
  const state = useMobile.getState()
  const first = groupRef.current?.federation.defaultId() ?? null
  const able = phoneDeviceOptions(state, state.members, Date.now()).filter((d) => !d.inert)
  return able
    .map((d) => ({ id: d.id, label: d.name, machine: { id: d.id, name: d.name } }))
    .sort((a, b) => Number(b.id === first) - Number(a.id === first))
}

/** Houston's hands on the phone. */
export function installPhoneHouston(): void {
  setHoustonPlatform({
    currentSession: () => useMobile.getState().sessionId,
    openSession: (id) => useMobile.getState().openSession(id),
    openView(view) {
      // Stats and the error log are the Mac's own screens.
      if (view === 'stats' || view === 'errors') return `${view === 'stats' ? 'Stats are' : 'The error log is'} on the Mac.`
      const { go } = useMobile.getState()
      if (view === 'limits') go('limits')
      else if (view === 'settings') go('settings')
      else go('list')
      return null
    },
    newSession(prefill) {
      useNewSessionPrefill.setState({ prefill })
      useMobile.getState().go('new')
    },
    newSessionWithPrompt(prompt) {
      useNewSessionPrefill.setState({ prompt })
      useMobile.getState().go('new')
    },
    putInComposer(sessionId, text) {
      useOrbital.getState().setComposerDraft(sessionId, text)
      useMobile.getState().openSession(sessionId)
    },
    notices: false,
    hostName: () => useMobile.getState().macName ?? UNNAMED_MAC,
    devices,
  })
}
