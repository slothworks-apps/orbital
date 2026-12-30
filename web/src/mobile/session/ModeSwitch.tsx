import { sessionHas } from '@orbital/shared/providers'
import { useState } from 'react'
import { api } from '../../lib/api'
import { reportError } from '../../lib/errors'
import { modeShapeOf, providerModes } from '../../lib/providers'
import { isReadOnly } from '../../lib/types'
import { ModeCards } from '../../ui/ModeCards'
import { ModeMark } from '../../ui/ModeMark'
import { UnlistedMode } from '../../ui/ModeReadout'
import { useSessionProvider } from '../../store/useProviders'
import { patchSession } from '../../store/patchSession'
import { SHEET_LABEL } from '../menu/TagSheet'
import { BottomSheet, SheetPresence } from '../ui'
import type { SlotProps } from './slot'

/**
 * Header row 2, last: 9b's mode dot in its 28 px box, or the square of a
 * provider whose sandbox decides (canvas 84g), and the sheet of its modes,
 * 9d's cards, it opens (docs/superpowers/specs/2026-10-09-switch-model-and-mode-from-the-phone-design.md).
 * A pick applies at once, without asking, as on the Mac
 * (docs/decisions/a-permission-mode-switch-applies-at-once.md). A session the
 * terminal owns and a Mac asleep leave the plain dot, and a provider whose
 * modes this phone was not given leaves the mode's own word.
 */
export function ModeSwitch({ session, offline }: SlotProps) {
  const [open, setOpen] = useState(false)
  const current = session.permissionMode
  const modes = providerModes(session.provider, useSessionProvider(session))?.list
  if (!current) return null
  if (!modes) return <span className="mx-1.5 flex min-w-0 shrink-0"><UnlistedMode mode={current} touch /></span>
  const info = modes.find((m) => m.id === current)
  const label = info?.name ?? current
  const title = modeShapeOf(modes) === 'dot' ? 'Permission mode' : 'Permissions'
  const box = (
    <span className="grid h-7 w-7 place-items-center rounded-[6px] border border-line/20">
      {info && <ModeMark mode={info} modes={modes} size="header" />}
    </span>
  )
  if (offline || isReadOnly(session) || !sessionHas(session, 'setMode')) {
    return (
      <span role="img" aria-label={`Permission mode ${label}`} className="mx-2 shrink-0">
        {box}
      </span>
    )
  }

  const choose = (mode: string) => {
    setOpen(false)
    if (mode === current) return
    patchSession(session.id, { permissionMode: mode })
    api.setSessionPermissionMode(session.id, mode).catch((err) => {
      patchSession(session.id, { permissionMode: current })
      reportError(err, 'Failed to switch permission mode')
    })
  }

  return (
    <>
      {/* 9b: a 44 px square around the 28 px box. */}
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Change permission mode (currently ${label})`}
        onClick={() => setOpen(true)}
        className="grid h-11 w-11 shrink-0 place-items-center"
      >
        {box}
      </button>
      <SheetPresence>
        {open && (
          <BottomSheet label={title} onDismiss={() => setOpen(false)}>
            <div className={SHEET_LABEL}>{title.toUpperCase()} · APPLIES NOW</div>
            <div className="px-2">
              <ModeCards modes={modes} value={current} onChange={choose} touch />
            </div>
            <div className="h-4" />
          </BottomSheet>
        )}
      </SheetPresence>
    </>
  )
}
