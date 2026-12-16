import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useOrbital } from '../store/store'
import { api } from './api'
import {
  EMPTY_CATALOG,
  catalogDevices,
  catalogModels,
  catalogProfiles,
  catalogSessions,
  catalogTags,
  knownOrbitalOf,
  type CatalogDevice,
  type OrbitalCatalog,
} from './orbitalCatalog'
import type { KnownOrbital } from './orbitalMentions'
import { ThisDevice } from './platform'
import type { ApiSession, ClaudeDirName, CompletionKey, OrbitalModel, Tag } from './types'

/**
 * The stores' data for the `#` list and for telling a mention that resolves
 * (spec 2026-12-16-orbital-mentions-in-the-composer-design § The list,
 * § Phone). Sessions and tags come from the shared store on both the
 * desktop and the phone; the devices from a roster each side reads its own
 * way (`OrbitalRosterContext`); profiles and models are asked of the device
 * the message will run on, and a refusal leaves that section empty, never
 * an error.
 */

/** A device that can run sessions, as the roster names it. */
export interface RosterDevice {
  id: string
  name: string
  online: boolean
  seenAt: number | null
}

/**
 * The devices that can run sessions. `self` is the device the page runs on
 * when it is one of them (the desktop), null on the phone, which runs none.
 */
export interface OrbitalRoster {
  self: { id: string | null; name: string } | null
  others: RosterDevice[]
}

/**
 * The desktop's roster: the group's members from `GET /api/remote` without
 * the phones (`capabilitiesOf`: a phone runs no session). Outside a group
 * the list is this device alone.
 */
export function useDesktopRoster(): OrbitalRoster {
  const remote = useOrbital(
    useShallow((s) => ({ members: s.remote?.group?.members, macId: s.remote?.macId ?? null, macName: s.remote?.macName ?? null })),
  )
  return useMemo(() => {
    const members = remote.members ?? []
    const self = members.find((m) => m.self)
    return {
      self: { id: self?.id ?? remote.macId, name: self?.name || remote.macName || ThisDevice() },
      others: members
        .filter((m) => !m.self && m.kind !== 'phone')
        .map((m) => ({ id: m.id, name: m.name, online: m.state === 'online', seenAt: m.seenAt })),
    }
  }, [remote])
}

/**
 * The hook that reads the roster. The phone provides its own at its root
 * (`mobile/MobileApp`), so the desktop bundle never reaches into the phone's
 * state. A hook in a context: whoever provides one provides it for the
 * app's whole life, so the order of hooks never changes.
 */
export const OrbitalRosterContext = createContext<() => OrbitalRoster>(useDesktopRoster)

const NO_SESSIONS: Record<string, ApiSession> = {}
const NO_TAGS: Tag[] = []

/** Profiles and models of the device the message runs on; empty until read, and when refused. */
interface Asked {
  key: string
  dirs: ClaudeDirName[]
  defaultDir: number | null
  defaultModel: string | null
  models: OrbitalModel[]
}

export interface OrbitalCatalogResult {
  catalog: OrbitalCatalog
  known: KnownOrbital
}

/**
 * The catalog for a composer, and what its mentions resolve against.
 * `wanted`: whether anything needs profiles and models now — a `#` in the
 * text or the list open — so a composer nobody types `#` into asks nothing.
 */
export function useOrbitalCatalog(key: CompletionKey, wanted: boolean): OrbitalCatalogResult {
  const useRoster = useContext(OrbitalRosterContext)
  const roster = useRoster()
  // Read only while wanted: a composer with no `#` in it does not follow
  // every session update.
  const sessions = useOrbital((s) => (wanted ? s.sessions : NO_SESSIONS))
  const tags = useOrbital((s) => (wanted ? s.tags : NO_TAGS))
  const sessionId = 'session' in key ? key.session : null
  // Primitives only: the composer's own session changes on every turn.
  const sessionMachine = useOrbital((s) => (sessionId ? (s.sessions[sessionId]?.machine?.id ?? null) : null))
  const sessionDir = useOrbital((s) => (sessionId ? (s.sessions[sessionId]?.claudeDirId ?? null) : null))
  const currentModel = useOrbital((s) => {
    const session = sessionId ? s.sessions[sessionId] : undefined
    return session ? (session.model ?? session.resolvedModel ?? null) : null
  })
  /** The device the message will run on: a member's id, or null for the device the page runs on. */
  const home = sessionId ? sessionMachine : 'machine' in key ? (key.machine ?? null) : null
  /** The profile whose catalog the Models section lists: the session's, or the one chosen in New session. */
  const claudeDir = sessionId ? (sessionDir ?? undefined) : 'claudeDir' in key ? key.claudeDir : undefined

  // Profiles and models depend on the device and the profile, not on the folder.
  const askKey = `${home ?? ''}|${claudeDir ?? ''}`
  const [asked, setAsked] = useState<Asked | null>(null)
  useEffect(() => {
    if (!wanted || asked?.key === askKey) return
    let cancelled = false
    const machine = home ?? undefined
    // Each read on its own: a phone without the capability for one still gets the other.
    void Promise.all([
      api.sessionDefaults(machine).catch(() => null),
      api.listModels(claudeDir, machine).catch(() => null),
    ]).then(([defaults, models]) => {
      if (cancelled) return
      setAsked({
        key: askKey,
        dirs: defaults?.claudeDirs ?? [],
        defaultDir: defaults?.defaultClaudeDir ?? null,
        defaultModel: defaults?.model ?? null,
        models: models?.models ?? [],
      })
    })
    return () => {
      cancelled = true
    }
    // `home` and `claudeDir` are in `askKey`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, askKey])

  const catalog = useMemo<OrbitalCatalog>(() => {
    const all = Object.values(sessions)
    const self = roster.self ?? { id: null, name: ThisDevice() }
    const devices: CatalogDevice[] = [
      ...(roster.self ? [{ id: roster.self.id, name: roster.self.name, here: home === null, online: true, seenAt: null }] : []),
      ...roster.others.map((d) => ({ ...d, here: d.id === home })),
    ]
    const fresh = asked?.key === askKey ? asked : null
    return {
      ...EMPTY_CATALOG,
      sessions: catalogSessions({ sessions: all, exclude: sessionId, home, self }),
      tags: catalogTags(tags, all),
      devices: catalogDevices(devices),
      profiles: fresh ? catalogProfiles(fresh.dirs, fresh.defaultDir) : [],
      models: fresh ? catalogModels(fresh.models, currentModel ?? fresh.defaultModel) : [],
      sessionIds: Object.keys(sessions),
    }
  }, [sessions, tags, roster, home, sessionId, asked, askKey, currentModel])

  // The paint is told to look again whenever `known` changes, and sessions
  // change on every turn: the sets are rebuilt only when what they hold does.
  const knownKey = [
    catalog.sessionIds.join(','),
    catalog.devices.map((d) => d.id).join(','),
    catalog.tags.map((t) => t.name).join('\u0000'),
    catalog.profiles.map((p) => p.name).join('\u0000'),
    catalog.models.map((m) => m.value).join(','),
  ].join('\u0001')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const known = useMemo(() => knownOrbitalOf(catalog), [knownKey])
  return { catalog, known }
}
