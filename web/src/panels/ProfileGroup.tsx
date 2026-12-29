import type { ReactNode } from 'react'
import { Button } from '../ui/Button'
import { AccountButton, type ProviderAccount, type ProviderAccountActions } from './ProviderCard'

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
}

/** The account of a profile whose provider is not Claude, with its one next step (canvas 84e). */
export function ProfileAccount({ account, actions = {}, onExperimental }: ProfileAccountProps) {
  const [title, sub] =
    account.state === 'unavailable'
      ? [account.why, 'see Experimental']
      : account.state === 'signed_out'
        ? ['Not signed in', null]
        : account.state === 'signing_in'
          ? ['Signing in…', null]
          : [account.name, account.plan]
  return (
    <div className="ml-7 flex items-center gap-3.5 border-t border-line/7 pt-3">
      <div className="min-w-0 flex-1">
        <div data-selectable className="truncate fs-13 text-ink-100">{title}</div>
        {sub && <div className="mt-[3px] fs-12 text-ink-900/80">{sub}</div>}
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
