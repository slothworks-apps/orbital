import { sessionHas, type ApiProvider } from '@orbital/shared/providers'
import { useState } from 'react'
import { api } from '../../lib/api'
import { reportError } from '../../lib/errors'
import { matchModel, modelChipLabel, modelSwitchCost, sessionModelLabel } from '../../lib/models'
import { effortFor, providerModel, sessionCatalog } from '../../lib/providers'
import { isReadOnly, type ApiSession, type OrbitalModel } from '../../lib/types'
import { useClaudeDirModels } from '../../lib/useClaudeDirModels'
import { useProviderMark, useSessionProvider } from '../../store/useProviders'
import { patchSession } from '../../store/patchSession'
import { EffortLevels } from '../../ui/EffortLevels'
import { ProviderLine } from '../../ui/ProviderMark'
import { SHEET_LABEL } from '../menu/TagSheet'
import { BottomSheet, ConfirmBody, SheetPresence } from '../ui'
import type { SlotProps } from './slot'

/**
 * Header row 2, after the spacer: 9b's model chip ("Sonnet ▾", the provider
 * before it as in canvas 84g) and the sheet it opens (docs/superpowers/specs/2026-10-09-switch-model-and-mode-from-the-phone-design.md).
 * A pick asks first, as on the Mac (docs/decisions/a-model-switch-always-asks.md),
 * and applies from the next turn; an effort loses no cache and applies without. A session the terminal owns, a Mac asleep
 * and an empty catalog leave the plain label, without its caret.
 */
export function ModelSwitch({ session, offline }: SlotProps) {
  const [open, setOpen] = useState(false)
  const provider = useSessionProvider(session)
  const mark = useProviderMark(session)
  // What the switch offers is the session's own account's catalog, as on the Mac, or its provider's list.
  const models = sessionCatalog(session, provider, useClaudeDirModels(session.claudeDirId))
  if (!session.model && !session.resolvedModel && models.length === 0) return null
  const label = sessionModelLabel(session, models)
  const switchable = !offline && !isReadOnly(session) && models.length > 0 && sessionHas(session, 'setModel')

  const chip = (
    <span className="flex h-7 min-w-0 items-center gap-1.5 rounded-[6px] border border-line/20 px-[9px] font-mono fs-11 text-ink-100">
      <ProviderLine name={mark}>{label}</ProviderLine>
      {switchable && <span aria-hidden className="fs-8 text-ink-900/60">▾</span>}
    </span>
  )
  if (!switchable) return <span className="mx-1.5 flex min-w-0">{chip}</span>

  return (
    <>
      {/* 9b: a 44 px tall target around the 28 px chip. */}
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Change model (currently ${label})`}
        onClick={() => setOpen(true)}
        className="flex h-11 min-w-0 items-center px-1.5"
      >
        {chip}
      </button>
      <SheetPresence>
        {open && <ModelSheet session={session} models={models} provider={provider} onClose={() => setOpen(false)} />}
      </SheetPresence>
    </>
  )
}

function ModelSheet({
  session,
  models,
  provider,
  onClose,
}: {
  session: ApiSession
  models: OrbitalModel[]
  /** The session's provider, whose models may have effort levels; absent until read. */
  provider: ApiProvider | undefined
  onClose: () => void
}) {
  /** The model a pick is waiting on the confirm for. */
  const [pending, setPending] = useState<OrbitalModel | null>(null)
  const current = matchModel(session, models)
  const own = providerModel(provider, current?.value)
  const effort = effortFor(own, session.effort)

  const choose = (model: OrbitalModel) => {
    if (model.value === current?.value) onClose()
    else setPending(model)
  }

  // The desktop switcher's `apply`: the store first, the old model back if the switch fails.
  // `level` only for a model that has levels.
  const apply = (model: string, level: string | null) => {
    onClose()
    patchSession(session.id, { model, effort: level })
    api.setSessionModel(session.id, model, level ?? undefined).catch((err) => {
      patchSession(session.id, { model: session.model, effort: session.effort })
      reportError(err, 'Failed to switch model')
    })
  }

  return (
    <BottomSheet label={pending ? `Switch to ${modelChipLabel(pending)}?` : 'Model'} onDismiss={onClose}>
      {pending ? (
        <ConfirmBody
          eyebrow="MODEL SWITCH"
          title={`Switch to ${modelChipLabel(pending)}?`}
          body={modelSwitchCost(modelChipLabel(pending), session.contextUsedTokens)}
          confirmLabel="Switch"
          onConfirm={() => apply(pending.value, effortFor(providerModel(provider, pending.value), session.effort))}
          onCancel={() => setPending(null)}
        />
      ) : (
        <>
          <div className={SHEET_LABEL}>MODEL · APPLIES FROM NEXT TURN</div>
          {/* The SDK's catalog runs long; on a short screen the list scrolls under the label. */}
          <div role="listbox" aria-label="Model" className="max-h-[60dvh] overflow-y-auto overscroll-contain">
            {models.map((model) => {
              const selected = model.value === current?.value
              return (
                // The ⋯ sheet's row (canvas 10i), two lines tall for the blurb; the current one tinted and ticked as in CHANGE TAG.
                <button
                  key={model.value}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => choose(model)}
                  className={[
                    'flex min-h-13 w-full items-center gap-3 rounded-[10px] px-2.5 py-2 text-left',
                    selected ? 'bg-line/9' : '',
                  ].join(' ')}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-mono fs-13 text-ink-100">{modelChipLabel(model)}</span>
                    <span className="mt-0.5 block fs-12 leading-[1.35] text-ink-900/70">{model.blurb}</span>
                  </span>
                  <span aria-hidden className={['text-accent', selected ? 'opacity-100' : 'opacity-0'].join(' ')}>
                    ✓
                  </span>
                </button>
              )
            })}
          </div>
          {own && effort !== null && (
            <div className="mt-1.5 border-t border-line/10 pt-2.5">
              <div className={SHEET_LABEL}>EFFORT</div>
              <div className="px-2">
                <EffortLevels
                  efforts={own.efforts}
                  value={effort}
                  onChange={(level) => (level === effort ? onClose() : apply(own.id, level))}
                  touch
                />
              </div>
            </div>
          )}
          <div className="mx-2.5 mt-1.5 border-t border-line/10 pt-2.5 font-mono fs-10.5 leading-[1.6] text-ink-900/60">
            Context is kept. A divider marks the switch in the transcript.
          </div>
          <div className="h-4" />
        </>
      )}
    </BottomSheet>
  )
}
