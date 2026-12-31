import { isAutoCompactCommand } from '@orbital/shared/autoCompact'
import { FOLDER_MISSING_MESSAGE } from '@orbital/shared/relocation'
import { composerPlaceholderFor } from '../lib/decisionCard'
import { isMcpCommand } from '../lib/mcp'
import type { ComposerTarget } from '../lib/questionCard'
import { NO_MCP_LINE, NO_REWIND_LINE, providerRefusalIn, refusesAutoCompact } from '../lib/providerRefusal'
import { isRewindCommand } from '../lib/rewind'
import { formatResetAt } from '../lib/limits'
import type { ApiSession, LimitWait, PendingDecision } from '../lib/types'
import type { SessionSetup } from '@orbital/shared/worktree'
import { setupComposer } from '../lib/setup'
import { reasonPlaceholder } from '../store/denial'
import type { Toast } from '../store/store'

/**
 * The pure part of the session screen's footer (spec 2026-10-02-mobile-app-design
 * § 6.1, § 6.3; canvas 9b, 9c, 9p): which of its three forms it takes, and what
 * the composer's empty field says.
 */

/** The name the locked line uses when the pairing never learnt the Mac's. */
export const UNNAMED_MAC = 'Your Mac'

export type FooterMode = { kind: 'asleep'; macName: string } | { kind: 'terminal' } | { kind: 'composer' }

/**
 * The Mac asleep locks every session, whoever started it (9p "MAC OFFLINE ·
 * LOCKED"); a live terminal session has no composer on the phone (9p "TERMINAL
 * SESSION · NO COMPOSER"); everything else gets the composer.
 */
export function footerMode(input: { offline: boolean; macName: string | null; readOnly: boolean }): FooterMode {
  if (input.offline) return { kind: 'asleep', macName: input.macName ?? UNNAMED_MAC }
  if (input.readOnly) return { kind: 'terminal' }
  return { kind: 'composer' }
}

/**
 * The placeholder, and whether the well wears the answering accent. While a
 * decision is parked the composer is its escape hatch (§ 6.3) and says so; a
 * question card that has been sent no longer is, so it falls through. A card
 * showing its review takes no words: the message waits until the answers are
 * sent (canvas 9i C).
 * Then a gate's Reopen (canvas 10b `gComposerPh`) names the step the message
 * goes to, and a limit wait (canvas 10k) says the message waits for the reset
 * (spec 2026-10-05-mobile-next § 1, § 5).
 */
export function composerPlaceholder(input: {
  pending: PendingDecision | undefined
  /** What the text would do on a pending question card (`questionComposerTarget`). */
  target: ComposerTarget | null
  ended: boolean
  /** The step a Reopen left to the user (1-based), or null. */
  reopenStep?: number | null
  limitWait?: Pick<LimitWait, 'resetsAt'> | null
  /** A worktree launch not started yet: what is written is queued (canvas 66d). */
  setup?: Pick<SessionSetup, 'phase'> | null
  now?: number
  /** The provider's name while the place for a reason is offered after a denial (canvas 84d). */
  tellWhy?: string | null
  /** The provider's name, which a reply goes to; Claude's while left out. */
  provider?: string
  /** It leads a crew: what is written goes to the lead, not to its members. */
  leads?: boolean
}): { text: string; answering: boolean } {
  const { pending, target } = input
  if (input.tellWhy) return { text: reasonPlaceholder(input.tellWhy), answering: true }
  if (pending?.kind === 'question') {
    if (target?.kind === 'question') {
      const { header } = target.question
      return target.changing
        ? { text: `Change ${header} in your own words…`, answering: true }
        : { text: `Answer ${header}, or pick an option above…`, answering: true }
    }
    if (target?.kind === 'review') {
      const answers = pending.input.questions.length === 1 ? 'answer' : 'answers'
      return { text: `Message after sending the ${answers}…`, answering: false }
    }
  } else if (pending) {
    return { text: composerPlaceholderFor(pending.kind), answering: true }
  }
  if (input.reopenStep != null) return { text: `What should change in step ${input.reopenStep}?`, answering: false }
  if (input.setup && input.setup.phase !== 'ready') return { text: setupComposer(input.setup).placeholder, answering: false }
  if (input.limitWait) {
    return { text: `Queue a message for ${formatResetAt(input.limitWait.resetsAt, input.now)}…`, answering: false }
  }
  if (input.leads && !input.ended) return { text: 'Message the lead…', answering: false }
  return { text: input.ended ? 'Continue conversation…' : `Reply to ${input.provider ?? 'Claude'}…`, answering: false }
}

