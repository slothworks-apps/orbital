import { useState, type ReactNode } from 'react'
import type { ChatMessage, NoticeLevel } from '../lib/types'
import { ansiToHtml } from '../lib/highlight'
import { stampTime } from '../lib/format'
import { ContextReportLine } from './contextReport/ContextReportLine'

/**
 * Canvas 20c F's ramp: glyph and ink rise with urgency, and accent appears
 * only where there is something to do about it. No hue anywhere — amber and
 * red belong to the tags and the mode dots, and a notice borrowing one would
 * read as a failure of theirs.
 */
const LEVEL: Record<
  NoticeLevel,
  { label: string; glyph: string; glyphInk: string; labelInk: string; bodyInk: string }
> = {
  info: {
    label: 'INFO',
    glyph: '·',
    glyphInk: 'text-ink-900/50',
    labelInk: 'text-ink-900/50',
    bodyInk: 'text-ink-500/62',
  },
  notice: {
    label: 'NOTICE',
    glyph: '○',
    glyphInk: 'text-ink-400/85',
    labelInk: 'text-ink-500/70',
    bodyInk: 'text-ink-200/90',
  },
  suggestion: {
    label: 'SUGGESTION',
    glyph: '◇',
    glyphInk: 'text-accent',
    labelInk: 'text-accent/85',
    bodyInk: 'text-ink-200/90',
  },
  warning: {
    label: 'WARNING',
    glyph: '▲',
    glyphInk: 'text-ink-50',
    labelInk: 'text-ink-50',
    bodyInk: 'text-ink-100',
  },
}

/** Canvas 20c A/B: the CLI's own output ink, whatever level it arrived at. */
const OUTPUT_INK = 'text-ink-400/85'

/**
 * Canvas 20c B: "up to 8 lines render in full", longer output clips at 8 with
 * a fade and one link that grows the row in place. `max-h-[136px]` is those 8
 * lines at the body's own 11px / 1.55 — the number the artboard writes.
 */
const FOLD_AT = 8
const CLIPPED = 'max-h-[136px]'

/**
 * Box-drawing frames only join at the artboard's tighter leading, and only if
 * the lines are not reflowed — so output carrying them (or raw ANSI, which is
 * what `/status` used to arrive as on older CLIs) is set differently from
 * prose (canvas 20c D).
 */
const BOX_DRAWING = /[\u2500-\u257f]/
/** The introducer every ANSI control sequence starts with. */
const ANSI_CSI = '\u001b['

function isTerminalArt(text: string): boolean {
  return BOX_DRAWING.test(text) || text.includes(ANSI_CSI)
}

/**
 * The CLI's own voice in the transcript (canvas
 * `Feature - Transcript blocks` 20c; 20a for where it sits between messages).
 *
 * A line the CLI wrote itself: the output of a slash command it answered
 * locally (`/context`, `/usage`, `/mcp`, `/agents`), a hook's feedback, a
 * status banner. Not a turn — nothing here went to or came from the model —
 * so it gets neither the user's bubble nor the assistant's prose column, and
 * 20c gives it neither: full transcript width, mono body, dashed rules above
 * and below. A printout dropped between messages.
 *
 * Two headers, chosen by the one thing the data actually distinguishes
 * (domain `locally-answered-slash-commands`): a notice that NAMES a command
 * is that command's output and wears 20c A's `CLI` + command chip; one that
 * names none is a run message and wears 20c F's glyph + level. 20c E's rule
 * holds either way — the chip is absent rather than guessed.
 *
 * Verbatim, never markdown, for the same reason the command expansion in
 * `MessageView` is: this is terminal output, and its columns and blank lines
 * are the only structure it has. `/context` prints a pipe table that a
 * markdown renderer would reflow into something narrower and less readable;
 * `/usage` prints lines that markdown would join into a paragraph. ANSI
 * colour is decoded the same way a Bash tool result's is (`ansiToHtml`
 * escapes its input before colorizing).
 *
 * Folded rather than capped: 20c B replaces the bounded scroller this row
 * used to own, because the feature's acceptance list says no block in the
 * transcript owns a vertical scroller — the transcript scrolls, the row grows.
 */
export interface NoticeRowProps {
  message: ChatMessage
  /** What can be done about it, at the end of a one-line row: the live Stop hook notice's Cancel. */
  action?: ReactNode
  /** The session the row is in: what a `/context` report opens for. */
  sessionId?: string
  /** The phone's transcript: the report line is a touch target (canvas 70f). */
  phone?: boolean
}

