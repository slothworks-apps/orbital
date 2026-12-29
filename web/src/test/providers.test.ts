import { describe, expect, it } from 'vitest'
import { NO_CAPABILITIES, type ApiProvider, type PermissionModes, type ProviderStatus } from '@orbital/shared/providers'
import {
  BUILT_IN_MODES, effortFor, lastUsedHere, launchProvider, mapModelName, modeShapeOf, offeredProviders, openingMode,
  openingModel, openingProvider, providerMarkOf, providerModes, sessionProviderName,
} from '../lib/providers'
import type { ApiSession } from '../lib/types'

const efforts = (...ids: string[]) => ids.map((id) => ({ id, description: '' }))
const MODES: PermissionModes = {
  list: [
    { id: 'ask', name: 'Ask', description: '', asksFor: null, neverAsks: false, family: 'sandbox' },
    { id: 'full', name: 'Full', description: '', asksFor: null, neverAsks: true, family: 'sandbox' },
    { id: 'plan', name: 'Plan', description: '', asksFor: null, neverAsks: false, family: 'plan' },
  ],
  default: 'ask', mostCareful: 'plan',
}
const provider = (id: string, status: ProviderStatus = 'ready'): ApiProvider => ({
  id, name: id, status, message: null, capabilities: NO_CAPABILITIES, modes: MODES,
  models: [
    { id: 'small', name: 'Small', description: '', isDefault: false, efforts: [], defaultEffort: null, takesImages: false },
    { id: 'big', name: 'Big', description: '', isDefault: true, efforts: efforts('low', 'high'), defaultEffort: 'high', takesImages: true },
  ],
})
const claude: ApiProvider = { ...provider('claude'), models: null, modes: BUILT_IN_MODES }
const session = (over: Partial<ApiSession>) => ({ id: 's', cwd: '/w', ...over }) as ApiSession

describe('the provider’s name on a session', () => {
  it('shows on every session, Claude’s too, as soon as one is not Claude’s', () => {
    const older = session({ id: 'a' })
    const own = session({ id: 'b', provider: 'claude' })
    expect(providerMarkOf(older, { a: older, b: own })).toBeNull()
    const sessions = { a: older, b: own, c: session({ id: 'c', provider: 'codex' }) }
    expect(Object.values(sessions).map((s) => providerMarkOf(s, sessions))).toEqual(['Claude', 'Claude', 'Codex'])
  })

  it('is the one sent for a provider this build does not know, else its id as words', () => {
    expect(sessionProviderName(session({ provider: 'grok-build', providerName: 'Grok' }))).toBe('Grok')
    expect(sessionProviderName(session({ provider: 'grok-build' }))).toBe('Grok Build')
  })
})

describe('the provider New session opens on', () => {
  it('offers neither one switched off nor one not installed', () => {
    const all = [claude, provider('a', 'off'), provider('b', 'not_found'), provider('c', 'too_old')]
    expect(offeredProviders(all).map((p) => p.id)).toEqual(['claude', 'c'])
  })

  it('is the last one used in the folder while it can run, else Claude', () => {
    expect(openingProvider([claude, provider('codex')], 'codex')).toBe('codex')
    expect(openingProvider([claude, provider('codex')], null)).toBe('claude')
    expect(openingProvider([claude, provider('codex', 'not_logged_in')], 'codex')).toBe('claude')
    expect(openingProvider([provider('codex')], 'codex')).toBe('claude')
  })

  it('gives way to a pick only while the pick can run', () => {
    const ready = [claude, provider('codex')]
    expect(launchProvider(ready, 'claude', 'codex')).toBe('claude')
    expect(launchProvider(ready, 'codex', null)).toBe('codex')
    expect(launchProvider([claude, provider('codex', 'too_old')], 'codex', null)).toBe('claude')
  })
})

describe('what a launch opens with', () => {
  it('takes the model last used here, then anywhere, then the default, each only while listed', () => {
    expect(openingModel(provider('codex'), 'small', 'big')).toBe('small')
    expect(openingModel(provider('codex'), 'gone', 'small')).toBe('small')
    expect(openingModel(provider('codex'), null, 'gone')).toBe('big')
    expect(openingModel(undefined, 'small', null)).toBeNull()
  })

  it('keeps an effort the model has, falls to its default, and has none for a model without levels', () => {
    const [small, big] = provider('codex').models!
    expect(effortFor(big, 'low')).toBe('low')
    expect(effortFor(big, 'max')).toBe('high')
    expect(effortFor({ efforts: efforts('low', 'mid'), defaultEffort: null }, null)).toBe('low')
    expect(effortFor(small, 'low')).toBeNull()
    expect(effortFor(undefined, 'low')).toBeNull()
  })

  it('never carries over a mode that never asks, nor one of another provider', () => {
    expect(openingMode(MODES, 'plan')).toBe('plan')
    expect(openingMode(MODES, 'full')).toBe('ask')
    expect(openingMode(MODES, 'acceptEdits')).toBe('ask')
    expect(openingMode(MODES, null, 'plan')).toBe('plan')
  })

  it('reads what one provider last used in a folder, from an older server only the newest session’s', () => {
    const last = { provider: 'codex', model: 'big', effort: 'low' }
    expect(lastUsedHere({ last }, 'codex')).toEqual({ model: 'big', effort: 'low', permissionMode: null })
    expect(lastUsedHere({ last }, 'claude')).toBeNull()
    const own = { model: 'small', effort: null, permissionMode: 'plan' }
    expect(lastUsedHere({ last, lastUsed: { codex: own } }, 'codex')).toEqual(own)
    expect(lastUsedHere(undefined, 'codex')).toBeNull()
  })
})

describe('modes and models as a provider has them', () => {
  it('marks a whole list by its family, its plan mode included', () => {
    expect(modeShapeOf(MODES.list)).toBe('square')
    expect(modeShapeOf(BUILT_IN_MODES.list)).toBe('dot')
  })

  it('knows Claude’s modes before the list is read, and no other’s', () => {
    expect(providerModes(undefined, undefined)).toBe(BUILT_IN_MODES)
    expect(providerModes('codex', undefined)).toBeNull()
  })

  it('names a model on the map by the list, else by its id', () => {
    const known = { providers: [provider('codex')], machineProviders: {} }
    expect(mapModelName(session({ provider: 'codex', model: 'big' }), known, [])).toBe('Big')
    expect(mapModelName(session({ provider: 'codex', model: 'new' }), known, [])).toBe('new')
    expect(mapModelName(session({ model: 'new' }), known, [])).toBeNull()
  })
})
