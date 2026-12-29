import { sessionHas, type ApiProvider } from '@orbital/shared/providers'
import { useEffect, useRef, useState } from 'react'
import { useOrbital } from '../store/store'
import { api } from '../lib/api'
import { reportError } from '../lib/errors'
import { useCommand } from '../lib/commands'
import { command, matches, shortcutLabel } from '../lib/keymap'
import { matchModel, modelChipLabel, modelSwitchCost, sessionModelLabel } from '../lib/models'
import { effortFor, providerModel } from '../lib/providers'
import { Badge } from '../ui/Badge'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { EffortLevels } from '../ui/EffortLevels'
import { EscapeBoundary, useEscapeLayer } from '../ui/escapeLayer'
import type { ApiSession, OrbitalModel } from '../lib/types'

/** Same wording `ui/ModelCards.tsx` uses for its empty state — one sentence, one source of truth. */
const EMPTY_CATALOG_REASON = 'The model list could not be read from Claude Code.'

export interface ModelSwitcherProps {
  session: ApiSession
  models: OrbitalModel[]
  /** The session's provider, whose models may have effort levels; absent until read. */
  provider?: ApiProvider
  /** Its name before the model (`useProviderMark`); null while no session needs one. */
  providerMark?: string | null
  /** The `value` of the default, marked `DEFAULT` in the list. */
  defaultValue: string | null
  /** When set, the badge is inert and carries this as its tooltip. */
  disabledReason?: string
  /** The panel holding it is mounted but not on screen: the key does not open it. */
  hidden?: boolean
}

/**
 * The model chip in the detail header (canvas 4a) and the listbox it opens.
 *
 * Switching takes effect from the next turn — the SDK's `setModel` changes
 * what serves the conversation, not the conversation itself, which is why the
 * footer can promise the context is kept. The transcript's divider is not
 * written here: `Transcript` derives it from the messages themselves, so it
 * survives a reload and also shows switches Orbital never performed.
 */
