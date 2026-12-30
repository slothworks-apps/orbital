import { accountOf, type ProviderAccount } from '../lib/profileAccount'
import type { LoginRun } from '../lib/types'
import { cancelLogin, loginWithCode, openSignInPage, profileKey, startedHere, startLogin, useProfileLogin } from './profileLogins'

export interface ProviderAccountActions {
  onLogIn?: () => void
  onOpenPage?: () => void
  /** For a page whose answer cannot come back to this server. */
  onUseCode?: () => void
  onCancel?: () => void
  onSwitch?: () => void
}

export interface ProfileAccountState {
  /** Null until it was read, and where it cannot be. */
  account: ProviderAccount | null
  actions: ProviderAccountActions
  /** Why the last action did not go through. */
  error: string | null
  /** Another device does not let this one log it in, or is too old to. */
  refused: 'no_grant' | 'older_mac' | null
}

/** The account of a profile whose provider is not Claude, with what can be done about it from here. */
export function useProfileAccount(claudeDirId: number | null | undefined, machine?: string, enabled = true): ProfileAccountState {
  const { login, refused, error, busy } = useProfileLogin(claudeDirId, machine, { enabled })
  if (claudeDirId == null) return { account: null, actions: {}, error: null, refused: null }
  const key = profileKey(claudeDirId, machine)
  const remote = machine !== undefined
  const account = accountOf(login, (run: LoginRun) => startedHere(key, run, remote))
  if (refused !== null || busy.claude) return { account, actions: {}, error, refused }
  const start = () => void startLogin(claudeDirId, 'claude', machine)
  const page = account?.state === 'signing_in' ? account.page : null
  return {
    account,
    refused,
    error,
    actions: {
      onLogIn: start,
      onSwitch: start,
      onCancel: () => void cancelLogin(claudeDirId, 'claude', machine),
      onOpenPage: page === null ? undefined : () => openSignInPage(page),
      onUseCode: remote || page === null ? undefined : () => void loginWithCode(claudeDirId, 'claude'),
    },
  }
}
