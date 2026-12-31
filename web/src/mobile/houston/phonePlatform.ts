import { setHoustonPlatform, type HoustonDevice } from '../../houston/platform'
import { LOCAL_DEVICE } from '../../lib/devices'
import { useNewSessionPrefill } from '../../store/setupActions'
import { useOrbital } from '../../store/store'
import { UNNAMED_MAC } from '../composer'
import { phoneDeviceOptions } from '../deviceList'
import { useMobile } from '../state'
import { groupRef } from '../transport/groupRef'

/** The devices that take a session now; the default member, which answers Houston, first and without a machine. */
function devices(): HoustonDevice[] {
  const state = useMobile.getState()
  const first = groupRef.current?.federation.defaultId() ?? null
  const able = phoneDeviceOptions(state, state.members, Date.now()).filter((d) => !d.inert)
  return able
    .map((d) => (d.id === first ? { id: d.id, label: d.name } : { id: d.id, label: d.name, machine: { id: d.id, name: d.name } }))
    .sort((a, b) => Number(b.id === first) - Number(a.id === first))
}

/** Houston's hands on the phone. */
export function installPhoneHouston(): void {
  setHoustonPlatform({
    currentSession: () => useMobile.getState().sessionId,
    openSession: (id) => useMobile.getState().openSession(id),
    openView(view) {
      const { go } = useMobile.getState()
      if (view === 'limits') go('limits')
      else if (view === 'settings') go('settings')
      else if (view === 'map') go('list')
      // Stats and the error log are the Mac's own screens.
      else useOrbital.setState({ toast: { kind: 'info', message: `${view === 'stats' ? 'Stats are' : 'The error log is'} on the Mac.` } })
    },
    newSession(prefill) {
      useNewSessionPrefill.setState({ prefill: { ...prefill, device: prefill.device || LOCAL_DEVICE } })
      useMobile.getState().go('new')
    },
    newSessionWithPrompt(prompt) {
      useNewSessionPrefill.setState({ prompt })
      useMobile.getState().go('new')
    },
    putInComposer(sessionId, text) {
      const { composerDrafts, setComposerDraft } = useOrbital.getState()
      const draft = composerDrafts[sessionId]?.trim()
      setComposerDraft(sessionId, draft ? `${draft}\n${text}` : text)
      useMobile.getState().openSession(sessionId)
    },
    hostName: () => useMobile.getState().macName ?? UNNAMED_MAC,
    devices,
  })
}
