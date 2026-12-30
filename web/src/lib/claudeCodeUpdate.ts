/**
 * A newer Claude Code is out, in words: what the map's CLAUDE CODE message
 * says in each state and what the `claude-code` line of the Settings sidebar
 * says (canvas `Feature - Claude Code update` 82a–82c; spec
 * 2026-12-29-claude-code-update-notice-design). Orbital tells; the user
 * updates.
 *
 * The server writes what it found to settings
 * (`server/src/claudeCodeUpdate/service.ts`, the same keys); the one key
 * written from here is the version the user ended the message for.
 */

export const CLAUDE_CODE_VERSION_KEY = 'claude_code_version'
/** The newer release of this install's channel; empty when there is none. */
export const CLAUDE_CODE_NEWER_KEY = 'claude_code_newer'
/** The command that updates this install; empty when Orbital cannot tell how it was installed. */
export const CLAUDE_CODE_COMMAND_KEY = 'claude_code_update_command'
export const CLAUDE_CODE_INSTALL_KEY = 'claude_code_install'
export const CLAUDE_CODE_CHECKED_AT_KEY = 'claude_code_checked_at'
export const CLAUDE_CODE_CHECK_FAILED_KEY = 'claude_code_check_failed'
/** The version whose message ended with × or Done: it never comes back for it. */
export const CLAUDE_CODE_SKIPPED_KEY = 'claude_code_skipped'

/** Claude Code's setup page, where every way to install and update it is described. */
export const CLAUDE_CODE_SETUP_URL = 'https://code.claude.com/docs/en/setup'

type Settings = Record<string, string | undefined>

/** What the server knows about the Claude Code it runs. */
export interface ClaudeCodeUpdate {
  /** The installed version; empty when it cannot be read. */
  installed: string
  /** The newer release; empty when the install is current, or nothing is known. */
  newer: string
  /** One line for the user's shell; empty when there is none to give. */
  command: string
  /** `brew`, `native`, `npm` or `unknown`; empty before the first look. */
  install: string
  /** When the registry last answered, ms; null before it ever did. */
  checkedAt: number | null
  /** The last check got no answer. */
  failed: boolean
  skipped: string
}

export function claudeCodeUpdateOf(settings: Settings): ClaudeCodeUpdate {
  const checkedAt = Number(settings[CLAUDE_CODE_CHECKED_AT_KEY])
  return {
    installed: settings[CLAUDE_CODE_VERSION_KEY] ?? '',
    newer: settings[CLAUDE_CODE_NEWER_KEY] ?? '',
    command: settings[CLAUDE_CODE_COMMAND_KEY] ?? '',
    install: settings[CLAUDE_CODE_INSTALL_KEY] ?? '',
    checkedAt: Number.isFinite(checkedAt) && checkedAt > 0 ? checkedAt : null,
    failed: settings[CLAUDE_CODE_CHECK_FAILED_KEY] === 'true',
    skipped: settings[CLAUDE_CODE_SKIPPED_KEY] ?? '',
  }
}

/** Whether the message is due: a newer release the user has not ended the message for. */
export function claudeCodeNoticeDue(update: ClaudeCodeUpdate): boolean {
  return update.installed !== '' && update.newer !== '' && update.newer !== update.skipped
}

/**
 * The message's states (82b): `available`; `copied` and `opened` once its
 * one action was taken, where it stays so the command can still be read;
 * `installed` when the version changed under a message already on screen.
 */
export type ClaudeCodeNoticeStep = 'available' | 'copied' | 'opened' | 'installed'

export interface ClaudeCodeNoticeContent {
  /** The mono head. */
  label: string
  /** The sentence, around the versions it sets in mono. */
  before: string
  versions: string
  after: string
  /** The line above the command, or the one that says why there is none; absent once installed. */
  caption?: string
  /** The command, absent when there is none to give. */
  command?: string
  /** The mono line under the command once the action was taken. */
  receipt?: string
  primary: string
  secondary?: string
  /** What × says. */
  close: string
}

