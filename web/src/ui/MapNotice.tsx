import type { ReactNode } from 'react'

/**
 * The notice toast's card on the desktop (canvas `Feature - Notice toast` 1a,
 * 1c): a mono label, ×, the message, and its actions on one row at the right
 * end. Never a modal and never a system notification; it blocks nothing
 * outside its own box and nothing makes it go by itself. Where it sits, the
 * dots above it and the fade between messages are `MapNoticeHost`'s.
 *
 * A message with states (canvas `Feature - App update`) may leave × out of
 * the ones that cannot be closed; the head row keeps its height without it,
 * so the swap between states moves nothing.
 */
export function MapNotice({
  label,
  closeLabel = "Dismiss. This message won't come back",
  closeTitle = "Dismiss · won't show again",
  onClose,
  actions,
  children,
}: {
  /** The mono header, e.g. `NOTIFICATIONS · OFF`. */
  label: string
  /** What × says to a screen reader. */
  closeLabel?: string
  /** What × says on hover. */
  closeTitle?: string
  /** Without it there is no ×. */
  onClose?: () => void
  /** The buttons, secondary first: the row ends with the primary. */
  actions?: ReactNode
  children: ReactNode
}) {
  return (
    // 1a: 540 wide, 14/14/14/20 padding, 12 radius, the .16 hairline over a
    // near-opaque fill, its drop shadow and top glint, a 12 px blur.
    <div
      role="status"
      aria-label={label}
      className="flex w-full flex-col gap-2.5 rounded-[12px] border border-line/16 bg-panel/96 py-3.5 pl-5 pr-3.5 text-left shadow-[0_18px_50px_color-mix(in_oklab,_var(--color-shadow)_55%,_transparent),inset_0_1px_0_color-mix(in_oklab,_var(--color-highlight)_5%,_transparent)] backdrop-blur-[12px]"
    >
      {/* `Feature - App update`: the head row is 28 tall, × or not. */}
      <div className="flex min-h-7 items-center gap-2">
        <span className="flex-1 font-mono fs-10 tracking-[0.18em] text-ink-900/65">{label}</span>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label={closeLabel}
            title={closeTitle}
            className="grid h-7 w-7 place-items-center rounded-[7px] fs-16 text-ink-900/65 transition-colors hover:bg-line/8 hover:text-ink-100"
          >
            ×
          </button>
        )}
      </div>
      {children}
      {actions && <div className="flex items-center justify-end gap-1.5 pr-1.5 pt-0.5">{actions}</div>}
    </div>
  )
}

/** A message's sentence (1a): 14 px at 1.5, 10 px clear of the right edge. */
export function MapNoticeText({ children }: { children: ReactNode }) {
  return <p className="pr-2.5 fs-14 leading-[1.5] text-ink-400/94 [text-wrap:pretty]">{children}</p>
}

/**
 * A download's progress (canvas `Feature - App update`, Downloading): a 2 px
 * line in neutral ink — never the accent — and the readout beside it. The
 * only thing in the toast that moves after it has faded in.
 */
export function MapNoticeProgress({ percent, readout }: { percent: number; readout: string }) {
  return (
    <div className="flex items-center gap-3 pb-1 pr-2.5">
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-0.5 flex-1 overflow-hidden rounded-[1px] bg-line/12"
      >
        <div className="h-full bg-ink-400/80" style={{ width: `${percent}%` }} />
      </div>
      <span className="min-w-[92px] flex-none text-right font-mono fs-10.5 tracking-[0.04em] text-ink-900/65">
        {readout}
      </span>
    </div>
  )
}

/**
 * A message's lines (1a, the changelog kind): 5 apart, each after a muted
 * dash, 14 px at 1.45, 10 px clear of the right edge.
 */
export function MapNoticeList({ items }: { items: readonly string[] }) {
  return (
    <ul className="flex flex-col gap-[5px] pr-2.5">
      {items.map((item, i) => (
        <li key={i} className="flex gap-2.5 fs-14 leading-[1.45] text-ink-400/94">
          <span aria-hidden className="flex-none text-ink-900/55">
            –
          </span>
          <span className="[text-wrap:pretty]">{item}</span>
        </li>
      ))}
    </ul>
  )
}

/**
 * Set in mono inside a message's sentence (canvas `Feature - Claude Code
 * update` 82b): a version or a pair of them, 13 px in the bright ink, never
 * broken across lines.
 */
export function MapNoticeMono({ children }: { children: ReactNode }) {
  return <span className="whitespace-nowrap font-mono fs-13 text-ink-100">{children}</span>
}

/**
 * How to do what a message is about (82b): a quieter line, then a command to
 * run, then what happened once its action was taken. 7 apart, 10 px clear
 * of the right edge like the sentence above it.
 */
export function MapNoticeHow({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-[7px] pr-2.5">{children}</div>
}

/** The line above a command (82b): 12.5 px at 1.5 in the muted ink. */
export function MapNoticeCaption({ children }: { children: ReactNode }) {
  return <p className="fs-12.5 leading-[1.5] text-ink-900/75 [text-wrap:pretty]">{children}</p>
}

/**
 * A command to run (82b): a well with a `$` that is not part of what is
 * selected or copied, mono 12.5 at 1.6. It wraps at its spaces and breaks a
 * word only when the word is longer than the line: never scrolled, cut or
 * ellipsized, so what is read is what gets copied.
 */
export function MapNoticeCommand({ command }: { command: string }) {
  return (
    <div className="flex items-start gap-[9px] rounded-lg border border-line/14 bg-space/60 px-3 py-[9px] font-mono fs-12.5 leading-[1.6] text-ink-100">
      <span aria-hidden className="flex-none select-none text-ink-900/45">
        $
      </span>
      <CommandWords command={command} />
    </div>
  )
}

/**
 * A command's text inside its well (82b, 82c): it wraps between words only —
 * a word moves to the next line whole, hyphens and all — and a word breaks
 * only when it is longer than the line by itself.
 */
export function CommandWords({ command }: { command: string }) {
  const words = command.split(' ')
  return (
    <span data-selectable className="min-w-0 flex-1 whitespace-pre-wrap">
      {words.map((word, i) => (
        <span key={i}>
          <span className="inline-block max-w-full whitespace-normal align-top [overflow-wrap:anywhere]">{word}</span>
          {i < words.length - 1 ? ' ' : ''}
        </span>
      ))}
    </span>
  )
}

/** What a message's action did (82b): one mono line, 10.5 px. */
export function MapNoticeReceipt({ children }: { children: ReactNode }) {
  return <p className="font-mono fs-10.5 text-ink-900/70">{children}</p>
}