export function NoticeRow({ message, action, sessionId = '', phone = false }: NoticeRowProps) {
  const [open, setOpen] = useState(false)
  const level = message.notice?.level ?? 'notice'
  const tone = LEVEL[level]
  // A `/context` answer with its report as data is drawn as one line that
  // opens the report (canvas `Feature - Context report` 70b) instead of the
  // printout. Read back from the file it names no command, but the report
  // says which it is.
  const report = message.notice?.contextReport
  // `Feature - Move session folder` 75e: Orbital's own printout, 20c A's
  // form under ORBITAL and a `move` chip, its body in the bright ink.
  const orbital = message.notice?.kind === 'move_failed' ? 'move' : undefined
  const command = orbital ?? message.notice?.command ?? (report ? '/context' : undefined)
  const text = report ? '' : (message.text ?? '')
  const lines = text.split('\n').length
  const boxed = isTerminalArt(text)
  const folded = lines > FOLD_AT && !open
  // Canvas 20c F: warning is the one level that leaves the dashed printout
  // for a solid box.
  const loud = level === 'warning'
  // Canvas 20c F draws a run message as ONE baseline-aligned line — glyph,
  // level, text. Only output that needs more than a line gets 20c A's header
  // over a body.
  const inline = !command && lines === 1 && !report
  const time = message.timestamp
    ? stampTime(Date.parse(message.timestamp))
    : null

  const identity = command ? (
    <>
      {orbital ? 'ORBITAL' : 'CLI'}
      {/* 20c A's chip: the command's own name, set at reading size and
          untracked so it stays a name rather than an eyebrow. */}
      <span className="inline-block rounded-[4px] border border-line/14 px-1.5 py-px fs-10.5 tracking-normal text-ink-100">
        {command}
      </span>
    </>
  ) : (
    <>
      <span aria-hidden className={`inline-block w-[10px] shrink-0 text-center ${tone.glyphInk}`}>
        {tone.glyph}
      </span>
      <span className={`shrink-0 ${tone.labelInk}`}>{tone.label}</span>
    </>
  )

  return (
    <div
      data-notice
      data-notice-level={level}
      className={[
        inline ? 'flex items-baseline gap-2' : report ? 'flex flex-col gap-1.5' : 'flex flex-col gap-[5px]',
        'font-mono',
        loud
          ? 'rounded-[8px] border border-ink-100/32 bg-ink-100/5 px-2.5 py-[7px]'
          : `border-y border-dashed px-[2px] ${inline ? 'py-[6px]' : 'pb-[9px] pt-2'} ${
              level === 'info'
                ? 'border-line/12'
                : 'border-line/16'
            }`,
      ].join(' ')}
    >
      {inline ? (
        <>
          <span className="flex shrink-0 items-baseline gap-2 fs-9.5 tracking-[0.14em]">
            {identity}
          </span>
          <span
            className={`min-w-0 flex-1 fs-11 leading-[1.5] ${tone.bodyInk}`}
            // Decoded the same way the stacked form's body is — a one-line
            // banner can still arrive coloured from an older CLI, and
            // `ansiToHtml` escapes its input before colorizing.
            dangerouslySetInnerHTML={{ __html: ansiToHtml(text) }}
          />
          {action && <span className="shrink-0 self-center">{action}</span>}
        </>
      ) : (
        <>
          <div
            className={`flex items-center gap-2 fs-9.5 tracking-[0.14em] ${
              command ? 'text-ink-900/55' : ''
            }`}
          >
            {identity}
            <span aria-hidden className="flex-1" />
            {/* 20c D marks ANSI output in the header's right slot, beside the
                time that already sits there. */}
            {command && (boxed || time) && (
              <span className="text-ink-900/55">
                {[boxed ? 'ANSI' : null, time].filter(Boolean).join(' · ')}
              </span>
            )}
          </div>
          {report ? (
            <ContextReportLine message={message} report={report} sessionId={sessionId} phone={phone} />
          ) : (
          <div className="relative">
            <pre
              className={[
                'm-0 fs-11',
                boxed
                  ? 'overflow-x-auto whitespace-pre leading-[1.3]'
                  : 'whitespace-pre-wrap leading-[1.55]',
                orbital ? 'text-ink-100' : command ? OUTPUT_INK : tone.bodyInk,
                folded ? `${CLIPPED} overflow-y-hidden` : '',
              ].join(' ')}
              // `ansiToHtml` escapes its input before colorizing, so no raw
              // markup from a command's stdout can reach the DOM.
              dangerouslySetInnerHTML={{ __html: ansiToHtml(text) }}
            />
            {folded && (
              <span
                aria-hidden
                className="pointer-events-none absolute inset-x-0 bottom-0 block h-[34px] bg-[linear-gradient(180deg,transparent,color-mix(in_oklab,_var(--color-panel-solid)_98%,_transparent))]"
              />
            )}
          </div>
          )}
        </>
      )}
      {lines > FOLD_AT && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="cursor-pointer self-start font-mono fs-10 text-sky/85 focus:outline-none"
        >
          {open ? '▴ show less' : `▾ show all ${lines} lines`}
        </button>
      )}
    </div>
  )
}
