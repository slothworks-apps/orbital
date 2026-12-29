import { useState } from 'react'
import { copyToClipboard } from '../lib/clipboard'
import type { SigningIn } from '../lib/profileAccount'

const LINK = 'cursor-pointer border-0 bg-transparent p-0 text-sky hover:text-sky-soft'

/** Under `signingInTitle`: how a running login goes on (canvas 84e): the page once more or a code instead of it, or the code to type in. */
export function SignInNote({ account, onOpenPage, onUseCode }: { account: SigningIn; onOpenPage?: () => void; onUseCode?: () => void }) {
  const [copied, setCopied] = useState(false)
  const { code, from } = account
  if (from !== null) return <>It is finished there; this updates by itself.</>
  if (code !== null) {
    return (
      <>
        Type <span data-selectable className="font-mono text-ink-100">{code}</span>{' '}
        <button type="button" onClick={() => void copyToClipboard(code).then(setCopied)} className={LINK}>
          {copied ? 'copied' : 'copy'}
        </button>{' '}
        on{' '}
        <button type="button" onClick={onOpenPage} className={LINK}>
          the sign-in page ↗
        </button>
      </>
    )
  }
  if (!onOpenPage) return null
  return (
    <>
      Didn’t open?{' '}
      <button type="button" onClick={onOpenPage} className={LINK}>
        Open the page again
      </button>
      {onUseCode && (
        <>
          {' '}·{' '}
          <button type="button" onClick={onUseCode} title="For a browser on another computer than this Orbital" className={LINK}>
            Use a code instead
          </button>
        </>
      )}
    </>
  )
}
