import { describe, expect, it } from 'vitest'
import { autoDownloadOn, updateCheckLine, updateNoticeContent, updateNoticeOnMap } from '../lib/appUpdate'
import type { FoundOutcome } from '../lib/desktop'
import { initialSection } from '../panels/Settings'

// Canvas `Feature - App update`: the UPDATE kind's six states.
describe('updateNoticeContent', () => {
  const v = '0.26.0'

  it('Available: one Download, and × skips that version', () => {
    const c = updateNoticeContent({ phase: 'available', version: v, totalMB: 131 })
    expect(c?.primary).toEqual({ label: 'Download', action: 'download' })
    expect(c?.secondary).toBeUndefined()
    expect(c?.close?.action).toBe('skip')
  })

  it('Downloading: the readout follows the line, and nothing can be pressed', () => {
    const c = updateNoticeContent({ phase: 'downloading', version: v, percent: 42, totalMB: 131 })
    expect(c?.label).toBe('UPDATE · ORBITAL 0.26.0 · DOWNLOADING')
    expect(c?.progress).toEqual({ percent: 42, readout: '55 of 131 MB' })
    expect(c?.primary ?? c?.secondary ?? c?.close).toBeUndefined()
  })

  it('Ready with one button restarts only when nothing is working', () => {
    const c = updateNoticeContent({ phase: 'ready', version: v, from: '0.25.0', server: 'restarts', workingCount: 0, buttons: 'one' })
    expect(c?.primary).toEqual({ label: 'Restart', action: 'restart-when-idle' })
    expect(c?.secondary).toBeUndefined()
    expect(c?.close?.action).toBe('close')
  })

  it('Ready with two buttons counts what it cuts off and continues, live, keeping its buttons', () => {
    const at = (n: number) => updateNoticeContent({ phase: 'ready', version: v, from: '0.25.0', server: 'restarts', workingCount: n, buttons: 'two' })
    expect(at(1)?.label).toBe('UPDATE · ORBITAL 0.25.0 → 0.26.0')
    expect(at(1)?.text).toBe('Orbital 0.26.0 is downloaded. Its server restarts too: 1 working session stops and picks up where it left off.')
    expect(at(3)?.text).toBe('Orbital 0.26.0 is downloaded. Its server restarts too: 3 working sessions stop and pick up where they left off.')
    expect(at(0)?.text).toBe('Orbital 0.26.0 is downloaded. Its server restarts too; no session is working now, so nothing is interrupted.')
    for (const n of [0, 3]) {
      expect(at(n)?.primary).toEqual({ label: 'Restart and continue', action: 'restart-now' })
      expect(at(n)?.secondary).toEqual({ label: 'Restart when sessions finish', action: 'restart-when-idle' })
    }
  })

  it('Ready with a server that stays says nothing is interrupted, whatever works', () => {
    const c = updateNoticeContent({ phase: 'ready', version: v, from: '0.25.0', server: 'keeps', workingCount: 3, buttons: 'one' })
    expect(c?.text).toBe('Orbital 0.26.0 is downloaded. Only the app restarts; every session keeps running.')
    expect(c?.primary).toEqual({ label: 'Restart', action: 'restart-when-idle' })
    expect(c?.secondary).toBeUndefined()
  })

  it('Waiting is off the map', () => {
    const waiting = { phase: 'waiting', version: v, workingCount: 2 } as const
    expect(updateNoticeOnMap(waiting)).toBe(false)
    expect(updateNoticeContent(waiting)).toBeNull()
    expect(updateNoticeOnMap({ phase: 'ready', version: v, from: '0.25.0', server: 'restarts', workingCount: 2, buttons: 'two' })).toBe(true)
  })

  it('the receipt: OK ends it, no ×', () => {
    const c = updateNoticeContent({ phase: 'closed', version: v })
    expect(c?.primary?.action).toBe('ok')
    expect(c?.close).toBeUndefined()
  })

  it('says nothing new for none or restarting', () => {
    expect(updateNoticeContent({ phase: 'none' })).toBeNull()
    expect(updateNoticeContent({ phase: 'restarting', version: v })).toBeNull()
  })
})

