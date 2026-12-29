import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useOrbital } from '../store/store'
import { refusalOf } from '../store/profileLogins'
import { api } from './api'
import { deviceOptions, isMemberOffline } from './devices'
import { recordError } from './errors'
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
import { providersShown } from './providers'
import type { ApiSession, ClaudeDirName, CompletionKey, OrbitalModel, Tag } from './types'

/**
 * The stores' data for the `#` list and for telling a mention that resolves
 * (spec 2026-12-16-orbital-mentions-in-the-composer-design § The list,
 * § Phone). Sessions and tags come from the shared store on both the
 * desktop and the phone; the devices from a roster each side reads its own
 * way (`OrbitalRosterContext`); profiles and models are asked of the device
 * the message will run on (`useOrbitalAsk`), and a refusal leaves that
 * section empty, never an error.
 *
 * Two readers, of different weight. `useKnownOrbital` is what the tint needs
 * — the sets of ids and names — and its answer changes only when a set does,
 * so a composer or a transcript holding a mention does not follow every
 * session update. `useOrbitalCatalog` is the whole list, sorted and worded,
 * and is wanted only while the list is open.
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
 * The desktop's roster: the devices New session's DEVICE field offers
 * (`deviceOptions`: this device first, then every member but the phones),
 * so the `#` list names the same ones. Outside a group the list is this
 * device alone.
 */
