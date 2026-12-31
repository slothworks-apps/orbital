import { sessionHas } from '@orbital/shared/providers'
import { matchModel, modelChipLabel, modelSwitchCost, sessionModelLabel } from '../../lib/models'
import { effortFor, providerModel, sessionCatalog } from '../../lib/providers'
import { isReadOnly, type ApiSession, type OrbitalModel } from '../../lib/types'
import { useClaudeDirModels } from '../../lib/useClaudeDirModels'
import { useSessionProvider } from '../../store/useProviders'
import { EffortLevels } from '../../ui/EffortLevels'
import { PrimaryButton, SecondaryButton } from '../ui'
import { switchModel } from './modelSwitch'
import { Choice, Fact, Hairline, SheetHead } from './parts'

/** What the Model row and its page both read: the session's own account's catalog, or its provider's list. */
function useSessionModel(session: ApiSession) {
  const provider = useSessionProvider(session)
  const models = sessionCatalog(session, provider, useClaudeDirModels(session.claudeDirId))
  const current = matchModel(session, models)
  const own = providerModel(provider, current?.value)
  return { provider, models, current, own, effort: effortFor(own, session.effort) }
}

/** Whether the model can be changed from here now; the page closes once it cannot. */
export function useModelSwitchable(session: ApiSession, offline: boolean): boolean {
  const { models } = useSessionModel(session)
  return !offline && !isReadOnly(session) && models.length > 0 && sessionHas(session, 'setModel')
}

/**
 * The Model row (docs/superpowers/specs/2026-10-09-switch-model-and-mode-from-the-phone-design.md).
 * A session the terminal owns, a Mac asleep and an empty catalog keep the
 * name and lose the way to change it.
 */
export function ModelFact({ session, offline, onOpen }: { session: ApiSession; offline: boolean; onOpen: () => void }) {
  const { models, effort } = useSessionModel(session)
  const switchable = useModelSwitchable(session, offline)
  if (!session.model && !session.resolvedModel && models.length === 0) return null
  // Only an effort the session was given: without one the provider's own configuration decides, which the phone cannot see.
  return (
    <Fact name="Model" sub={session.effort && effort ? `${effort} effort` : undefined} onPress={switchable ? onOpen : undefined}>
      {sessionModelLabel(session, models)}
    </Fact>
  )
}

/**
 * Model and effort (canvas 89d). A pick asks first, as on the Mac
 * (docs/decisions/a-model-switch-always-asks.md), and applies from the next
 * turn; an effort loses no cache and is taken without asking, the page staying open.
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
            <div className="flex-1">
              <SecondaryButton variant="sheet" onClick={() => onPending(null)}>Cancel</SecondaryButton>
            </div>
            <div className="flex-[1.6]">
              <PrimaryButton
                variant="plain"
                onClick={() => {
                  void switchModel(session, pending.value, effortFor(providerModel(provider, pending.value), session.effort))
                  onPending(null)
                  onBack()
                }}
              >
                Switch model
              </PrimaryButton>
            </div>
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
              <span className="fs-13 text-ink-900/85">Effort · from the next turn</span>
              <EffortLevels
                efforts={own.efforts}
                value={effort}
                onChange={(level) => {
                  if (level !== effort) void switchModel(session, own.id, level)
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