describe('updateCheckLine', () => {
  const now = 10 * 24 * 60 * 60 * 1000
  const base = { checking: false, answer: null, prompt: { phase: 'none' } as const, now }
  const found = (outcome: FoundOutcome) =>
    updateCheckLine({ ...base, checkedAt: now, answer: { kind: 'found', version: '0.26.0', outcome } })

  it('says how long ago an empty check was', () => {
    expect(updateCheckLine({ ...base, checkedAt: now - 30_000 })).toBe('Checked just now · up to date')
    expect(updateCheckLine({ ...base, checkedAt: now - 12 * 60_000 })).toBe('Checked 12 min ago · up to date')
    expect(updateCheckLine({ ...base, checkedAt: now - 2.5 * 3600_000 })).toBe('Checked 2 h ago · up to date')
    expect(updateCheckLine({ ...base, checkedAt: now - 3 * 86_400_000 })).toBe('Checked 3 d ago · up to date')
    expect(updateCheckLine({ ...base, checkedAt: null })).toBe('Not checked yet')
  })

  it('says what became of the version a check found', () => {
    expect(found('offered')).toBe('Orbital 0.26.0 found · offered on the map')
    expect(found('downloading')).toBe(
      'Orbital 0.26.0 found · downloading; the prompt appears on the map when it is ready',
    )
    expect(found('installs-on-quit')).toBe('Orbital 0.26.0 is downloaded · installs when you quit Orbital')
    expect(found('held')).toBe('Orbital 0.26.0 found · offered after Orbital restarts')
  })

  it('names a prompt already on the map when this visit has not checked', () => {
    const prompt = { phase: 'ready', version: '0.26.0', from: '0.25.0', server: 'restarts', workingCount: 0, buttons: 'one' } as const
    expect(updateCheckLine({ ...base, checkedAt: now, prompt })).toBe('Orbital 0.26.0 found · offered on the map')
  })

  it('says what a waiting restart waits for, since it is off the map', () => {
    const at = (n: number) =>
      updateCheckLine({ ...base, checkedAt: now, prompt: { phase: 'waiting', version: '0.26.0', workingCount: n } })
    expect(at(1)).toBe('Orbital 0.26.0 restarts when the last working session finishes')
    expect(at(2)).toBe('Orbital 0.26.0 restarts when the 2 working sessions finish')
    // Check now pressed while it waits answers with the same wait, not the map.
    const prompt = { phase: 'waiting', version: '0.26.0', workingCount: 1 } as const
    for (const outcome of ['waiting', 'offered'] as const) {
      const answer = { kind: 'found', version: '0.26.0', outcome } as const
      expect(updateCheckLine({ ...base, checkedAt: now, prompt, answer })).toBe(
        'Orbital 0.26.0 restarts when the last working session finishes',
      )
    }
  })

  it('says it is checking, and when a check could not run', () => {
    expect(updateCheckLine({ ...base, checkedAt: now, checking: true })).toBe('Checking…')
    expect(updateCheckLine({ ...base, checkedAt: now, answer: { kind: 'error' } })).toContain('Could not check')
  })
})

describe('autoDownloadOn', () => {
  it('is off unless the setting says true', () => {
    expect(autoDownloadOn({})).toBe(false)
    expect(autoDownloadOn({ update_auto_download: 'false' })).toBe(false)
    expect(autoDownloadOn({ update_auto_download: 'true' })).toBe(true)
  })
})

describe('Settings › Updates', () => {
  it('opens on a stored Updates only where the desktop bridge is', () => {
    expect(initialSection({ settings_last_section: 'updates' }, true)).toBe('updates')
    expect(initialSection({ settings_last_section: 'updates' }, false)).toBe('general')
  })
})
