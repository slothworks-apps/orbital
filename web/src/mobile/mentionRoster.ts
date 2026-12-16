import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { OrbitalRoster } from '../lib/useOrbitalCatalog'
import { deviceAsleep } from './deviceList'
import { useMobile } from './state'

/**
 * The `#` list's devices on the phone (spec 2026-12-16-orbital-mentions-in-
 * the-composer-design § Phone): every device whose sessions the phone shows
 * that is not a phone, asleep or awake as the session list reads it. The
 * phone runs no session, so it has no `self`: the device the message runs
 * on is the one its session lives on, and that one is written `(this
 * device)`. Provided at the app's root through `OrbitalRosterContext`.
 */
export function usePhoneRoster(): OrbitalRoster {
  const state = useMobile(useShallow((s) => ({ link: s.link, rechecking: s.rechecking, devices: s.devices })))
  return useMemo(
    () => ({
      self: null,
      others: state.devices
        .filter((d) => d.kind !== 'phone')
        .map((d) => ({ id: d.id, name: d.name, online: !deviceAsleep(state, d.id), seenAt: d.asOf })),
    }),
    [state],
  )
}
