import { sessionHas, type PermissionModeInfo } from '@orbital/shared/providers'
import { api } from '../../lib/api'
import { reportError } from '../../lib/errors'
import { permissionMode } from '../../lib/permissionModes'
import { modeSentence, modeShapeOf, providerModes } from '../../lib/providers'
import { isReadOnly, type ApiSession } from '../../lib/types'
import { patchSession } from '../../store/patchSession'
import { useSessionProvider } from '../../store/useProviders'
import { ModeMark } from '../../ui/ModeMark'
import { Choice, Fact, HeadNote, SheetHead } from './parts'

function useSessionModes(session: ApiSession): readonly PermissionModeInfo[] | null {
  return providerModes(session.provider, useSessionProvider(session))?.list ?? null
}

/** The session's mode as its provider describes it; undefined for one this phone was not given. */
export function useSessionMode(session: ApiSession): PermissionModeInfo | undefined {
  return useSessionModes(session)?.find((m) => m.id === session.permissionMode)
}

/** What a mode does, in the cards' short copy. A provider's own modes keep its own sentence. */
function says(mode: PermissionModeInfo, modes: readonly PermissionModeInfo[]): string {
  return (modeShapeOf(modes) === 'dot' && permissionMode(mode.id)?.shortDescription) || modeSentence(mode)
}

/**
 * The Permissions row. A session the terminal owns and a Mac asleep keep the
 * mode and lose the way to change it; a mode this phone was not given shows
 * its own word.
 */
export function ModeFact({ session, offline, onOpen }: { session: ApiSession; offline: boolean; onOpen: () => void }) {
  const modes = useSessionModes(session)
  const mode = useSessionMode(session)
  if (!session.permissionMode) return null
  const switchable = modes !== null && !offline && !isReadOnly(session) && sessionHas(session, 'setMode')
  return (
    <Fact name="Permissions" sub={mode && modes ? says(mode, modes) : undefined} onPress={switchable ? onOpen : undefined}>
      {mode && modes && <ModeMark mode={mode} modes={modes} size="header" />}
      <span>{mode?.name ?? session.permissionMode}</span>
    </Fact>
  )
}

/**
 * The provider's modes (canvas 89d). A pick applies at once, without asking,
 * as on the Mac (docs/decisions/a-permission-mode-switch-applies-at-once.md),
 * and returns to the details, where the new mode stands.
 */
export function ModePage({ session, onBack, onClose }: { session: ApiSession; onBack: () => void; onClose: () => void }) {
  const modes = useSessionModes(session) ?? []
  const current = session.permissionMode

  const choose = (mode: string) => {
    onBack()
    if (mode === current) return
    patchSession(session.id, { permissionMode: mode })
    api.setSessionPermissionMode(session.id, mode).catch((err) => {
      patchSession(session.id, { permissionMode: current })
      reportError(err, 'Failed to switch permission mode')
    })
  }

  return (
    <>
      <SheetHead title="Permissions" sub={<HeadNote>Applies at once</HeadNote>} onBack={onBack} onClose={onClose} />
      <div data-sheet-scroll role="radiogroup" aria-label="Permissions" className="min-h-0 overflow-y-auto overscroll-contain">
        {modes.map((mode) => (
          <Choice
            key={mode.id}
            mark={<ModeMark mode={mode} modes={modes} size="touch" />}
            label={mode.name}
            sub={says(mode, modes)}
            on={mode.id === current}
            onPress={() => choose(mode.id)}
          />
        ))}
      </div>
    </>
  )
}
