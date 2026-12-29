import { useState, type ReactNode } from 'react'
import type { ApiProvider } from '@orbital/shared/providers'
import { providerStateWord } from '../lib/providers'
import { Button } from '../ui/Button'
import { FieldLabel } from './FieldLabel'

/** canvas 84c FOUR PROVIDERS: past this many a state moves under the name, so the row keeps its height. */
const STATE_BESIDE_MAX = 2

export interface ProviderFieldProps {
  /** `offeredProviders`; with fewer than two the field has nothing to offer and is not mounted. */
  providers: readonly ApiProvider[]
  value: string
  /** The provider the folder's newest session ran on. */
  lastHere: string | null
  onChange: (id: string) => void
  /** Where a provider that cannot run is put right; without it the sentence stands alone. */
  onSettings?: () => void
  /** Logs in in place, for a provider that is not signed in; without it the row leads to Settings. */
  onLogIn?: (id: string) => void
  /** The provider whose login is running now. */
  signingIn?: string | null
  /** How that login goes on, in place of why the provider cannot run. */
  signInNote?: ReactNode
  onCancelLogIn?: () => void
  /** Why the last login did not go through. */
  logInProblem?: string | null
  /** The phone's (canvas 84g): two in a row, each with its state under its name. Its caller draws the label. */
  touch?: boolean
}

/**
 * New session's PROVIDER (canvas 84c): on top of the column it decides. One
 * that cannot run stays in the row and is not chosen; pressing it says why,
 * with the way to put it right. Once it can run, the press counts.
 */
export function ProviderField({
  providers, value, lastHere, onChange, onSettings, onLogIn, signingIn = null, signInNote, onCancelLogIn, logInProblem = null, touch = false,
}: ProviderFieldProps) {
  const [askedId, setAskedId] = useState<string | null>(null)
  const asked = providers.find((p) => p.id === askedId)
  if (asked?.status === 'ready') {
    setAskedId(null)
    onChange(asked.id)
  }
  const running = asked !== undefined && signingIn === asked.id
  const beside = !touch && providers.length <= STATE_BESIDE_MAX

  return (
    <div className="flex flex-col gap-2">
      {!touch && <FieldLabel>PROVIDER</FieldLabel>}
      <div role="radiogroup" aria-label="Provider" className={touch ? 'grid grid-cols-2 gap-2' : 'flex gap-2'}>
        {providers.map((p) => {
          const on = p.id === value
          const ready = p.status === 'ready'
          const state =
            signingIn === p.id ? 'signing in…' : (providerStateWord(p.status) ?? (p.id === lastHere ? 'last here' : null))
          return (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={on}
              aria-disabled={!ready || undefined}
              title={p.message ?? undefined}
              onClick={() => {
                setAskedId(ready || askedId === p.id ? null : p.id)
                if (ready) onChange(p.id)
              }}
              className={[
                'flex min-w-0 border text-left font-semibold transition-colors',
                touch
                  ? 'min-h-13 flex-col justify-center gap-0.5 rounded-[12px] px-[13px] py-[7px] fs-14.5'
                  : ['h-11 flex-1 rounded-[9px]', beside ? 'items-center gap-[9px] px-3 fs-13.5' : 'flex-col justify-center gap-px px-[11px] fs-13'].join(' '),
                on
                  ? 'border-accent/70 bg-accent/8 text-ink-100'
                  : ready
                    ? 'border-line/14 bg-space/40 text-ink-100 hover:bg-ink-50/5'
                    : 'border-line/14 bg-space/40 text-ink-900/70',
              ].join(' ')}
            >
              <span className={touch ? 'max-w-full truncate' : 'shrink-0 whitespace-nowrap'}>{p.name}</span>
              {beside && <span aria-hidden className="flex-1" />}
              {state && (touch || beside || !ready) && (
                <span className={`min-w-0 truncate font-mono font-normal text-ink-900/60 ${touch ? 'max-w-full fs-10.5' : beside ? 'fs-10' : 'fs-9'}`}>
                  {state}
                </span>
              )}
              {on && beside && <span aria-hidden className="block size-[7px] shrink-0 rounded-full bg-accent" />}
            </button>
          )
        })}
      </div>
      {asked && asked.status !== 'ready' && (
        <div className={`flex items-center gap-3 ${touch ? '' : 'min-h-[30px]'}`}>
          <p className={`min-w-0 flex-1 leading-[1.45] ${touch ? 'fs-13 text-ink-600/90' : 'fs-12.5 text-ink-600/88'}`}>
            {(running ? signInNote : null) ?? (asked.status === 'not_logged_in' ? logInProblem : null) ?? asked.message ?? `${asked.name} can’t be started now.`}
          </p>
          {running ? (
            onCancelLogIn && (
              <Button variant="ghost" size={touch ? 'touch' : 'login-row'} onClick={onCancelLogIn}>
                Cancel
              </Button>
            )
          ) : asked.status === 'checking' ? null : asked.status === 'not_logged_in' && onLogIn ? (
            <Button variant="lit" size={touch ? 'touch' : 'login-row'} onClick={() => onLogIn(asked.id)}>
              Log in
            </Button>
          ) : onSettings ? (
            <Button variant="lit" size={touch ? 'touch' : 'login-row'} onClick={onSettings}>
              Settings
            </Button>
          ) : null}
        </div>
      )}
    </div>
  )
}
