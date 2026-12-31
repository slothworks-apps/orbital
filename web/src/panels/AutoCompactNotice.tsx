import { useEffect } from 'react'
import {
  AUTO_COMPACT_CLAUDE, AUTO_COMPACT_FULL, AUTO_COMPACT_KEY, AUTO_COMPACT_NOTICE_ENDED, AUTO_COMPACT_NOTICE_KEY,
  AUTO_COMPACT_NOTICE_PENDING, parseAutoCompact,
} from '@orbital/shared/autoCompact'
import { api } from '../lib/api'
import { recordError, reportError } from '../lib/errors'
import { useMapNotices } from '../store/mapNotices'
import { openSettingsSection, useOrbital } from '../store/store'
import { Button } from '../ui/Button'
import { MapNotice, MapNoticeText } from '../ui/MapNotice'

/**
 * Says once, on an install from before it, that Claude Code now compacts
 * sooner and Orbital keeps the full window (spec
 * 2026-12-30-auto-compact-window-design § The message). × keeps it too.
 */

const NOTICE_ID = 'auto-compact'

function isDue(s: { settings: Record<string, string> }): boolean {
  return (
    s.settings[AUTO_COMPACT_NOTICE_KEY] === AUTO_COMPACT_NOTICE_PENDING &&
    parseAutoCompact(s.settings[AUTO_COMPACT_KEY]) === AUTO_COMPACT_FULL
  )
}

/** Queues the message while it is pending and the window is still the default. Mounted by `App`. */
export function useAutoCompactNotice(): void {
  const due = useOrbital(isDue)
  useEffect(() => {
    const notices = useMapNotices.getState()
    if (due) notices.push({ id: NOTICE_ID, kind: 'changelog', Body: AutoCompactNotice })
    else if (notices.queue[0]?.id !== NOTICE_ID) notices.dismiss(NOTICE_ID)
  }, [due])
}

async function save(patch: Record<string, string>): Promise<void> {
  await api.patchSettings(patch)
  useOrbital.setState((state) => ({ settings: { ...state.settings, ...patch } }))
}

const END = { [AUTO_COMPACT_NOTICE_KEY]: AUTO_COMPACT_NOTICE_ENDED }

function AutoCompactNotice({ close }: { close: () => void }) {
  const due = useOrbital(isDue)
  // Answered meanwhile, in Settings or another window: nothing left to ask.
  useEffect(() => {
    if (!due) close()
  }, [due, close])

  // A failed write only costs a second showing: logged, no toast over the map.
  const keep = () => {
    save(END).catch((err) => recordError(err, 'Could not keep the compaction message closed'))
    close()
  }
  const followClaude = () => {
    save({ ...END, [AUTO_COMPACT_KEY]: AUTO_COMPACT_CLAUDE }).catch((err) =>
      reportError(err, 'Could not save when sessions compact'),
    )
    close()
  }
  const choose = () => {
    keep()
    openSettingsSection('sessions', { persist: false })
  }

  return (
    <MapNotice
      label="COMPACTION · CHANGED IN CLAUDE CODE"
      onClose={keep}
      actions={
        <>
          <Button variant="quiet" size="notice" onClick={choose}>
            Choose…
          </Button>
          <Button variant="quiet" size="notice" onClick={followClaude}>
            Use Claude Code’s
          </Button>
          <Button variant="lit" size="notice" onClick={keep}>
            Keep full window
          </Button>
        </>
      }
    >
      <MapNoticeText>
        Claude Code now compacts most 1M-token models at about 400k tokens, to make long sessions cheaper. Orbital keeps
        using the full window, as before. That holds more of the conversation, and long sessions use up your plan’s
        limits faster.
      </MapNoticeText>
    </MapNotice>
  )
}
