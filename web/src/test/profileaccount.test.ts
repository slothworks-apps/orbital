import { describe, expect, it } from 'vitest'
import { accountOf, signingInTitle } from '../lib/profileAccount'
import type { LoginRun, ProfileLogin } from '../lib/types'

const RUN: LoginRun = {
  kind: 'claude', claudeDirId: 3, state: 'running', step: 'browser', manualOnly: false, url: null, manualUrl: null, userCode: null,
  manualFirst: false, startedBy: { deviceId: null, name: 'studio' }, message: null, account: null, waiting: [],
  startedAt: '2026-12-29T10:00:00.000Z', endedAt: null,
}
const login = (account: Partial<ProfileLogin['account']>, run: LoginRun | null = null): ProfileLogin => ({
  claudeDirId: 3, name: 'Personal', provider: 'codex', cliAvailable: true,
  account: { read: true, loggedIn: false, email: null, orgName: null, plan: null, needed: true, ...account },
  design: { read: false, available: false, signedIn: false }, runs: { claude: run, design: null },
})
const mine = () => true

describe('accountOf', () => {
  it('says nothing before an answer', () => {
    expect(accountOf(null, mine)).toBeNull()
    expect(accountOf(login({ read: false }), mine)).toBeNull()
  })

  it('tells a missing login from one that is not needed', () => {
    expect(accountOf(login({}), mine)).toEqual({ state: 'signed_out', message: null })
    expect(accountOf(login({ needed: false }), mine)).toEqual({ state: 'not_needed' })
    expect(accountOf(login({ loggedIn: true, plan: 'API key' }), mine)).toEqual({ state: 'signed_in', name: null, plan: 'API key' })
  })

  it('keeps why the last login did not finish only while there is none', () => {
    const failed = { ...RUN, state: 'failed' as const, message: 'It timed out.' }
    expect(accountOf(login({}, failed), mine)).toEqual({ state: 'signed_out', message: 'It timed out.' })
    expect(accountOf(login({ loggedIn: true, email: 'a@b.c' }, failed), mine)).toEqual({ state: 'signed_in', name: 'a@b.c', plan: null })
  })

  it('shows a running login over the account it may replace, its page and code only to who started it', () => {
    const here = login({ loggedIn: true, email: 'a@b.c' }, { ...RUN, url: 'https://x.test/login' })
    expect(accountOf(here, mine)).toEqual({ state: 'signing_in', page: 'https://x.test/login', code: null, from: null })
    const byCode = login({}, { ...RUN, manualOnly: true, manualUrl: 'https://x.test/device', userCode: 'AB-12', startedBy: { deviceId: 'p', name: 'Pixel 8' } })
    expect(accountOf(byCode, mine)).toEqual({ state: 'signing_in', page: 'https://x.test/device', code: 'AB-12', from: null })
    expect(accountOf(byCode, () => false)).toEqual({ state: 'signing_in', page: null, code: null, from: 'Pixel 8' })
  })

  it('does not send to the browser before there is a page', () => {
    const account = accountOf(login({}, RUN), mine)
    expect(account?.state === 'signing_in' && signingInTitle(account)).toBe('Signing in…')
  })
})
