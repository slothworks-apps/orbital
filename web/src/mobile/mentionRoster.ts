import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { CompletionKey } from '../lib/types'
import type { OrbitalRoster } from '../lib/useOrbitalCatalog'
import { deviceAsleep, phoneDeviceOptions } from './deviceList'
import { useMobile } from './state'
import { defaultSupports, deviceSupports, sessionSupports } from './version'

/**
 * The `#` list's devices on the phone (spec 2026-12-16-orbital-mentions-in-
 * the-composer-design § Phone): the devices New session's DEVICE field
 * offers (`phoneDeviceOptions`), so the list names the same ones — every
 * device the phone is paired to, and every other member that could host a
 * session. The phone runs no session, so it has no `self`: the device the
 * message runs on is the one its session lives on, and that one is written
 * `(this device)`. Provided at the app's root through `OrbitalRosterContext`.
 */
export function usePhoneRoster(): OrbitalRoster {
  const state = useMobile(
    useShallow((s) => ({ link: s.link, rechecking: s.rechecking, devices: s.devices, members: s.members })),
  )
  return useMemo(() => {
    const sources = new Map(state.devices.map((d) => [d.id, d]))
    const members = new Map(state.members.map((m) => [m.id, m]))
    return {
      self: null,
      others: phoneDeviceOptions(state, state.members, Date.now()).map((o) => {
        const source = sources.get(o.id)
        if (source) return { id: o.id, name: o.name, online: !deviceAsleep(state, o.id), seenAt: source.asOf }
        const member = members.get(o.id)
        return { id: o.id, name: o.name, online: member?.online ?? false, seenAt: member?.seenAt ?? null }
      }),
    }
  }, [state])
}

/**
 * Whether the Mac a composer's message runs on understands `#` mentions
 * (`MAC_FEATURES.orbitalMentions`): the session's device, or the device
 * chosen in New session, else the default member. Against an older Mac the
 * phone offers no `#` list and tints no mention.
 */
export function mentionsServedFor(key: CompletionKey): boolean {
  if ('session' in key) return sessionSupports('orbitalMentions', key.session)
  return key.machine ? deviceSupports('orbitalMentions', key.machine) : defaultSupports('orbitalMentions')
}

/** `mentionsServedFor`, re-read whenever a device's hello lands; provided at the app's root through `OrbitalMentionsServedContext`. */
export function usePhoneMentionsServed(key: CompletionKey): boolean {
  return useMobile(() => mentionsServedFor(key))
}
