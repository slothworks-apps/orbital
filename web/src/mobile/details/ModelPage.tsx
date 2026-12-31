import { useRef } from 'react'
import { sessionHas } from '@orbital/shared/providers'
import { api } from '../../lib/api'
import { reportError } from '../../lib/errors'
import { matchModel, modelChipLabel, modelSwitchCost, sessionModelLabel } from '../../lib/models'
import { effortFor, providerModel, sessionCatalog } from '../../lib/providers'
import { isReadOnly, type ApiSession, type OrbitalModel } from '../../lib/types'
import { useClaudeDirModels } from '../../lib/useClaudeDirModels'
import { patchSession } from '../../store/patchSession'
import { useSessionProvider } from '../../store/useProviders'
import { EffortLevels } from '../../ui/EffortLevels'
import { Choice, Fact, Hairline, SheetHead } from './parts'

/** What the Model row and its page both read: the session's own account's catalog, or its provider's list. */
function useSessionModel(session: ApiSession) {
  const provider = useSessionProvider(session)
  const models = sessionCatalog(session, provider, useClaudeDirModels(session.claudeDirId))
  const current = matchModel(session, models)
  const own = providerModel(provider, current?.value)
  return { provider, models, current, own, effort: effortFor(own, session.effort) }
}

/**
 * The Model row (docs/superpowers/specs/2026-10-09-switch-model-and-mode-from-the-phone-design.md).
 * A session the terminal owns, a Mac asleep and an empty catalog keep the
 * name and lose the way to change it.
 */
export function ModelFact({ session, offline, onOpen }: { session: ApiSession; offline: boolean; onOpen: () => void }) {
  const { models, effort } = useSessionModel(session)
  if (!session.model && !session.resolvedModel && models.length === 0) return null
  const switchable = !offline && !isReadOnly(session) && models.length > 0 && sessionHas(session, 'setModel')
  return (
    <Fact name="Model" sub={effort === null ? undefined : `${effort} effort`} onPress={switchable ? onOpen : undefined}>
      {sessionModelLabel(session, models)}
    </Fact>
  )
}

/**
 * Model and effort (canvas 89d). A pick asks first, as on the Mac
 * (docs/decisions/a-model-switch-always-asks.md), and applies from the next
 * turn; an effort loses no cache and applies without, the page staying open.
 */
export function ModelPage({
  session, pending, onPending, onBack, onClose,
}: {
  session: ApiSession
  /** The model a pick is waiting on the confirm for; the sheet's, so its back button can undo it. */
  pending: OrbitalModel | null
  onPending: (model: OrbitalModel | null) => void
  onBack: () => void
  onClose: () => void
}) {
  const { provider, models, current, own, effort } = useSessionModel(session)
  /** Which switch is the last one: an earlier one failing late must not undo a later one. */
  const latest = useRef(0)

  // The desktop switcher's `apply`: the store first, the old model back if the switch fails.
  // `level` only for a model that has levels.
  const apply = (model: string, level: string | null) => {
    const mine = ++latest.current
    const before = { model: session.model, effort: session.effort }
    patchSession(session.id, { model, effort: level })
    api.setSessionModel(session.id, model, level ?? undefined).catch((err) => {
      if (mine === latest.current) patchSession(session.id, before)
      reportError(err, 'Failed to switch model')
    })
  }

  if (pending) {
    const name = modelChipLabel(pending)
    return (
      <>
        <SheetHead title={`Switch to ${name}?`} onBack={() => onPending(null)} onClose={onClose} />
        <div className="min-h-0 overflow-y-auto">
          <p className="px-[18px] pb-3.5 fs-14 leading-[1.55] text-pretty text-ink-600/88">
            {modelSwitchCost(name, session.contextUsedTokens)}
          </p>
          <div className="flex gap-2.5 px-[18px] pb-1.5">
            <button
              type="button"
              onClick={() => onPending(null)}
              className="min-h-13 flex-1 rounded-[15px] border border-line/24 text-center fs-15 font-semibold"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                apply(pending.value, effortFor(providerModel(provider, pending.value), session.effort))
                onBack()
              }}
              className="min-h-13 flex-[1.6] rounded-[15px] bg-accent text-center fs-15 font-bold text-space-deep"
            >
              Switch model
            </button>
          </div>
        </div>
      </>
    )
  }

  return (
    <>
      <SheetHead title={own && effort !== null ? 'Model and effort' : 'Model'} onBack={onBack} onClose={onClose} />
      <div data-sheet-scroll className="min-h-0 overflow-y-auto overscroll-contain">
        {own && effort !== null && (
          <>
            <div className="flex flex-col gap-2 px-[18px] pb-2 pt-1">
              <span className="fs-13 text-ink-900/85">Effort · applies at once</span>
              <EffortLevels
                efforts={own.efforts}
                value={effort}
                onChange={(level) => {
                  if (level !== effort) apply(own.id, level)
                }}
                touch
              />
            </div>
            <Hairline />
          </>
        )}
        <div role="radiogroup" aria-label="Model">
          {models.map((model) => {
            const on = model.value === current?.value
            return (
              <Choice
                key={model.value}
                label={modelChipLabel(model)}
                sub={model.blurb}
                on={on}
                onPress={() => (on ? onBack() : onPending(model))}
              />
            )
          })}
        </div>
      </div>
    </>
  )
}
