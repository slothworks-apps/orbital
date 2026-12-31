import { LOCAL_DEVICE, deviceOptions } from '../../lib/devices'
import { setHoustonPlatform } from '../../houston/platform'
import { LIMITS_PATH } from '../../limits/route'
import { STATS_PATH } from '../../stats/route'
import { openNewSessionWith, openNewSessionWithPrompt } from '../../store/setupActions'
import { useOrbital } from '../../store/store'

/** Houston's hands in the main window. */
export function installDesktopHouston(): void {
  setHoustonPlatform({
    currentSession: () => useOrbital.getState().ui.selectedId,
    openSession: (id) => void useOrbital.getState().select(id),
    openView(view) {
      const { setDialog } = useOrbital.getState()
      if (view === 'stats') window.location.assign(STATS_PATH)
      else if (view === 'limits') window.location.assign(LIMITS_PATH)
      else if (view === 'map') useOrbital.setState((s) => ({ ui: { ...s.ui, selectedId: null, dialog: null } }))
      else setDialog(view)
    },
    newSession: openNewSessionWith,
    newSessionWithPrompt: openNewSessionWithPrompt,
    putInComposer(sessionId, text) {
      const { composerDrafts, setComposerDraft, select, ui } = useOrbital.getState()
      const draft = composerDrafts[sessionId]?.trim()
      setComposerDraft(sessionId, draft ? `${draft}\n${text}` : text)
      if (ui.selectedId !== sessionId) void select(sessionId)
    },
    hostName: () => 'Orbital on this computer',
    devices: () =>
      deviceOptions(useOrbital.getState().remote?.group?.members, Date.now())
        .filter((d) => !d.inert)
        .map((d) => (d.id === LOCAL_DEVICE ? { id: d.id, label: d.label } : { id: d.id, label: d.name, machine: { id: d.id, name: d.name } })),
  })
}