/**
 * The line beside Send while a view waits on the user (canvas `Feature -
 * Views` 69e, WAITING FOR YOU): a message written now answers the view
 * (spec 2026-11-18-generated-views-design § The bridge). Null for any other
 * decision, or none.
 */
export function viewWaitingHint(pending: PendingDecision | undefined): string | null {
  if (pending?.kind !== 'view') return null
  return `${pending.title.trim() || 'The view'} is waiting · ⏎ sends this as your answer`
}

/** The reopened composer's line beside Send (canvas 10b, third phone). */
export function reopenHint(step: number): string {
  return `to step ${step} · stays a gate`
}

// The composer's error line (spec § 6.1). Copy provisional until the canvas words it.

/** What the line says when `/rewind` or `/mcp` is sent from the phone. */
export const DESKTOP_COMMAND_LINE = 'Needs the desktop app.'
/** The same for `/autocompact`, which a setting on the computer stands in for. */
const AUTO_COMPACT_PHONE_LINE = 'Set this in Settings on your computer.'
/** A photo that failed for any reason but a cancel or a refused permission. */
export const PHOTO_FAILED_LINE = "Couldn't take that photo."

/**
 * Orbital's own commands, which open desktop UI the phone does not have
 * (rewind's pick mode, the MCP dialog). Sent raw, the Mac would refuse them.
 * `/autocompact` is one too, on a Mac that has the setting in its place
 * (`refusesAutoCompact`).
 * `/compact` is not: it goes to the Mac, as on the desktop.
 */
export function isDesktopCommand(text: string, session?: Pick<ApiSession, 'compactWindow'>): boolean {
  return isRewindCommand(text) || isMcpCommand(text) || refusesAutoCompact(text, session)
}

/** What the line says to one of them: that the desktop has it, or, as the desktop does, that this session has none. */
export function desktopCommandLine(text: string, has: { rewind: boolean; mcp: boolean }): string {
  if (isAutoCompactCommand(text)) return AUTO_COMPACT_PHONE_LINE
  if (isRewindCommand(text)) return has.rewind ? DESKTOP_COMMAND_LINE : NO_REWIND_LINE
  return has.mcp ? DESKTOP_COMMAND_LINE : NO_MCP_LINE
}

/** The route codes the phone can meet, in words; any other reads as its code. */
const ERROR_WORDS: Readonly<Record<string, string>> = {
  local_command: 'That command needs the desktop app.',
  terminal_session: 'This session is live in a terminal.',
  folder_missing: FOLDER_MISSING_MESSAGE,
}

/** A `TunnelError`'s message when the Mac could not be reached. */
const TUNNEL_DOWN = /^tunnel (lost|offline|timeout)$/

/**
 * An error as the phone shows it. A route's `ApiError` message is its JSON
 * body, `{ error: <code> }`; a dropped tunnel names the Mac; anything else is
 * shown as it came.
 */
export function humanizeError(message: string, macName: string | null): string {
  if (TUNNEL_DOWN.test(message.trim())) return `${macName ?? UNNAMED_MAC} is unreachable — try again.`
  let body: unknown
  try {
    body = JSON.parse(message)
  } catch {
    return message
  }
  const code = typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined
  if (typeof code !== 'string' || !code) return message
  return providerRefusalIn(message) ?? ERROR_WORDS[code] ?? code.replace(/_/g, ' ')
}

/**
 * The message of a store toast the phone's composer line takes over: an
 * error a request of this client raised (a send, an answer, a verdict). A
 * record arriving on the errors topic (`source: 'log'`) is the Mac's, not a
 * failure of anything done here, and is left alone.
 */
export function phoneError(toast: Toast | null): string | null {
  return toast?.kind === 'error' && toast.source !== 'log' ? toast.message : null
}
