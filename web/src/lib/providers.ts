import {
  DEFAULT_PROVIDER, providerNameOf,
  type ApiProvider, type LastUsed, type PermissionModeInfo, type PermissionModes,
  type ProviderEffort, type ProviderModel, type ProviderStatus,
} from '@orbital/shared/providers'
import { matchModel, modelByAnyId } from './models'
import { PERMISSION_MODES } from './permissionModes'
import type { ApiSession, OrbitalModel } from './types'

/**
 * What the desktop and the phone say about the provider a session runs on,
 * and what New session offers of each. A control goes by a capability or by
 * the provider's own data, never by its name.
 */

type OfProvider = Pick<ApiSession, 'provider' | 'providerName'>

export function sessionProvider(session: Pick<ApiSession, 'provider'>): string {
  return session.provider ?? DEFAULT_PROVIDER
}

export function sessionProviderName(session: OfProvider): string {
  return providerNameOf(session.provider, session.providerName)
}

let lastSeen: { sessions: Record<string, OfProvider>; shown: boolean } | null = null

/**
 * Whether sessions carry their provider's name: every one of them, once one
 * is not Claude's (canvas 84a). Asked by each row and body, so the answer for
 * one `sessions` object is worked out once.
 */
export function providersShown(sessions: Record<string, OfProvider>): boolean {
  if (lastSeen?.sessions !== sessions) {
    lastSeen = { sessions, shown: Object.values(sessions).some((s) => sessionProvider(s) !== DEFAULT_PROVIDER) }
  }
  return lastSeen.shown
}

/** The name to draw before a session's model or path, or null while no session needs one. */
export function providerMarkOf(session: OfProvider, sessions: Record<string, OfProvider>): string | null {
  return providersShown(sessions) ? sessionProviderName(session) : null
}

export function providerById(id: string | undefined, providers: readonly ApiProvider[]): ApiProvider | undefined {
  const wanted = id ?? DEFAULT_PROVIDER
  return providers.find((p) => p.id === wanted)
}

/**
 * Whether taking a session over from a terminal can end the program there.
 * Only Claude's CLI is Orbital's to end; another provider's program the user
 * closes, and the server refuses until then (`still_open`).
 */
export function endsTerminalProgram(session: Pick<ApiSession, 'provider'>): boolean {
  return sessionProvider(session) === DEFAULT_PROVIDER
}

// --- Models -------------------------------------------------------------

const asCatalog = new WeakMap<readonly ProviderModel[], OrbitalModel[]>()

/**
 * A provider's models in the shape the model cards and the switcher take;
 * null for one whose models go by the profile (`GET /api/models`).
 */
export function providerCatalog(provider: ApiProvider | undefined): OrbitalModel[] | null {
  const models = provider?.models
  if (!models) return null
  let catalog = asCatalog.get(models)
  if (!catalog) {
    catalog = models.map((m) => ({
      value: m.id, resolvedModel: m.id, family: m.name, version: '', shortVersion: m.name,
      variant: null, blurb: m.description, contextWindow: m.contextWindow ?? null,
    }))
    asCatalog.set(models, catalog)
  }
  return catalog
}

export function providerModel(provider: ApiProvider | undefined, id: string | null | undefined): ProviderModel | undefined {
  return id ? provider?.models?.find((m) => m.id === id) : undefined
}

export function defaultProviderModel(provider: ApiProvider | undefined): ProviderModel | undefined {
  return provider?.models?.find((m) => m.isDefault) ?? provider?.models?.[0]
}

/** What is known of each device's providers: this one's, and another's by its id once it was asked. */
export interface KnownProviders {
  providers: readonly ApiProvider[]
  machineProviders: Readonly<Record<string, readonly ApiProvider[]>>
}

/** The provider a session runs on, as its own device describes it, or as this one does until that was asked. */
export function providerOfSession(
  session: Pick<ApiSession, 'provider' | 'machine'>,
  known: KnownProviders,
): ApiProvider | undefined {
  const there = session.machine ? known.machineProviders[session.machine.id] : undefined
  return providerById(session.provider, there ?? known.providers)
}

/** One empty list for every render, so what is memoised on it holds. */
const UNREAD_MODELS: OrbitalModel[] = []

/** The models a session can be on. `claudeModels` is the catalog for a provider whose models go by the profile. */
export function sessionCatalog(
  session: Pick<ApiSession, 'provider'>,
  provider: ApiProvider | undefined,
  claudeModels: OrbitalModel[],
): OrbitalModel[] {
  return providerCatalog(provider) ?? (sessionProvider(session) === DEFAULT_PROVIDER ? claudeModels : UNREAD_MODELS)
}

/**
 * The model as the map says it: the family of Claude's, which has several of
 * each; the name of another provider's, or its id while the list is unread.
 */
export function mapModelName(session: ApiSession, known: KnownProviders, claudeModels: OrbitalModel[]): string | null {
  const row = matchModel(session, sessionCatalog(session, providerOfSession(session, known), claudeModels))
  if (row) return row.family
  return sessionProvider(session) === DEFAULT_PROVIDER ? null : (session.resolvedModel ?? session.model ?? null)
}

