import { describe, expect, it, vi } from 'vitest'

const prefs = vi.hoisted(() => {
  let release: (value: { value: string | null }) => void = () => {}
  return {
    get: vi.fn(() => new Promise<{ value: string | null }>((resolve) => (release = resolve))),
    set: vi.fn(async () => {}),
    release: (value: string | null) => release({ value }),
  }
})
vi.mock('@capacitor/preferences', () => ({ Preferences: { get: prefs.get, set: prefs.set } }))
const platform = vi.hoisted(() => ({ native: false, haptics: false }))
vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => platform.native,
    isPluginAvailable: (name: string) => name === 'Haptics' && platform.haptics,
    getPlatform: () => (platform.native ? 'android' : 'web'),
  },
}))

import { loadPhoneDictationSettings, setPhoneDictationSettings, usePhoneDictationSettings } from '../mobile/dictation/settings'
import { shellRecords } from '../mobile/dictation/usePhoneDictation'

describe("the phone's dictation settings", () => {
  it('a change made while they load is not overwritten by what was stored', async () => {
    const loading = loadPhoneDictationSettings()
    setPhoneDictationSettings({ vibrate: false })
    prefs.release(JSON.stringify({ vibrate: true, dictation_after: 'send' }))
    await loading
    expect(usePhoneDictationSettings.getState().vibrate).toBe(false)
  })
})

describe('the shell', () => {
  it('records only in a native shell that has the haptics plugin: never in a browser, never in an older shell', () => {
    platform.native = false
    platform.haptics = true
    expect(shellRecords()).toBe(false)
    platform.native = true
    platform.haptics = false
    expect(shellRecords()).toBe(false)
    platform.haptics = true
    expect(shellRecords()).toBe(true)
  })
})
