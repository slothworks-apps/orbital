import { NOTHING_TO_CONTINUE_IN } from '../lib/relocation'
import { useFolderRelocation } from '../lib/useFolderRelocation'
import { Button } from '../ui/Button'

/**
 * Where a send found the session's folder gone (spec
 * 2026-12-08-move-a-session-to-another-folder-design § What is offered when
 * the folder is gone): above the composer that sent it, the folder that is
 * gone and where the session can continue. A choice relocates the session and
 * sends the kept message; with nothing to offer, the message stays in the
 * composer.
 *
 * Built from the cleanup strip's parts (canvas 63e) until Claude Design draws
 * it.
 */
export function FolderMissingNotice({ sessionId }: { sessionId: string | null }) {
  const { kept, rows, failed, busy, choose, dismiss } = useFolderRelocation(sessionId)
  if (!kept) return null

  return (
    <div
      role="group"
      aria-label="The session's folder is gone"
      data-folder-missing
      className="mb-2.5 flex flex-col gap-2 rounded-[10px] border border-line/16 bg-space/50 py-[9px] pl-3 pr-2"
    >
      <div className="flex min-w-0 flex-col gap-px pr-1">
        <span className="fs-12.5 font-semibold text-ink-100">The session's folder is gone</span>
        {kept.path && (
          <span data-selectable className="truncate font-mono fs-11.5 text-ink-900/70" title={kept.path}>
            {kept.path}
          </span>
        )}
      </div>
      {rows === null ? (
        <span className="fs-11.5 text-ink-900/70">{failed ? (kept.message ?? NOTHING_TO_CONTINUE_IN) : 'Looking for where to continue…'}</span>
      ) : rows.length === 0 ? (
        <span className="fs-11.5 text-ink-900/70">{NOTHING_TO_CONTINUE_IN}</span>
      ) : (
        <div className="flex flex-col gap-1.5">
          {rows.map((row, i) => (
            <div key={row.choice} className="flex min-w-0 items-center gap-3">
              <Button
                variant={i === 0 ? 'primary-plain' : 'ghost'}
                size="login-row"
                disabled={busy}
                onClick={() => void choose(row.choice)}
              >
                {row.label}
              </Button>
              <span data-selectable className="min-w-0 flex-1 truncate font-mono fs-10.5 text-ink-900/60" title={row.path}>
                {row.path}
              </span>
            </div>
          ))}
        </div>
      )}
      <div className="flex justify-end">
        <Button variant="ghost" size="login-row" disabled={busy} onClick={dismiss}>
          Dismiss
        </Button>
      </div>
    </div>
  )
}