/** The effort to run a model at: the wanted one while the model has it, else its own default; null for a model without levels. */
export function effortFor(
  model: { efforts: readonly ProviderEffort[]; defaultEffort: string | null } | undefined,
  wanted: string | null | undefined,
): string | null {
  if (!model || model.efforts.length === 0) return null
  if (wanted && model.efforts.some((e) => e.id === wanted)) return wanted
  return model.defaultEffort ?? model.efforts[0].id
}

// --- Permission modes ---------------------------------------------------

/** Claude's modes as this build knows them: until the server's list is read, and from a server without one. */
export const BUILT_IN_MODES: PermissionModes = {
  list: PERMISSION_MODES.map((m) => ({
    id: m.value, name: m.label, description: m.description, asksFor: null,
    neverAsks: m.value === 'bypassPermissions', family: m.value === 'plan' ? 'plan' : 'action',
  })),
  default: 'acceptEdits',
  mostCareful: 'plan',
}

/** The modes of the provider `id`, given what is known of it; null for another than Claude that nothing is. */
export function providerModes(id: string | undefined, provider: ApiProvider | undefined): PermissionModes | null {
  return provider?.modes ?? ((id ?? DEFAULT_PROVIDER) === DEFAULT_PROVIDER ? BUILT_IN_MODES : null)
}

/**
 * How a provider's modes are marked (canvas 84c "Two families of modes"): a
 * square where a sandbox decides, else the round dot. The whole list takes
 * one shape, its plan mode included.
 */
export type ModeShape = 'dot' | 'square'

export function modeShapeOf(modes: readonly PermissionModeInfo[]): ModeShape {
  return modes.some((m) => m.family === 'sandbox') ? 'square' : 'dot'
}

/** What a mode does and what it asks for, as one text. */
export function modeSentence(mode: Pick<PermissionModeInfo, 'description' | 'asksFor'>): string {
  return [mode.description, mode.asksFor].filter(Boolean).join(' ')
}

/** The mode a launch opens on: the last one used, unless it never asks, which is picked on purpose each time. */
export function openingMode(modes: PermissionModes, last: string | null | undefined, fallback?: string | null): string {
  const listed = (id: string | null | undefined) => modes.list.find((m) => m.id === id)
  const remembered = listed(last)
  if (remembered && !remembered.neverAsks) return remembered.id
  return listed(fallback)?.id ?? modes.default
}

// --- New session --------------------------------------------------------

/** Why a provider cannot be chosen now, as its button says it (canvas 84c); null when it can. */
export function providerStateWord(status: ProviderStatus): string | null {
  switch (status) {
    case 'ready':
      return null
    case 'not_logged_in':
      return 'not signed in'
    case 'too_old':
      return 'needs an update'
    case 'checking':
      return 'checking…'
    default:
      return 'not available'
  }
}

/**
 * The providers New session offers. One that is switched off or not installed
 * is not named there at all, only in Settings (canvas 84c); with one left
 * there is nothing to choose and the field is not drawn (`length < 2`).
 */
export function offeredProviders(providers: readonly ApiProvider[]): ApiProvider[] {
  return providers.filter((p) => p.status !== 'off' && p.status !== 'not_found')
}

/** The provider New session opens on: the last one used in the folder while it can run, else the default one. */
export function openingProvider(offered: readonly ApiProvider[], lastHere: string | null | undefined): string {
  const last = offered.length > 1 ? offered.find((p) => p.id === lastHere) : undefined
  return last?.status === 'ready' ? last.id : DEFAULT_PROVIDER
}

/** The provider a launch goes to: the one picked while it can run, else `openingProvider`'s. */
export function launchProvider(offered: readonly ApiProvider[], picked: string | null, lastHere: string | null | undefined): string {
  return offered.length > 1 && offered.some((p) => p.id === picked && p.status === 'ready')
    ? picked!
    : openingProvider(offered, lastHere)
}

/** The settings a provider's last launch from this device is remembered in. Per device by their prefix. */
export function lastLaunchKeys(provider: string): { mode: string; model: string; effort: string } {
  // Claude's came first, when there was no other to tell it from.
  const prefix = provider === DEFAULT_PROVIDER ? 'new_session_last' : `new_session_last_${provider}`
  return { mode: `${prefix}_mode`, model: `${prefix}_model`, effort: `${prefix}_effort` }
}

/** The model a launch opens on where the list is all there is: the one last used here, last used anywhere, the provider's own default. */
export function openingModel(provider: ApiProvider | undefined, here: string | null | undefined, last: string | null | undefined): string | null {
  const catalog = providerCatalog(provider) ?? []
  return (modelByAnyId(here ?? null, catalog) ?? modelByAnyId(last ?? null, catalog))?.value ?? defaultProviderModel(provider)?.id ?? null
}

/** A folder as `GET /api/projects` lists it, as far as providers go. */
export interface UsedHere {
  last?: { provider: string; model: string | null; effort: string | null }
  /** What each provider was last started with here, by its id. Absent from an older server. */
  lastUsed?: Record<string, LastUsed>
}

export function lastUsedHere(row: UsedHere | undefined, provider: string): LastUsed | null {
  const own = row?.lastUsed?.[provider]
  if (own) return own
  return row?.last?.provider === provider
    ? { model: row.last.model, effort: row.last.effort, permissionMode: null }
    : null
}
