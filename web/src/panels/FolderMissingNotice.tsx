import { FAILED_TITLE, NOTHING_TO_CONTINUE_IN } from '../lib/relocation'
import { useFolderRelocation } from '../lib/useFolderRelocation'
import { Button } from '../ui/Button'

/**
 * Where a send found the session's folder gone (spec
 * 2026-12-08-move-a-session-to-another-folder-design; canvas `Feature - Move
 * session folder` 75b, variant B): one row above the composer that sent it,
 * in the 63e family — the title and the folder that is gone on the left, the
 * choices on the right, ✕ last. A choice relocates the session and sends the
 * kept message; ✕ hides the strip and leaves the message in the composer.
 * The same strip on Planets and Desk: it lives in the session panel.
 */
export function FolderMissingNotice({ sessionId }: { sessionId: string | null }) {
  const { kept, rows, unread, running, failure, choose, dismiss } = useFolderRelocation(sessionId)
  if (!kept) return null

  const none = (rows !== null && rows.length === 0) || unread
  // 75b FAILURE: only the title and the sentence change — one line in ink,
  // the whole reason in its tooltip; the buttons stay.
  const title = failure ? FAILED_TITLE[failure.choice] : 'Folder gone'

  return (
    // 75b: 7px 8px 7px 12px inside a 10px radius, the well fill under a .16
    // hairline, 8px/12px gaps, on one row at the 406px composer.
    <div
      role="group"
      aria-label="Folder gone"
      data-folder-missing
      className="mb-2 flex flex-nowrap items-center gap-x-3 gap-y-2 rounded-[10px] border border-line/16 bg-space/50 py-[7px] pl-3 pr-2"
    >
      <div className="flex min-w-0 flex-1 basis-0 flex-col gap-px">
        <span className="truncate fs-12.5 font-semibold text-ink-100">{title}</span>
        {failure ? (
          <span title={failure.message} className="truncate fs-11.5 leading-[1.45] text-ink-100/88">
            {failure.message}
          </span>
        ) : none ? (
          <span className="fs-11.5 leading-[1.45] text-ink-900/75 [text-wrap:pretty]">
            {unread && kept.message ? kept.message : NOTHING_TO_CONTINUE_IN}
          </span>
        ) : (
          // Cut from the left, so the worktree's own name stays; the whole path is the tooltip.
          <span
            data-selectable
            title={kept.path ?? undefined}
            className="truncate text-left font-mono fs-11 text-ink-900/70 [direction:rtl]"
          >
            <bdi>{kept.path}</bdi>
          </span>
        )}
      </div>
      <div className="ml-auto flex flex-none items-center gap-1.5">
        {rows?.map((row, i) => {
          const mine = running === row.choice
          return (
            <Button
              key={row.choice}
              // Restore is filled while it is offered; Continue alone is filled.
              variant={i === 0 ? 'primary-choice' : 'outline-choice'}
              size="strip-choice"
              title={row.tip}
              // The pressed one keeps its full ink while it runs; the rest rest at 40 %.
              disabled={running !== null && !mine}
              aria-busy={mine || undefined}
              onClick={() => void choose(row.choice)}
            >
              {mine && (
                <span
                  aria-hidden
                  className="box-border block size-[11px] flex-none animate-[spin_1.2s_linear_infinite] rounded-full border-[1.5px] border-current border-r-transparent opacity-80"
                />
              )}
              {row.label}
            </Button>
          )
        })}
        <button
          type="button"
          aria-label="Dismiss · the message stays in the composer"
          title="Dismiss · the message stays in the composer"
          disabled={running !== null}
          onClick={dismiss}
          className="grid size-6 place-items-center rounded-[6px] fs-13 text-ink-900/70 hover:bg-line/8 hover:text-ink-100 disabled:opacity-40"
        >
          ✕
        </button>
      </div>
    </div>
  )
}
