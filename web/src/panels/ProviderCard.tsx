import { useState, type ReactNode } from 'react'
import { Button } from '../ui/Button'
import { Input } from '../ui/Input'

/** What stands behind a provider on this device: the program its sessions run in. */
export type ProviderProgram =
  | { state: 'looking' }
  /** `message`: the server's sentence. */
  | { state: 'not_found' | 'too_old' | 'failed'; message: string | null; version?: string | null }
  | { state: 'found'; path: string | null; version?: string | null }

/** The login of a provider's configuration directory. */
export type ProviderAccount =
  /** `message` stands in while logging in is not offered here. */
  | { state: 'signed_out'; message?: string | null }
  /** `canReopen`: there is a page to open again. */
  | { state: 'signing_in'; canReopen: boolean }
  | { state: 'signed_in'; name: string; plan: string | null }

export interface ProviderAccountActions {
  onLogIn?: () => void
  onOpenPage?: () => void
  onCancel?: () => void
  onSwitch?: () => void
}

/** The one next step of an account (canvas 84e "each state is one sentence and one next step"); none without its action. */
export function AccountButton({ account, actions }: { account: ProviderAccount; actions: ProviderAccountActions }) {
  const [label, act, lit] =
    account.state === 'signed_out'
      ? (['Log in', actions.onLogIn, true] as const)
      : account.state === 'signing_in'
        ? (['Cancel', actions.onCancel, false] as const)
        : (['Switch account', actions.onSwitch, false] as const)
  if (!act) return null
  return (
    <Button variant={lit ? 'lit' : 'ghost'} size="row" onClick={act}>
      {label}
    </Button>
  )
}

export interface ProviderCardProps {
  name: string
  /** Who makes it, beside the name. */
  maker?: string
  program: ProviderProgram
  /** The path the user gave, empty for the first program on the PATH. */
  path: string
  /** Absent where there is no setting for it. */
  onSetPath?: (path: string) => void
  onCheck: () => void
  /** Being asked now, so Check now waits. */
  checking?: boolean
  onInstallGuide?: () => void
  /** The account row; without it, or without a program to log in with, there is none. */
  account?: ProviderAccount
  accountActions?: ProviderAccountActions
}

/**
 * Settings → Experimental: what one provider needs on this device (canvas
 * 84e): its program, then its account. Each state is one sentence and one
 * next step, without a colour: a missing program is not a problem.
 */
export function ProviderCard({
  name, maker, program, path, onSetPath, onCheck, checking = false, onInstallGuide, account, accountActions = {},
}: ProviderCardProps) {
  const [editing, setEditing] = useState(false)
  const setPathButton = onSetPath && (
    <Button variant="ghost" size="row" onClick={() => setEditing(true)}>
      Set path…
    </Button>
  )
  return (
    <div data-provider-card className="flex flex-col rounded-[11px] border border-line/14 bg-space/45 px-4 pb-1 pt-3">
      <div className="flex items-baseline gap-2.5 pb-2.5">
        <span className="fs-14 font-semibold text-ink-100">{name}</span>
        {maker && <span className="fs-12.5 text-ink-900/85">{maker}</span>}
      </div>
      {editing ? (
        <PathRow
          name={name}
          initial={path}
          onCancel={() => setEditing(false)}
          onDone={(next) => {
            setEditing(false)
            if (next !== path) onSetPath?.(next)
          }}
        />
      ) : program.state === 'looking' ? (
        <CardRow label="PROGRAM" title={`Looking for ${name}…`} />
      ) : program.state === 'found' ? (
        <CardRow
          label="PROGRAM"
          title={program.path || 'Found'}
          mono={Boolean(program.path)}
          sub={program.version ?? (program.path ? null : 'The first one on your PATH.')}
        >
          {setPathButton}
        </CardRow>
      ) : program.state === 'not_found' ? (
        <CardRow label="PROGRAM" title="Not found" sub={program.message}>
          {setPathButton}
          {onInstallGuide && (
            <Button variant="ghost" size="row" onClick={onInstallGuide}>
              Install guide ↗
            </Button>
          )}
        </CardRow>
      ) : (
        <CardRow
          label="PROGRAM"
          title={
            program.state === 'failed'
              ? `${name} did not answer`
              : program.version
                ? `Version ${program.version} is too old`
                : 'This version is too old'
          }
          sub={program.message}
        >
          <Button variant="ghost" size="row" disabled={checking} onClick={onCheck}>
            Check now
          </Button>
          {setPathButton}
        </CardRow>
      )}
      {account && program.state === 'found' && (
        <CardRow
          label="ACCOUNT"
          title={
            account.state === 'signed_out'
              ? 'Not signed in'
              : account.state === 'signing_in'
                ? 'Finish signing in in the browser'
                : account.name
          }
          sub={
            account.state === 'signed_out' ? (
              accountActions.onLogIn ? 'Opens the browser. Orbital keeps no copy of the account.' : account.message
            ) : account.state === 'signing_in' ? (
              account.canReopen && accountActions.onOpenPage ? (
                <>
                  Didn’t open?{' '}
                  <button
                    type="button"
                    onClick={accountActions.onOpenPage}
                    className="cursor-pointer border-0 bg-transparent p-0 text-sky hover:text-sky-soft"
                  >
                    Open the page again
                  </button>
                </>
              ) : null
            ) : (
              [account.plan, 'more accounts in Profiles'].filter(Boolean).join(' · ')
            )
          }
        >
          <AccountButton account={account} actions={accountActions} />
        </CardRow>
      )}
    </div>
  )
}

/** canvas 84e: the label's column, what stands, and its buttons at the right end. */
const ROW = 'grid grid-cols-[118px_minmax(0,1fr)_auto] items-center gap-4 border-t border-line/8 py-[11px]'

function RowLabel({ children }: { children: ReactNode }) {
  return <span className="font-mono fs-10 tracking-[0.14em] text-ink-900/60">{children}</span>
}

function CardRow({ label, title, mono = false, sub, children }: {
  label: string
  title: string
  mono?: boolean
  sub?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className={ROW}>
      <RowLabel>{label}</RowLabel>
      <div className="min-w-0">
        <div data-selectable className={`${mono ? 'font-mono fs-12.5' : 'fs-13'} text-ink-100 [overflow-wrap:anywhere]`}>
          {title}
        </div>
        {sub && <div className="mt-[3px] fs-12 leading-[1.45] text-ink-900/80 [text-wrap:pretty]">{sub}</div>}
      </div>
      <div className="flex gap-[7px]">{children}</div>
    </div>
  )
}

function PathRow({ name, initial, onDone, onCancel }: {
  name: string
  initial: string
  onDone: (path: string) => void
  onCancel: () => void
}) {
  const [value, setValue] = useState(initial)
  return (
    <div className={ROW}>
      <RowLabel>PROGRAM</RowLabel>
      <div className="min-w-0">
        <Input
          aria-label={`Path of ${name}`}
          font="mono"
          size="sm"
          autoFocus
          spellCheck={false}
          placeholder="the first one on your PATH"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return
            e.preventDefault()
            onDone(value.trim())
          }}
          className="w-full"
        />
      </div>
      <div className="flex gap-[7px]">
        <Button variant="ghost" size="row" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="lit" size="row" onClick={() => onDone(value.trim())}>
          Done
        </Button>
      </div>
    </div>
  )
}