/**
 * One state of the message. `was` is the version installed when the message
 * came up, `newer` the release it is about; `wsl` names the distribution
 * when the server, and so Claude Code, runs inside WSL.
 */
export function claudeCodeNoticeContent(o: {
  step: ClaudeCodeNoticeStep
  was: string
  newer: string
  command: string
  wsl: string | null
}): ClaudeCodeNoticeContent {
  if (o.step === 'installed') {
    return {
      label: `CLAUDE CODE · ${o.newer} INSTALLED`,
      before: 'Claude Code ',
      versions: o.newer,
      after: ` is installed. New sessions use it; sessions already running keep ${o.was} until they restart.`,
      primary: 'OK',
      close: 'Dismiss',
    }
  }
  const taken = o.step === 'copied' || o.step === 'opened'
  const caption = !o.command
    ? 'Orbital can’t tell how Claude Code was installed here, so there is no command to copy.'
    : o.wsl
      ? `Claude Code runs in WSL on this PC. Run this in the WSL shell (${o.wsl}), not in PowerShell:`
      : 'Orbital doesn’t update it. Run this in a terminal:'
  return {
    label: `CLAUDE CODE · ${o.newer}`,
    before: 'A newer Claude Code is out: ',
    versions: `${o.was} → ${o.newer}`,
    after: '. New models and options show up in Orbital once you update it.',
    caption,
    command: o.command || undefined,
    receipt:
      o.step === 'copied'
        ? `✓ Copied as one line. New sessions use ${o.newer} once it’s installed.`
        : o.step === 'opened'
          ? '✓ Opened the setup page in your browser.'
          : undefined,
    primary: taken ? 'Done' : o.command ? 'Copy command' : 'Installation guide ↗',
    secondary: o.step === 'copied' ? 'Copy again' : undefined,
    close: `Skip ${o.newer} · this message won’t come back for it`,
  }
}

const INSTALLED_WITH: Record<string, string> = {
  brew: 'installed with Homebrew',
  native: 'native installer',
  npm: 'installed with npm',
  unknown: 'install method unknown',
}

/** `today 14:20`, `yesterday 18:40`, `12 Dec 18:40`: when the registry last answered. */
export function checkedWhen(at: number, now: number): string {
  const day = (ms: number) => {
    const d = new Date(ms)
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  }
  const days = Math.round((day(now) - day(at)) / 86_400_000)
  const clock = new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
  if (days <= 0) return `today ${clock}`
  if (days === 1) return `yesterday ${clock}`
  return `${new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short' })} ${clock}`
}

export interface ClaudeCodeFoot {
  /** `→ 2.1.358` after the installed version; absent when it is current. */
  arrow?: string
  /** The command to copy, when a newer release has one. */
  command?: string
  /** A newer release with no command: the setup page is linked instead. */
  setupLink: boolean
  /** The command belongs in the WSL shell. */
  wsl: boolean
  /** `latest · checked today 14:20`; absent before the registry ever answered. */
  checked?: string
  /** The row's tooltip: how often Orbital checks, and how Claude Code was installed. */
  tip?: string
}

/** What the Settings sidebar's `claude-code` line adds to the version (82c). */
export function claudeCodeFoot(update: ClaudeCodeUpdate, o: { wsl: boolean; now: number }): ClaudeCodeFoot {
  // Nothing was ever looked at (development, no CLI): the line says the version and no more.
  if (!update.install) return { setupLink: false, wsl: false }
  const newer = update.newer !== ''
  const when = update.checkedAt === null ? null : `checked ${checkedWhen(update.checkedAt, o.now)}`
  return {
    arrow: newer ? `→ ${update.newer}` : undefined,
    command: newer && update.command ? update.command : undefined,
    setupLink: newer && !update.command,
    wsl: newer && !!update.command && o.wsl,
    // "latest" is a claim only a check that worked can make.
    checked: when === null ? undefined : newer || update.failed ? when : `latest · ${when}`,
    tip: `Orbital checks at launch and every few hours · ${INSTALLED_WITH[update.install] ?? INSTALLED_WITH.unknown}`,
  }
}