export function useDesktopRoster(): OrbitalRoster {
  const remote = useOrbital(
    useShallow((s) => ({ members: s.remote?.group?.members, macId: s.remote?.macId ?? null, macName: s.remote?.macName ?? null })),
  )
  return useMemo(() => {
    const members = remote.members ?? []
    const byId = new Map(members.map((m) => [m.id, m]))
    const [here, ...others] = deviceOptions(members, Date.now())
    const self = members.find((m) => m.self)
    return {
      self: { id: self?.id ?? remote.macId, name: here.name || remote.macName || ThisDevice() },
      others: others.map((o) => {
        const member = byId.get(o.id)
        return { id: o.id, name: o.name, online: member?.state === 'online', seenAt: member?.seenAt ?? null }
      }),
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

/** Every Mac this page talks to understands mentions: the desktop's own server is this build. */
const useMentionsServedHere = (_key: CompletionKey): boolean => true

/**
 * Whether the device a composer's message runs on understands `#`
 * mentions. The phone provides its own (`mobile/mentionRoster`): an older
 * Mac neither passes a mention's tags and profile on nor explains mentions
 * to its agent, so the phone offers no list and tints nothing for it. A
 * hook in a context, as `OrbitalRosterContext`.
 */
export const OrbitalMentionsServedContext = createContext<(key: CompletionKey) => boolean>(useMentionsServedHere)

/** Whether `#` mentions are offered and tinted for `key`'s device. */
export function useMentionsServed(key: CompletionKey): boolean {
  return useContext(OrbitalMentionsServedContext)(key)
}

const NO_SESSIONS: Record<string, ApiSession> = {}
const NO_TAGS: Tag[] = []
const NO_NAMES: readonly string[] = []

/** Where a composer's message runs, read as primitives: the composer's own session changes on every turn. */
function useOrbitalPlace(key: CompletionKey) {
  const sessionId = 'session' in key ? key.session : null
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
  return { sessionId, home, claudeDir, currentModel }
}

/** Profiles and models of the device the message runs on, as it answered. */
export interface OrbitalAsk {
  dirs: ClaudeDirName[]
  defaultDir: number | null
  defaultModel: string | null
  models: OrbitalModel[]
}

interface Asked extends OrbitalAsk {
  key: string
  /** Both reads answered or were refused; false when one failed and is to be asked again. */
  complete: boolean
}

/**
 * A read the `#` list does without: refused by the device's grants, a Mac
 * too old for the route, or a member that is offline. The section stays
 * empty and nothing is said — a phone without the capability gets no
 * section, never an error.
 */
const quietFailure = (err: unknown) => refusalOf(err) !== null || isMemberOffline(err)

/**
 * Profiles and models of the device the message runs on, asked while
 * `wanted`; null until answered. A refusal is an answer (an empty section).
 * A failure is not: it is recorded in the error log, the part already
 * answered is kept, and it is asked again the next time it is wanted —
 * `wanted` turning true again, or `again` turning true (the list opening
 * while a mention in the text already wants it).
 */
export function useOrbitalAsk(key: CompletionKey, wanted: boolean, again = false): OrbitalAsk | null {
  const { home, claudeDir } = useOrbitalPlace(key)
  // Profiles and models depend on the device and the profile, not on the folder.
  const askKey = `${home ?? ''}|${claudeDir ?? ''}`
  const [asked, setAsked] = useState<Asked | null>(null)
  useEffect(() => {
    if (!wanted || (asked?.key === askKey && asked.complete)) return
    let cancelled = false
    let failed = false
    const machine = home ?? undefined
    // Each read on its own: a phone without the capability for one still gets the other.
    const read = <T,>(request: Promise<T>, what: string): Promise<T | null | undefined> =>
      request.catch((err: unknown) => {
        if (quietFailure(err)) return null
        failed = true
        recordError(err, `Could not read the ${what} for the # list`)
        return undefined
      })
    void Promise.all([read(api.sessionDefaults(machine), 'profiles'), read(api.listModels(claudeDir, machine), 'models')]).then(
      ([defaults, models]) => {
        if (cancelled) return
        setAsked((prev) => {
          // A failed read keeps what an earlier one of the same device answered.
          const kept = prev?.key === askKey ? prev : null
          return {
            key: askKey,
            complete: !failed,
            dirs: defaults === undefined ? (kept?.dirs ?? []) : (defaults?.claudeDirs ?? []),
            defaultDir: defaults === undefined ? (kept?.defaultDir ?? null) : (defaults?.defaultClaudeDir ?? null),
            defaultModel: defaults === undefined ? (kept?.defaultModel ?? null) : (defaults?.model ?? null),
            models: models === undefined ? (kept?.models ?? []) : (models?.models ?? []),
          }
        })
      },
    )
    return () => {
      cancelled = true
    }
    // `home` and `claudeDir` are in `askKey`; `asked` is read, not followed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, askKey, again])
  return asked?.key === askKey ? asked : null
}

/**
 * What a mention resolves against, read without building the list: the
 * session ids, tag names and device ids the stores hold, and the profiles
 * and models in `ask`. Each is selected with a shallow comparison, so the
 * result is a new object only when a set changes — the paint is told to look
 * again whenever it does. Empty while not `wanted`.
 */
export function useKnownOrbital(wanted: boolean, ask: OrbitalAsk | null): KnownOrbital {
  const roster = useContext(OrbitalRosterContext)()
  const sessionIds = useOrbital(useShallow((s) => (wanted ? Object.keys(s.sessions) : NO_NAMES)))
  const tagNames = useOrbital(useShallow((s) => (wanted ? s.tags.map((t) => t.name) : NO_NAMES)))
  const deviceIds = useMemo(() => [roster.self?.id ?? null, ...roster.others.map((d) => d.id)], [roster])
  const profileNames = useMemo(() => ask?.dirs.map((d) => d.name) ?? NO_NAMES, [ask])
  const modelValues = useMemo(() => ask?.models.map((m) => m.value) ?? NO_NAMES, [ask])
  return useMemo(
    () =>
      knownOrbitalOf({
        sessionIds,
        deviceIds: wanted ? deviceIds : NO_NAMES,
        tagNames,
        profileNames,
        modelValues,
      }),
    [wanted, sessionIds, deviceIds, tagNames, profileNames, modelValues],
  )
}

/**
 * The `#` list's catalog for a composer, read while `wanted` (the list is
 * open): every session and tag the stores hold, sorted and worded, the
 * roster's devices, and the profiles and models in `ask`.
 */
export function useOrbitalCatalog(key: CompletionKey, wanted: boolean, ask: OrbitalAsk | null): OrbitalCatalog {
  const roster = useContext(OrbitalRosterContext)()
  // Read only while wanted: a closed list does not follow every session update.
  const sessions = useOrbital((s) => (wanted ? s.sessions : NO_SESSIONS))
  const tags = useOrbital((s) => (wanted ? s.tags : NO_TAGS))
  const { sessionId, home, currentModel } = useOrbitalPlace(key)

  return useMemo<OrbitalCatalog>(() => {
    if (!wanted) return EMPTY_CATALOG
    const all = Object.values(sessions)
    const self = roster.self ?? { id: null, name: ThisDevice() }
    const devices: CatalogDevice[] = [
      ...(roster.self ? [{ id: roster.self.id, name: roster.self.name, here: home === null, online: true, seenAt: null }] : []),
      ...roster.others.map((d) => ({ ...d, here: d.id === home })),
    ]
    return {
      sessions: catalogSessions({ sessions: all, exclude: sessionId, home, self, providers: providersShown(sessions) }),
      tags: catalogTags(tags, all),
      devices: catalogDevices(devices),
      profiles: ask ? catalogProfiles(ask.dirs, ask.defaultDir) : [],
      models: ask ? catalogModels(ask.models, currentModel ?? ask.defaultModel) : [],
    }
  }, [wanted, sessions, tags, roster, home, sessionId, ask, currentModel])
}
