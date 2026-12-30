import type { LoginRun, ProfileLogin } from './types'

/** The account of a profile whose provider is not Claude, as Settings and New session draw it (canvas 84c, 84e). */
export type ProviderAccount =
  /** `message`: why the last login did not finish, or what the provider said. */
  | { state: 'signed_out'; message?: string | null }
  | SigningIn
  /** `name` null: the provider did not say whose it is. */
  | { state: 'signed_in'; name: string | null; plan: string | null }
  /** Set up to run on something that needs no login. */
  | { state: 'not_needed' }

export interface SigningIn {
  state: 'signing_in'
  /** The page to open, or to open again; null until there is one, and where it is another device's to open. */
  page: string | null
  /** To type in on that page. Without one, the browser of this device finishes it. */
  code: string | null
  /** The device that started it, when it is not this one. */
  from: string | null
}

/**
 * The account as `login` has it, or null while nothing has answered. `mine`:
 * whether this device started a run, which is who its page is for.
 */
export function accountOf(login: ProfileLogin | null, mine: (run: LoginRun) => boolean): ProviderAccount | null {
  if (!login) return null
  const run = login.runs.claude
  if (run?.state === 'running') {
    if (!mine(run)) return { state: 'signing_in', page: null, code: null, from: run.startedBy.name }
    return { state: 'signing_in', page: run.manualOnly ? run.manualUrl : run.url, code: run.userCode ?? null, from: null }
  }
  const { account } = login
  if (!account.read) return null
  if (account.loggedIn) return { state: 'signed_in', name: account.email, plan: account.plan }
  if (account.needed === false) return { state: 'not_needed' }
  return { state: 'signed_out', message: run?.state === 'failed' ? run.message : null }
}

/** What is being waited for, as one line. */
export function signingInTitle({ page, code, from }: SigningIn): string {
  if (from !== null) return `Signing in from ${from}`
  if (code !== null) return 'Finish signing in with a code'
  return page === null ? 'Signing in…' : 'Finish signing in in the browser'
}
