import { useEffect } from 'react'
import { FAILED_TITLE, NOTHING_TO_CONTINUE_IN, needsNewerMac } from '../../lib/relocation'
import { useFolderRelocation } from '../../lib/useFolderRelocation'
import { useOrbital } from '../../store/store'
import { BottomSheet, PrimaryButton, SecondaryButton } from '../ui'
import { useSessionDeviceName } from '../useDevice'
import { sessionSupports } from '../version'

/** 75c: the pressed choice's ring, 14px at 2px, turning slowly. */
function Ring() {
  return (
    <span
      aria-hidden
      className="box-border block size-3.5 flex-none animate-[spin_1.2s_linear_infinite] rounded-full border-2 border-current border-r-transparent opacity-80"
    />
  )
}

/**
 * A send found the session's folder gone (spec
 * 2026-12-08-move-a-session-to-another-folder-design § Phone; canvas
 * `Feature - Move session folder` 75c): the desktop strip's choice as a sheet
 * in 63g's shell — the accent eyebrow, the title, the path once in a mono
 * card, then each choice once: Restore filled with the branch under its
 * label, Continue as accent text (filled when it is the only one), Not now
 * muted. A choice moves the session and sends the kept message, which closes
 * the sheet; Not now leaves the message in the composer.
 *
 * Against a Mac that cannot choose a folder yet the sheet never opens: the
 * composer's error line says so (`onSentence`, 75c OLDER MAC).
 */
export function FolderMissingSheet({ sessionId, onSentence }: { sessionId: string; onSentence: (line: string) => void }) {
  const serves = sessionSupports('relocate', sessionId)
  const macName = useSessionDeviceName(sessionId)
  const { kept, rows, unread, running, failure, choose, dismiss } = useFolderRelocation(sessionId, serves)

  useEffect(() => {
    if (!kept || serves) return
    onSentence(needsNewerMac(macName ?? 'Your Mac'))
    useOrbital.getState().clearFolderMissing(sessionId)
  }, [kept, serves, sessionId, onSentence, macName])

  if (!kept || !serves) return null
  const restore = rows?.find((r) => r.choice === 'restore')
  const cont = rows?.find((r) => r.choice === 'repo')
  const busy = running !== null
  // Not in 75c, which draws no failure or empty sheet: the strip's sentence (75b), under the card.
  const line = failure
    ? `${FAILED_TITLE[failure.choice]}: ${failure.message}`
    : (rows !== null && rows.length === 0) || unread
      ? NOTHING_TO_CONTINUE_IN
      : null

  return (
    <BottomSheet label="This session’s folder is gone" onDismiss={busy ? ignore : dismiss} variant="folder" swipeToDismiss>
      <div className="font-mono fs-10 tracking-[0.2em] text-accent">FOLDER GONE</div>
      <h2 className="mt-2 fs-19 font-bold">This session’s folder is gone</h2>
      {kept.path && (
        // Up to three lines; a fourth would be cut (75c HEIGHT).
        <p
          data-selectable
          title={kept.path}
          className="mt-3 line-clamp-3 rounded-[10px] border border-line/14 bg-space/55 px-3 py-2.5 font-mono fs-11.5 leading-[1.5] text-ink-500/82 [overflow-wrap:anywhere]"
        >
          {kept.path}
        </p>
      )}
      {line && <p className="mt-3 fs-13.5 leading-[1.5] text-pretty text-ink-100/88">{line}</p>}
      <div className="mt-4 flex flex-col gap-1.5 pb-1">
        {restore && (
          <PrimaryButton variant="plain-tall" disabled={busy && running !== 'restore'} onClick={() => void choose('restore')}>
            {running === 'restore' && <Ring />}
            <span className="flex min-w-0 flex-col items-center gap-0.5">
              <span className="fs-15 font-bold">Restore the worktree</span>
              <span className="max-w-[280px] truncate font-mono fs-11 font-normal text-space-deep/65">{restore.branch}</span>
            </span>
          </PrimaryButton>
        )}
        {cont &&
          (restore ? (
            <SecondaryButton variant="text" tone="accent" disabled={busy && running !== 'repo'} onClick={() => void choose('repo')}>
              <span className="flex items-center gap-2.5">
                {running === 'repo' && <Ring />}
                {cont.label}
              </span>
            </SecondaryButton>
          ) : (
            <PrimaryButton variant="plain" disabled={busy && running !== 'repo'} onClick={() => void choose('repo')}>
              {running === 'repo' && <Ring />}
              {cont.label}
            </PrimaryButton>
          ))}
        <SecondaryButton variant="text" tone="muted" disabled={busy} onClick={dismiss}>
          Not now
        </SecondaryButton>
      </div>
    </BottomSheet>
  )
}

const ignore = () => {}
