import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import { api } from '../lib/api'
import {
  CLAUDE_CODE_SETUP_URL, CLAUDE_CODE_SKIPPED_KEY, claudeCodeNoticeContent, claudeCodeNoticeDue, claudeCodeUpdateOf,
  type ClaudeCodeNoticeStep,
} from '../lib/claudeCodeUpdate'
import { copyToClipboard } from '../lib/clipboard'
import { wslDistro } from '../lib/platform'
import { useMapNotices } from '../store/mapNotices'
import { useOrbital } from '../store/store'
import { Button } from '../ui/Button'
import {
  MapNotice, MapNoticeCaption, MapNoticeCommand, MapNoticeHow, MapNoticeMono, MapNoticeReceipt, MapNoticeText,
} from '../ui/MapNotice'

/**
 * A newer Claude Code is out: the notice toast's CLAUDE CODE kind (canvas
 * `Feature - Claude Code update` 82a, 82b; spec
 * 2026-12-29-claude-code-update-notice-design). Once per version: both
 * versions, the command for this installation and Copy command. Copying
 * does not end it — the command stays in view while it is pasted — Done
 * and × do, for that version for good. Orbital never runs the update.
 *
 * The server finds the newer release and writes it to settings; this draws
 * it. If the version changes while the message is on screen, it says so in
 * place; one still waiting in the queue drops out unseen.
 */

const CLAUDE_CODE_NOTICE_ID = 'claude-code-update'

interface ClaudeCodeNoticeState {
  /** The release the message on screen is about, and the version installed when it came up; null until it shows. */
  seen: { newer: string; was: string } | null
  step: ClaudeCodeNoticeStep
}

const useClaudeCodeNotice = create<ClaudeCodeNoticeState>()(() => ({ seen: null, step: 'available' }))

/**
 * Keeps the message in the map's queue while a newer release is due, and
 * after it was installed under a message already seen, until OK. Mounted by
 * `App`.
 */
export function useClaudeCodeUpdateNotice(): void {
  const loaded = useOrbital((s) => s.settingsLoaded === true)
  const installed = useOrbital((s) => claudeCodeUpdateOf(s.settings).installed)
  const newer = useOrbital((s) => claudeCodeUpdateOf(s.settings).newer)
  const due = useOrbital((s) => claudeCodeNoticeDue(claudeCodeUpdateOf(s.settings)))
  const seen = useClaudeCodeNotice((s) => s.seen)
  // The release on screen is the one now installed: the message says so and waits for OK.
  const caughtUp = seen !== null && installed === seen.newer
  useEffect(() => {
    if (!loaded) return
    const notices = useMapNotices.getState()
    if (caughtUp) {
      useClaudeCodeNotice.setState({ step: 'installed' })
      notices.push({ id: CLAUDE_CODE_NOTICE_ID, kind: 'claude-code', Body: ClaudeCodeNotice })
    } else if (due) {
      // A still newer release takes the message over from its first state.
      if (seen && seen.newer !== newer) useClaudeCodeNotice.setState({ seen: null, step: 'available' })
      notices.push({ id: CLAUDE_CODE_NOTICE_ID, kind: 'claude-code', Body: ClaudeCodeNotice })
    } else {
      notices.dismiss(CLAUDE_CODE_NOTICE_ID)
      useClaudeCodeNotice.setState({ seen: null, step: 'available' })
    }
  }, [loaded, due, caughtUp, newer, seen])
}

function ClaudeCodeNotice({ close }: { close: () => void }) {
  const settings = useOrbital((s) => s.settings)
  const update = useMemo(() => claudeCodeUpdateOf(settings), [settings])
  const seen = useClaudeCodeNotice((s) => s.seen)
  const step = useClaudeCodeNotice((s) => s.step)
  // What it showed when it came up stays what it is about, whatever the server learns next.
  useEffect(() => {
    const state = useClaudeCodeNotice.getState()
    if (state.seen === null && update.newer) {
      useClaudeCodeNotice.setState({ seen: { newer: update.newer, was: update.installed } })
    }
  }, [update.newer, update.installed])

  const about = seen ?? { newer: update.newer, was: update.installed }
  const shown = claudeCodeNoticeContent({ step, ...about, command: update.command, wsl: wslDistro() })

  // × or Done: never again for this release. A failed write costs the message once more, not an error.
  const end = () => {
    if (step !== 'installed') {
      useOrbital.setState((state) => ({ settings: { ...state.settings, [CLAUDE_CODE_SKIPPED_KEY]: about.newer } }))
      api.patchSettings({ [CLAUDE_CODE_SKIPPED_KEY]: about.newer }).catch(() => {})
    }
    useClaudeCodeNotice.setState({ seen: null, step: 'available' })
    close()
  }
  const copy = () => {
    void copyToClipboard(update.command)
    useClaudeCodeNotice.setState({ step: 'copied' })
  }
  const primary = () => {
    if (step !== 'available') return end()
    if (update.command) return copy()
    window.open(CLAUDE_CODE_SETUP_URL, '_blank', 'noopener')
    useClaudeCodeNotice.setState({ step: 'opened' })
  }

  return (
    <MapNotice
      label={shown.label}
      onClose={end}
      closeLabel={shown.close}
      closeTitle={shown.close}
      actions={
        <>
          {shown.secondary && (
            <Button variant="quiet" size="notice-link" onClick={copy}>
              {shown.secondary}
            </Button>
          )}
          <Button variant="lit" size="notice" onClick={primary}>
            {shown.primary}
          </Button>
        </>
      }
    >
      <MapNoticeText>
        {shown.before}
        <MapNoticeMono>{shown.versions}</MapNoticeMono>
        {shown.after}
      </MapNoticeText>
      {shown.caption && (
        <MapNoticeHow>
          <MapNoticeCaption>{shown.caption}</MapNoticeCaption>
          {shown.command && <MapNoticeCommand command={shown.command} />}
          {shown.receipt && <MapNoticeReceipt>{shown.receipt}</MapNoticeReceipt>}
        </MapNoticeHow>
      )}
    </MapNotice>
  )
}
