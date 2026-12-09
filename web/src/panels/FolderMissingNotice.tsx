import { NOTHING_TO_CONTINUE_IN } from '../lib/relocation'
import { useFolderRelocation } from '../lib/useFolderRelocation'
import { Button } from '../ui/Button'

/**
 * Where a send found the session's folder gone (spec
 * 2026-12-08-move-a-session-to-another-folder-design § What is offered when
 * the folder is gone): one row above the composer that sent it — the folder
 * that is gone on the left, where the session can continue on the right, ✕
 * to put it away. A choice relocates the session and sends the kept message;
 * with nothing to offer, the message stays in the composer.
 *
 * The worktree cleanup strip's shape (canvas 63e) until Claude Design draws it.
 */
export function FolderMissingNotice({ sessionId }: { sessionId: string | null }) {
  const { kept, rows, failed, busy, choose, dismiss } = useFolderRelocation(sessionId)
  if (!kept) return null

  const line =
    rows === null
      ? failed
        ? (kept.message ?? NOTHING_TO_CONTINUE_IN)
        : (kept.path ?? 'Looking for where to continue…')
      : rows.length === 0
        ? NOTHING_TO_CONTINUE_IN
        : (kept.path ?? '')

  return (
    // 63e: 7px 8px 7px 12px inside a 10px radius, the well fill under a .16
    // hairline; title and line stacked 1px apart.
    <div
      role="group"
      aria-label="The session's folder is gone"
      data-folder-missing
      className="mb-2.5 flex h-[46px] items-center gap-3 rounded-[10px] border border-line/16 bg-space/50 py-[7px] pl-3 pr-2"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="fs-12.5 font-semibold text-ink-100">The session's folder is gone</span>
        <span data-selectable className="truncate font-mono fs-11.5 text-ink-900/70" title={kept.path ?? undefined}>
          {line}
        </span>
      </div>
      <div className="flex flex-none items-center gap-1.5">
        {rows?.map((row, i) => (
          <Button
            key={row.choice}
            variant={i === 0 ? 'primary-plain' : 'ghost'}
            size="login-row"
            disabled={busy}
            title={row.path}
            onClick={() => void choose(row.choice)}
          >
            {row.label}
          </Button>
        ))}
        <Button variant="ghost" size="icon" aria-label="Dismiss" disabled={busy} onClick={dismiss}>
          ×
        </Button>
      </div>
    </div>
  )
}
