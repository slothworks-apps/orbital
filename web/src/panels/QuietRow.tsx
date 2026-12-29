import { useState, type ReactNode } from 'react'
import { isPhone } from '../lib/platform'

/**
 * One line about something that happened between the messages: a request
 * denied, a message sent to another session (canvas 84d CODEX · AFTER DENY,
 * SENT TO ANOTHER SESSION). `body` is the whole of what the line cuts: a
 * press on the line unfolds it.
 */
export function QuietRow({
  glyph,
  title,
  children,
  action,
  body,
  mono = false,
  label,
}: {
  glyph: string
  title: string
  /** What follows the title's dot; shortened to the line. */
  children: ReactNode
  /** At the end of the line, with a press of its own. */
  action?: ReactNode
  body?: string
  /** The body is a command, not words. */
  mono?: boolean
  /** The line's accessible name. */
  label: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <div data-quiet-row className="overflow-hidden rounded-[8px] border border-line/10 bg-space/45">
      <div className="relative">
        {body && (
          // Under the line rather than around it: a button cannot hold the action's.
          <button
            type="button"
            aria-label={label}
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className="absolute inset-0 h-full w-full hover:bg-ink-50/5"
          />
        )}
        <div
          className={[
            'pointer-events-none relative flex items-center gap-[9px] whitespace-nowrap px-3 font-mono fs-11.5 text-ink-900/75',
            isPhone() ? 'min-h-11' : 'min-h-[28px]',
          ].join(' ')}
        >
          <span aria-hidden className="fs-9">
            {glyph}
          </span>
          <span className="flex-none text-ink-100">{title}</span>
          <span aria-hidden className="flex-none">
            ·
          </span>
          <span className="flex min-w-0 flex-1 items-center gap-[9px]">{children}</span>
          {action && <span className="pointer-events-auto flex-none">{action}</span>}
        </div>
      </div>
      {open && body && (
        <div
          data-selectable
          className={[
            'whitespace-pre-wrap border-t border-line/8 px-3 pb-2.5 pt-2 leading-[1.5] text-ink-100/92 [overflow-wrap:anywhere]',
            mono ? 'font-mono fs-11.5' : 'fs-12.5',
          ].join(' ')}
        >
          {body}
        </div>
      )}
    </div>
  )
}
