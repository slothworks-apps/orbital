import { describe, expect, it } from 'vitest'
import {
  CLAUDE_CODE_CHECKED_AT_KEY, CLAUDE_CODE_CHECK_FAILED_KEY, CLAUDE_CODE_COMMAND_KEY, CLAUDE_CODE_INSTALL_KEY,
  CLAUDE_CODE_NEWER_KEY, CLAUDE_CODE_SKIPPED_KEY, CLAUDE_CODE_VERSION_KEY, checkedWhen, claudeCodeFoot,
  claudeCodeNoticeContent, claudeCodeNoticeDue, claudeCodeUpdateOf,
} from '../lib/claudeCodeUpdate'

const NOW = new Date(2026, 11, 29, 15, 0).getTime()
const at = (day: number, h: number, m: number) => new Date(2026, 11, day, h, m).getTime()

const settings = (over: Record<string, string> = {}) => ({
  [CLAUDE_CODE_VERSION_KEY]: '2.1.332',
  [CLAUDE_CODE_NEWER_KEY]: '2.1.358',
  [CLAUDE_CODE_COMMAND_KEY]: 'brew upgrade --cask claude-code@latest',
  [CLAUDE_CODE_INSTALL_KEY]: 'brew',
  [CLAUDE_CODE_CHECKED_AT_KEY]: String(at(29, 14, 20)),
  ...over,
})

describe('claudeCodeNoticeDue', () => {
  it('is due for a newer release, once per release', () => {
    expect(claudeCodeNoticeDue(claudeCodeUpdateOf(settings()))).toBe(true)
    expect(claudeCodeNoticeDue(claudeCodeUpdateOf(settings({ [CLAUDE_CODE_SKIPPED_KEY]: '2.1.358' })))).toBe(false)
    // A release after the skipped one gets its own message.
    expect(claudeCodeNoticeDue(claudeCodeUpdateOf(settings({ [CLAUDE_CODE_SKIPPED_KEY]: '2.1.350' })))).toBe(true)
  })

  it('is not due with nothing newer, or nothing installed to compare', () => {
    expect(claudeCodeNoticeDue(claudeCodeUpdateOf(settings({ [CLAUDE_CODE_NEWER_KEY]: '' })))).toBe(false)
    expect(claudeCodeNoticeDue(claudeCodeUpdateOf({ [CLAUDE_CODE_NEWER_KEY]: '2.1.358' }))).toBe(false)
    expect(claudeCodeNoticeDue(claudeCodeUpdateOf({}))).toBe(false)
  })
})

describe('claudeCodeNoticeContent', () => {
  const base = { was: '2.1.332', newer: '2.1.358', command: 'claude update', wsl: null }

  it('offers the copy, then Done with the command still there', () => {
    const available = claudeCodeNoticeContent({ ...base, step: 'available' })
    expect(available.primary).toBe('Copy command')
    expect(available.secondary).toBeUndefined()
    const copied = claudeCodeNoticeContent({ ...base, step: 'copied' })
    expect(copied.primary).toBe('Done')
    expect(copied.secondary).toBe('Copy again')
    expect(copied.command).toBe('claude update')
  })

  it('links the setup page when there is no command', () => {
    const unknown = claudeCodeNoticeContent({ ...base, command: '', step: 'available' })
    expect(unknown.command).toBeUndefined()
    expect(unknown.primary).toBe('Installation guide ↗')
    expect(claudeCodeNoticeContent({ ...base, command: '', step: 'opened' }).primary).toBe('Done')
  })

  it('names the WSL distribution the command belongs in', () => {
    expect(claudeCodeNoticeContent({ ...base, wsl: 'Debian', step: 'available' }).caption).toContain('WSL shell (Debian)')
    // With no command there is no shell to name.
    expect(claudeCodeNoticeContent({ ...base, command: '', wsl: 'Debian', step: 'available' }).caption).not.toContain('WSL')
  })

  it('drops the command once the release is installed', () => {
    const installed = claudeCodeNoticeContent({ ...base, step: 'installed' })
    expect(installed.caption).toBeUndefined()
    expect(installed.command).toBeUndefined()
    expect(installed.after).toContain('keep 2.1.332')
  })
})

describe('claudeCodeFoot', () => {
  const foot = (over: Record<string, string> = {}, wsl = false) =>
    claudeCodeFoot(claudeCodeUpdateOf(settings(over)), { wsl, now: NOW })

  it('says latest only after a check that worked found nothing newer', () => {
    expect(foot({ [CLAUDE_CODE_NEWER_KEY]: '' }).checked).toBe('latest · checked today 14:20')
    expect(foot().checked).toBe('checked today 14:20')
    expect(foot({ [CLAUDE_CODE_NEWER_KEY]: '', [CLAUDE_CODE_CHECK_FAILED_KEY]: 'true' }).checked).toBe('checked today 14:20')
  })

  it('keeps the newer release and its command through a failed check', () => {
    const failed = foot({ [CLAUDE_CODE_CHECK_FAILED_KEY]: 'true', [CLAUDE_CODE_CHECKED_AT_KEY]: String(at(28, 18, 40)) })
    expect(failed.arrow).toBe('→ 2.1.358')
    expect(failed.command).toBe('brew upgrade --cask claude-code@latest')
    expect(failed.checked).toBe('checked yesterday 18:40')
  })

  it('links the setup page instead of a command it does not have', () => {
    const unknown = foot({ [CLAUDE_CODE_COMMAND_KEY]: '', [CLAUDE_CODE_INSTALL_KEY]: 'unknown' }, true)
    expect(unknown.command).toBeUndefined()
    expect(unknown.setupLink).toBe(true)
    expect(unknown.wsl).toBe(false)
  })

  it('adds nothing where nothing was ever checked', () => {
    expect(claudeCodeFoot(claudeCodeUpdateOf({ [CLAUDE_CODE_VERSION_KEY]: '2.1.332' }), { wsl: false, now: NOW })).toEqual({
      setupLink: false, wsl: false,
    })
  })
})

describe('checkedWhen', () => {
  it('counts days by the calendar, not by 24 hours', () => {
    expect(checkedWhen(at(29, 0, 5), NOW)).toBe('today 00:05')
    expect(checkedWhen(at(28, 23, 55), NOW)).toBe('yesterday 23:55')
    // An older day is a date, in the system's own order.
    const older = checkedWhen(at(20, 9, 0), NOW)
    expect(older).toContain('20')
    expect(older.endsWith(' 09:00')).toBe(true)
  })
})
