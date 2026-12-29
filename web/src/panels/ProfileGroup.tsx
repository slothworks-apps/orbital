import type { ReactNode } from 'react'
import { Button } from '../ui/Button'
import type { ProviderAccount } from '../lib/profileAccount'
import type { ProviderAccountActions } from '../store/useProfileAccount'
import { AccountButton, accountTitle } from './ProviderCard'
import { SignInNote } from './SignInNote'

/**
 * One provider's profiles in Settings → Profiles (canvas 84e): a bordered
 * card with the provider's name over its rows. Only mounted with more than
 * one provider; with Claude alone the list is as it was.
 */
export function ProfileGroup({ provider, children }: { provider: string; children: ReactNode }) {
  return (
    <section className="flex flex-col rounded-[11px] border border-line/14 bg-space/45">
      <h3 className="px-4 py-[11px] font-mono fs-10 font-normal tracking-[0.18em] text-ink-900/60">
        {provider.toUpperCase()}
      </h3>
      <div className="flex flex-col border-t border-line/8">{children}</div>
    </section>
  )
}

export interface ProfileAccountProps {
  /** The account of the profile, or why there is none to say: the program is missing or too old. */
  account: ProviderAccount | { state: 'unavailable'; why: string }
  actions?: ProviderAccountActions
  /** Where the program is put right, for an unavailable one. */
  onExperimental?: () => void
  /** Why the last thing asked of the account did not go through. */
  error?: string | null
}

/** The account of a profile whose provider is not Claude, with its one next step: the middle and the end of its row (canvas 84e). */
export function ProfileAccount({ account, actions = {}, onExperimental, error = null }: ProfileAccountProps) {
  const title = account.state === 'unavailable' ? account.why : accountTitle(account)
  const sub =
    error ??
    (account.state === 'unavailable'
      ? 'see Experimental'
      : account.state === 'signed_out'
        ? account.message
        : account.state === 'signed_in'
          ? account.plan
          : account.state === 'signing_in'
            ? <SignInNote account={account} onOpenPage={actions.onOpenPage} onUseCode={actions.onUseCode} />
            : null)
  return (
    <div className="flex min-w-0 flex-1 items-center gap-[13px]">
      <div className="min-w-0 flex-1">
        <div data-selectable className="fs-13 text-ink-100 [overflow-wrap:anywhere]">{title}</div>
        {sub && <div className="mt-[3px] fs-12 leading-[1.45] text-ink-900/80 [text-wrap:pretty]">{sub}</div>}
      </div>
      {account.state === 'unavailable'
        ? onExperimental && (
            <Button variant="ghost" size="row" onClick={onExperimental}>
              Experimental ›
            </Button>
          )
        : <AccountButton account={account} actions={actions} />}
    </div>
  )
}
