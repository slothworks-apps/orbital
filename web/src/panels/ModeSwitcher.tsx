import { useEffect, useRef, useState } from 'react'
import { useOrbital } from '../store/store'
import { api } from '../lib/api'
import { reportError } from '../lib/errors'
import { modeSentence, modeShapeOf, providerModes } from '../lib/providers'
import { useSessionProvider } from '../store/useProviders'
import { ModeMark } from '../ui/ModeMark'
import { ModeReadout } from '../ui/ModeReadout'
import { Tooltip } from '../ui/Tooltip'
import { EscapeBoundary, useEscapeLayer } from '../ui/escapeLayer'
import type { ApiSession } from '../lib/types'

/**
 * The detail header's permission-mode readout, made pickable: the same 24×22
 * box (canvas 2d, 2e) opens a listbox of the modes the session's provider has,
 * each with the mark of its family (canvas 84c).
 *
 * Unlike a model switch there is nothing to confirm — no cache is lost and
 * nothing is re-read — so a pick applies at once; the CLI consults the mode
 * on its next tool call, mid-turn included. A session the terminal owns gets
 * the plain readout: Orbital cannot reach its process
 * (docs/decisions/a-permission-mode-switch-applies-at-once.md).
 *
 * Not on the canvas; the popover borrows `ModelSwitcher`'s shell so the two
 * header dropdowns read as a pair.
 */
export function ModeSwitcher({ session, disabled }: { session: ApiSession; disabled: boolean }) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popupRef = useRef<HTMLDivElement | null>(null)
  const current = session.permissionMode
  const modes = providerModes(session.provider, useSessionProvider(session))?.list ?? []
  const info = modes.find((m) => m.id === current)

  useEscapeLayer(open, () => setOpen(false))

  // Same reason as `ModelSwitcher`: the popover describes the session that
  // was selected when it opened.
  useEffect(() => setOpen(false), [session.id])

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

  if (!current || !info) return null
  if (disabled) return <ModeReadout mode={current} modes={modes} />

  function choose(mode: string) {
    setOpen(false)
    if (mode === current) return
    const previous = current
    const patch = (value: string | null) =>
      useOrbital.setState((state) => {
        const row = state.sessions[session.id]
        if (!row) return state
        return { sessions: { ...state.sessions, [session.id]: { ...row, permissionMode: value } } }
      })
    patch(mode)
    api.setSessionPermissionMode(session.id, mode).catch((err) => {
      patch(previous)
      reportError(err, 'Failed to switch permission mode')
    })
  }

  // The sandbox family's names are words, not code (canvas 84c).
  const named = modeShapeOf(modes) === 'square'

  return (
    <span className="relative inline-flex">
      <Tooltip title={info.name} description={modeSentence(info)} align="right" suppressed={open}>
        <button
          ref={triggerRef}
          type="button"
          data-mode={current}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label={`Change permission mode (currently ${info.name})`}
          onClick={() => setOpen((v) => !v)}
          className={[
            'flex h-[22px] w-6 items-center justify-center rounded-[5px] border',
            'bg-space/50 transition-colors outline-none',
            open ? 'border-accent/55' : 'border-line/20',
            'hover:border-accent/55 focus-visible:border-accent/55',
          ].join(' ')}
        >
          <ModeMark mode={info} modes={modes} size="header" />
        </button>
      </Tooltip>
      {open && (
        <EscapeBoundary>
          <div
            ref={popupRef}
            className="orbital-no-drag orbital-popover-in absolute right-0 top-[calc(100%+6px)] z-20 w-[300px] rounded-[10px] border border-line/22 bg-gradient-to-b from-raised/98 to-panel/98 shadow-[0_20px_50px_color-mix(in_oklab,_var(--color-shadow)_60%,_transparent),inset_0_1px_0_color-mix(in_oklab,_var(--color-highlight)_6%,_transparent)]"
          >
            <div className="px-3 pb-1.5 pt-2.5 font-mono fs-9.5 tracking-[0.18em] text-ink-900/60">
              {named ? 'PERMISSIONS' : 'PERMISSION MODE'} · APPLIES NOW
            </div>
            <div role="listbox" aria-label="Permission mode" className="flex flex-col px-1.5 pb-1.5">
              {modes.map((mode) => {
                const selected = mode.id === current
                return (
                  <button
                    key={mode.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    aria-label={mode.name}
                    onClick={() => choose(mode.id)}
                    className={[
                      'grid grid-cols-[1fr_auto] items-center gap-2 rounded-[7px] border px-2 py-[9px] text-left',
                      selected ? 'border-accent/35 bg-accent/10' : 'border-transparent hover:bg-ink-50/5',
                    ].join(' ')}
                  >
                    <span className="min-w-0">
                      <span className="flex items-center gap-2">
                        <ModeMark mode={mode} modes={modes} size="card" />
                        <span
                          className={[
                            'truncate text-ink-100',
                            named ? 'fs-12.5 font-semibold' : 'font-mono fs-12 leading-(--text-xs--line-height)',
                          ].join(' ')}
                        >
                          {mode.name}
                        </span>
                      </span>
                      <span className={`mt-0.5 block fs-11 text-ink-900/70 ${named ? 'pl-5' : 'pl-[15px]'}`}>
                        {modeSentence(mode)}
                      </span>
                    </span>
                    {selected && (
                      <span className="font-mono fs-9.5 tracking-[0.1em] text-accent">CURRENT</span>
                    )}
                  </button>
                )
              })}
            </div>
          </div>
        </EscapeBoundary>
      )}
    </span>
  )
}
