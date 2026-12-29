import type { ReactNode } from 'react'
import { providerNameOf } from '@orbital/shared/providers'
import type { SenderSession } from '@orbital/shared/sessionMessages'
import { openSession } from '../lib/openSession'
import { isPhone } from '../lib/platform'
import { useOrbital } from '../store/store'
import { SessionTagDot } from './SessionLink'

/**
 * A user turn another session sent (canvas 84d FROM ANOTHER SESSION): the
 * full width and no tint, since the user did not write it, with the sender on
 * top. The head opens the sender.
 */
export function FromSessionBlock({
  sender,
  rewindMark,
  waiting = false,
  children,
}: {
  sender: SenderSession
  /** Pick mode, as on the user's own bubble (canvas 27a). */
  rewindMark?: 'target' | 'active'
  /** Not delivered yet: a hook holds the session (canvas `Feature - Stop hook` 1a). */
  waiting?: boolean
  children: ReactNode
}) {
  const held = useOrbital((s) => sender.id in s.sessions)
  const title = useOrbital((s) => s.sessions[sender.id]?.title) ?? sender.title
  // As the client sees it: the sender may run on the very device this is.
  const device = useOrbital((s) => s.sessions[sender.id]?.machine?.name) ?? (held ? undefined : sender.machine?.name)
  return (
    <div
      data-from-session={sender.id}
      className={[
        'w-full overflow-hidden rounded-[10px] border transition-[border-color,box-shadow] duration-150',
        waiting ? 'border-dashed' : 'bg-line/7',
        rewindMark === 'active' ? 'border-accent/80 ring-[3px] ring-accent/14' : 'border-line/20',
      ].join(' ')}
    >
      <button
        type="button"
        title={`Open ${title}`}
        onClick={() => openSession(sender.id)}
        className={[
          'flex w-full cursor-pointer items-center gap-2 border-b border-line/12 px-3 text-left font-mono fs-10.5 text-ink-900/85 hover:bg-line/6',
          isPhone() ? 'min-h-11' : 'py-[7px]',
        ].join(' ')}
      >
        <span className="flex-none">from</span>
        <SessionTagDot hue={sender.tag?.hue ?? null} />
        <span className="min-w-0 truncate text-ink-100">{title}</span>
        <span className="flex-none">{providerNameOf(sender.provider, sender.providerName)}</span>
        {device && <span className="min-w-0 truncate">on {device}</span>}
        <span aria-hidden className="flex-1" />
        <span className="flex-none text-sky">open ↗</span>
      </button>
      <div className="flex flex-col items-start gap-2 px-3 pb-[11px] pt-[9px]">{children}</div>
    </div>
  )
}
