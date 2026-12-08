import { useEffect } from 'react'
import { FOLDER_MISSING_MESSAGE } from '@orbital/shared/relocation'
import { NOTHING_TO_CONTINUE_IN } from '../../lib/relocation'
import { useFolderRelocation } from '../../lib/useFolderRelocation'
import { useOrbital } from '../../store/store'
import { BottomSheet, PrimaryButton } from '../ui'
import { sessionSupports } from '../version'

/**
 * A send found the session's folder gone (spec
 * 2026-12-08-move-a-session-to-another-folder-design § Phone): the desktop
 * notice's choice as a sheet over the session, built like New Session's
 * missing-directory question. A choice moves the session and sends the kept
 * message; Not now leaves the message in the composer.
 *
 * Against a Mac that does not serve the choice, only the sentence on the
 * composer's error line (`onSentence`), never a choice it cannot carry out.
 * Copy and layout provisional until the canvas draws it.
 */
export function FolderMissingSheet({ sessionId, onSentence }: { sessionId: string; onSentence: (line: string) => void }) {
  const serves = sessionSupports('relocate', sessionId)
  const { kept, rows, failed, busy, choose, dismiss } = useFolderRelocation(sessionId, serves)

  useEffect(() => {
    if (!kept || serves) return
    onSentence(kept.message ?? FOLDER_MISSING_MESSAGE)
    useOrbital.getState().clearFolderMissing(sessionId)
  }, [kept, serves, sessionId, onSentence])

  if (!kept || !serves) return null
  const [first, ...rest] = rows ?? []

  return (
    <BottomSheet label="The session's folder is gone" onDismiss={dismiss} variant="question" swipeToDismiss>
      <div className="shrink-0 px-5 pb-3 pt-0.5">
        <div className="font-mono fs-10 tracking-[0.18em] text-accent/80">FOLDER GONE</div>
        <h2 className="mt-1 fs-19 font-bold leading-[1.25] tracking-[-0.01em]">Where should it continue?</h2>
      </div>
      <div className="flex flex-col gap-3.5 px-5 pb-3.5">
        {kept.path && (
          <p data-selectable className="break-all rounded-[14px] border border-line/12 bg-space/45 px-3.5 py-3 font-mono fs-13 text-ink-100">
            {kept.path}
          </p>
        )}
        <p className="fs-13.5 leading-[1.5] text-pretty text-ink-600/88">
          {rows === null
            ? failed
              ? (kept.message ?? FOLDER_MISSING_MESSAGE)
              : 'Looking for where to continue…'
            : rows.length === 0
              ? NOTHING_TO_CONTINUE_IN
              : 'The folder no longer exists. Your message is sent once the session has a folder again.'}
        </p>
        {rows?.map((row) => (
          <p key={row.choice} data-selectable className="break-all font-mono fs-11.5 text-ink-900/60">
            {row.label}: {row.path}
          </p>
        ))}
      </div>
      <div className="flex shrink-0 flex-col gap-0.5 border-t border-line/10 px-4 pt-2.5">
        {first && (
          <PrimaryButton disabled={busy} onClick={() => void choose(first.choice)}>
            {first.label}
          </PrimaryButton>
        )}
        {rest.map((row) => (
          <button
            key={row.choice}
            type="button"
            disabled={busy}
            onClick={() => void choose(row.choice)}
            className="h-11 w-full fs-14 font-semibold text-accent disabled:opacity-40"
          >
            {row.label}
          </button>
        ))}
        <button type="button" onClick={dismiss} className="h-11 w-full fs-14 font-semibold text-ink-500/80">
          Not now
        </button>
      </div>
    </BottomSheet>
  )
}