export function ModelSwitcher({
  session,
  models,
  provider,
  providerMark = null,
  defaultValue,
  disabledReason,
  hidden = false,
}: ModelSwitcherProps) {
  const [open, setOpen] = useState(false)
  /** The model a pick is waiting on the confirm for — see `SwitchDialog`. */
  const [pending, setPending] = useState<OrbitalModel | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popupRef = useRef<HTMLDivElement | null>(null)
  const current = matchModel(session, models)
  const label = sessionModelLabel(session, models)
  const own = providerModel(provider, current?.value)
  const effort = effortFor(own, session.effort)

  useEscapeLayer(open, () => setOpen(false))

  // A long list scrolls: it opens on the model in use.
  useEffect(() => {
    if (open) popupRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [open])

  // The popover cannot survive a selection change: `label` and `current`
  // above are computed from `session`, so leaving it open across a switch
  // would describe the session that used to be selected.
  useEffect(() => {
    setOpen(false)
    setPending(null)
  }, [session.id])

  // `pointerdown`, not `click` — matches `ui/Select.tsx`'s own dismissal:
  // closing on click would land after the next control had already been
  // pressed, so the dismissal would fight it.
  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent | MouseEvent) => {
      const target = e.target
      if (!(target instanceof Node)) return
      if (triggerRef.current?.contains(target) || popupRef.current?.contains(target)) return
      setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [open])

  // An empty catalog (a probe that has never succeeded) has nothing to offer
  // a switch to — same treatment as a terminal-live session: an inert chip
  // with the reason as its tooltip, rather than a popover that opens onto
  // just a kicker and a footer.
  const emptyReason = provider?.models ? `${provider.name} gave no list of models.` : EMPTY_CATALOG_REASON
  const inertReason = disabledReason ?? (models.length === 0 ? emptyReason : undefined)
  // A provider that cannot switch leaves the same chip, with nothing to say.
  const inert = inertReason !== undefined || !sessionHas(session, 'setModel')

  // Registered here rather than by the panel, so the key is live exactly
  // while a switcher that can open is on screen — never for the inert badge
  // below, and never for the session the panel is still drawing as it slides
  // away. Focus goes to the trigger so the popover's own keyboard (and
  // Escape back to the trigger) works the way it does after a click.
  const onScreen = useOrbital((s) => s.ui.selectedId === session.id)
  // The divider is read off the answers' model, which not every provider writes down.
  const unmarked = useOrbital((s) => {
    if (!open) return false
    const answers = (s.transcripts[session.id] ?? []).filter((message) => message.role === 'assistant')
    return answers.length > 0 && !answers.some((message) => message.model)
  })
  useCommand(
    'session.model',
    () => {
      triggerRef.current?.focus()
      setOpen(true)
    },
    !inert && onScreen && !hidden
  )

  if (inert) {
    return (
      <span title={inertReason} data-model-badge>
        <Badge variant="model" provider={providerMark} value={label} />
      </span>
    )
  }

  function choose(model: OrbitalModel) {
    setOpen(false)
    if (model.value === session.model) return
    setPending(model)
  }

  /** `level` only for a model that has levels. */
  function apply(value: string, level: string | null) {
    setPending(null)
    const patch = (row: Partial<Pick<ApiSession, 'model' | 'effort'>>) =>
      useOrbital.setState((state) => {
        const held = state.sessions[session.id]
        if (!held) return state
        return { sessions: { ...state.sessions, [session.id]: { ...held, ...row } } }
      })
    patch({ model: value, effort: level })
    api.setSessionModel(session.id, value, level ?? undefined).catch((err) => {
      patch({ model: session.model, effort: session.effort })
      reportError(err, 'Failed to switch model')
    })
  }

  return (
    // `inline-flex`, not a bare `<span>`: this is the popover's containing
    // block, and `web/CLAUDE.md` warns that an inline box's geometry is not
    // its own.
    <span className="relative inline-flex">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Change model (currently ${label})`}
        title={`Change model (from next turn) · ${shortcutLabel('session.model')}`}
        onClick={() => setOpen((v) => !v)}
        className="rounded-[5px] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
      >
        <Badge variant="model" interactive provider={providerMark} value={label} />
      </button>
      {open && (
        <EscapeBoundary>
          {/* Canvas 4a: 300px/10px-radius popover, the same glass gradient +
              inset top highlight `ui/Select.tsx`'s listbox uses. */}
          <div
            ref={popupRef}
            className="orbital-no-drag orbital-popover-in absolute right-0 top-[calc(100%+6px)] z-20 w-[300px] rounded-[10px] border border-line/22 bg-gradient-to-b from-raised/98 to-panel/98 shadow-[0_20px_50px_color-mix(in_oklab,_var(--color-shadow)_60%,_transparent),inset_0_1px_0_color-mix(in_oklab,_var(--color-highlight)_6%,_transparent)]"
          >
            <div className="px-3 pb-1.5 pt-2.5 font-mono fs-9.5 tracking-[0.18em] text-ink-900/60">
              MODEL · APPLIES FROM NEXT TURN
            </div>
            <div role="listbox" aria-label="Model" className="flex max-h-[50vh] flex-col overflow-y-auto overscroll-contain px-1.5 pb-1.5">
              {models.map((model) => {
                const selected = model.value === current?.value
                return (
                  <button
                    key={model.value}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    aria-label={model.shortVersion}
                    onClick={() => choose(model)}
                    className={[
                      'grid shrink-0 grid-cols-[1fr_auto] items-center gap-2 rounded-[7px] border px-2 py-[9px] text-left',
                      selected ? 'border-accent/35 bg-accent/10' : 'border-transparent hover:bg-ink-50/5',
                    ].join(' ')}
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-mono fs-12 leading-(--text-xs--line-height) text-ink-100">{modelChipLabel(model)}</span>
                      <span className="mt-0.5 block fs-11 text-ink-900/70">{model.blurb}</span>
                    </span>
                    {selected ? (
                      <span className="font-mono fs-9.5 tracking-[0.1em] text-accent">CURRENT</span>
                    ) : model.value === defaultValue ? (
                      <span className="font-mono fs-9.5 tracking-[0.1em] text-ink-900/50">DEFAULT</span>
                    ) : null}
                  </button>
                )
              })}
            </div>
            {own && effort !== null && (
              // No prompt cache is lost with it, so it applies without the confirm a model asks for.
              <div className="flex flex-col gap-1.5 border-t border-line/10 px-3 pb-3 pt-2.5">
                <span className="font-mono fs-9.5 tracking-[0.18em] text-ink-900/60">EFFORT</span>
                <EffortLevels
                  efforts={own.efforts}
                  value={effort}
                  onChange={(level) => {
                    if (level !== effort) apply(own.id, level)
                  }}
                />
              </div>
            )}
            <div className="border-t border-line/10 px-3 pb-2.5 pt-2 font-mono fs-10 leading-[1.6] text-ink-900/60 [text-wrap:pretty]">
              Context is kept.{unmarked ? null : ' A divider marks the switch in the transcript.'}
            </div>
          </div>
        </EscapeBoundary>
      )}
      <SwitchDialog
        to={pending}
        contextTokens={session.contextUsedTokens ?? null}
        onCancel={() => setPending(null)}
        onConfirm={() =>
          pending && apply(pending.value, effortFor(providerModel(provider, pending.value), session.effort))
        }
      />
    </span>
  )
}

/**
 * Asks before every switch, whatever state the cache is in.
 *
 * A model's prompt cache is its own: the next turn on another model reads the
 * whole conversation again at the full input rate, where the same turn on the
 * current model would have read most of it cheaply from the cache. The CLI
 * warns only while the cache is still warm (it tracks `prompt_cache_warm` and
 * an estimated re-cache cost); Orbital asks every time, because a dialog that
 * appears on one switch and not on the next reads as random (owner's call,
 * 2026-09-28). Built like `CompactDialog` — same shell, same ⏎ confirm. Not
 * on the canvas; its fidelity is checked by hand.
 */
function SwitchDialog({
  to,
  contextTokens,
  onCancel,
  onConfirm,
}: {
  to: OrbitalModel | null
  contextTokens: number | null
  onCancel: () => void
  onConfirm: () => void
}) {
  const open = to !== null

  useEffect(() => {
    if (!open) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!matches(command('dialogs.confirm').chords[0], e)) return
      e.preventDefault()
      onConfirm()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [open, onConfirm])

  const name = to ? modelChipLabel(to) : ''
  return (
    <Dialog
      open={open}
      title={`Switch to ${name}?`}
      eyebrow="MODEL SWITCH"
      size="sm"
      onClose={onCancel}
      footerCaption="esc cancel · ⏎ switch"
      footer={
        <>
          <Button variant="ghost" size="lg" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="primary" size="lg" onClick={onConfirm}>
            Switch
          </Button>
        </>
      }
    >
      <p className="fs-13 leading-[1.55] text-ink-600/85 [text-wrap:pretty]">
        {modelSwitchCost(name, contextTokens)}
      </p>
    </Dialog>
  )
}
